import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelayHttpServer, dailyUsage } from '../src/http-server.js';
import { decideStep, pinRoute } from '../src/route-decision.js';
import { forecastCost } from '../src/cost-forecast.js';
import { metricsReport } from '../src/metrics.js';
import { verdictStats } from '../src/verdict-stats.js';
import { spendReport, costToday, capSpentOf } from '../src/spend.js';
import { RESERVATIONS_FILE, RESERVATIONS_SCHEMA, unsettledUsd } from '../src/spend-reservations.js';
import { reserveAttempt, settleAttempt } from '../src/route-budget.js';
import { job, group, controller, packetOf } from './helpers/route-fixture.js';
import { malformedProviderKeys } from './helpers/no-real-keys.js';

const marker = 'Private material.';
function tree() {
  const root = mkdtempSync(join(tmpdir(), 'readers-'));
  const runs = join(root, 'runs');
  const now = Date.now();
  const id = n => new Date(now - 1000*n).toISOString().replace(/[:.]/g,'-');
  const plain = id(2), run = id(1), dir = join(runs, run);
  mkdirSync(dir, { recursive:true });
  mkdirSync(join(runs, plain));
  writeFileSync(join(runs, plain,'HANDOFF.md'), 'For the ordinary reader.');
  writeFileSync(join(runs, plain,'report.json'), JSON.stringify({ passed:true, totals:{usd:1} }));
  const rule = job('draft'), choice = rule.choices[0];
  const route = { run, roster:['editor'], method:{id:'local',version:'1'}, scope:'test', grant:'family',
    seed:'example', decisions:[rule], funding:group([rule],{ members:[run] }) };
  const ctx=controller(route);
  pinRoute(dir,ctx,route);
  const call = { system:'Review', user:'Test', fingerprint:'test', index:1, seat:choice.cost.seat, output:choice.cost.output };
  const packet = packetOf(call);
  assert.ok(decideStep(dir,ctx,{ id:'draft',choice },'internal',packet).accepted);
  const { attempt } = reserveAttempt(dir,ctx,'draft',call);
  assert.ok(attempt);
  writeFileSync(join(dir,'report.json'), JSON.stringify({ passed:true, task:marker, totals:{usd:0} }));
  writeFileSync(join(dir,'HANDOFF.md'), marker);
  return { root, runs, now, run, plain, dir, attempt, finish() {
    settleAttempt(dir,ctx,'draft',attempt.id,{packet:packet.hash,units:10000,exposure:'delivered',outcome:'answered'});
  }};
}

test('loopback HTTP reads only ordinary runs in its configured root, keeps protected replies untouched',async () => {
  const { root, run, plain, dir } = tree();
  let called=0;
  const app=createRelayHttpServer({ relayRoot:root, token:'example', spawnFn(){ called++; throw new Error('No dispatch'); } });
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const headers={authorization:'Bearer example','content-type':'application/json'};
    const get=(id,action='attachments')=>fetch('http://127.0.0.1:'+server.address().port+'/runs/'+id+'/'+action,
      { headers,...(action==='resume' && { method:'POST', body:JSON.stringify({answersText:'Unexpected.'}) }) });
    const unsupported = await fetch('http://127.0.0.1:'+server.address().port+'/runs', {
      headers, method:'POST', body:JSON.stringify({ chain:'mock', taskContent:'Test', idempotencyKey:'test',
        creative:'full' }),
    });
    assert.equal(unsupported.status, 400);
    const answer=await get(run);
    assert.equal(answer.status,404);
    assert.ok(!(await answer.text()).includes(marker));
    assert.equal((await get(run,'resume')).status,404);
    assert.equal(called,0);
    assert.equal(existsSync(join(dir,'answers.md')),false);
    const ordinary=await get(plain);
    assert.equal(ordinary.status,200);
    assert.match(await ordinary.text(), /For the ordinary reader/);
  } finally { server.closeAllConnections(); server.close(); }
});

test('the HTTP aggregate counts the private reservation once and the settled amount instead of a loose report',()=>{
  const { runs, now, finish, dir }=tree();
  assert.deepEqual(dailyUsage(runs,now),{usd:1.06,count:2});
  finish();
  assert.deepEqual(dailyUsage(runs,now),{usd:1.01,count:2});
  writeFileSync(join(dir,'.thc-route','state.json'),'{');
  assert.equal(dailyUsage(runs,now).unavailable,true);
  const report = spendReport(runs, { now });
  assert.equal(report.unknownFigures, 1);
  assert.equal(report.unreadable, 0);
  assert.equal(report.runs.find(r => !r.complete).chain, null);
});

test('the UI excludes a copied private route from both discovery and detail', async () => {
  const { root, run, plain }=tree();
  const server=fileURLToPath(new URL('../src/ui/server.js',import.meta.url));
  const port=22000+Math.floor(Math.random()*16000);
  const child=spawn(process.execPath,[server],{ env:{ PATH:process.env.PATH, HOME:root, COUNCIL_WORKDIR:root,
    PORT:String(port), ...malformedProviderKeys() }, stdio:['ignore','pipe','inherit'] });
  const done=once(child,'exit');
  try {
    await Promise.race([once(child.stdout,'data'),done.then(()=>{throw new Error('Viewer exited');})]);
    const api='http://127.0.0.1:'+port+'/api/runs';
    const list=await fetch(api);
    assert.equal(list.status,200);
    assert.deepEqual((await list.json()).map(row=>row.id),[plain]);
    const hidden=await fetch(api+'/'+run);
    assert.equal(hidden.status,404);
    assert.ok(!(await hidden.text()).includes(marker));
  } finally { child.kill(); await done; }
});

test('historical statistics and forecasting exclude a private report while spend counts only monetary evidence', () => {
  const { dir, runs, run, now, finish } = tree();
  writeFileSync(join(dir,'report.json'), JSON.stringify({ chain: marker, totals:{ usd:400 },
    stages:[{ label:'build', model:marker, provider:'mock', usd:400 }], passed:true }));
  assert.equal(metricsReport(runs, { now }).runsSeen, 1);
  assert.equal(verdictStats(runs, { now }).runsSeen, 1);
  assert.equal(forecastCost(marker, runs, { now }).runsUsed, 0);
  for (const due of [0.06, 0.01]) {
    const reports = [spendReport(runs, { now }), costToday(runs, { now, date:new Date(now-1000) })];
    for (const report of reports) {
      const row = report.runs.find(r => r.id === run);
      assert.equal(row.usd, due);
      assert.equal(row.complete, false);
      assert.equal(row.state, 'paused');
      assert.ok(!JSON.stringify(report).includes(marker));
    }
    if (due === 0.06) finish();
  }
});

test('a loose ledger cannot settle a held route attempt or replace its exact invoice', () => {
  const { dir, attempt, finish, runs, now } = tree();
  const ordinary = { schema:RESERVATIONS_SCHEMA, event:'settled', id:attempt.id, usd:0, outcome:'failed' };
  writeFileSync(join(dir, RESERVATIONS_FILE), JSON.stringify(ordinary)+'\n');
  assert.equal(unsettledUsd(dir), 0.06);
  assert.equal(dailyUsage(runs,now).usd, 1.06);
  finish();
  assert.equal(spendReport(runs,{now}).totalUsd, 1.01);
  assert.equal(capSpentOf(dir, 'mock'), 0.01);
});

test('a usage mirror cannot suppress the route invoice and an unrelated charge still counts', () => {
  const { dir, attempt, finish, runs, now } = tree();
  finish();
  writeFileSync(join(dir, 'stale.usage.json'), JSON.stringify({ reservationId:attempt.id, usd:0, capName:'mock' }));
  writeFileSync(join(dir, 'other.usage.json'), JSON.stringify({ reservationId:'other', usd:0.02, capName:'mock' }));
  assert.equal(spendReport(runs,{now}).totalUsd, 1.03);
  assert.equal(capSpentOf(dir, 'mock'), 0.03);
  writeFileSync(join(dir, 'stale.usage.json'), JSON.stringify({ reservationId:attempt.id, usd:0.01, capName:'mock' }));
  assert.equal(spendReport(runs,{now}).totalUsd, 1.03);
  writeFileSync(join(dir, 'stale.usage.json'), JSON.stringify({ reservationId:attempt.id, usd:0.06, capName:'mock' }));
  const disputed = spendReport(runs,{now});
  assert.equal(disputed.totalUsd, 1.08);
  assert.equal(disputed.unknownFigures, 1);
  assert.equal(dailyUsage(runs,now).unavailable, true);
});
