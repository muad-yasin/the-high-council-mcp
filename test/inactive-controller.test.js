import test from 'node:test';
import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, writeFileSync, readdirSync } from 'node:fs';
import { CANDIDATE_RUN, candidateRun } from '../src/run-revision.js';
import { pinRoute } from '../src/route-decision.js';
import { digest, updateRoute } from '../src/route-store.js';
import { withOwnerReader } from '../src/owner-access.js';
import { readRun } from '../src/api.js';
import { readRunFile } from '../src/run-files.js';

function fakeProgram() {
  const parent=mkdtempSync(join(tmpdir(),'untrusted-'));
  const dir=join(parent,'runs','2026-10-24T11-00-00-000Z');
  mkdirSync(dir,{recursive:true});
  const run=basename(dir), scope='test', grant='none';
  const method={id:'local',version:'1'};
  const row={stage:'build',purpose:'draft',actor:'editor',branch:'ordinary',recipients:['editor'],
    inputs:[{id:'brief',version:'1'}],bound:0,stop:'return',channels:['file']};
  const route={run,scope,grant,seed:'trial',method,roster:['editor'],decisions:[{id:'build',after:[],choices:[row]}]};
  const authority={run,scope,grant,approvedRoute:digest(route),recipients:['editor'],channels:['file'],
    sources:[{id:'brief',version:'1',to:['editor'],purposes:['draft']}]};
  const context={runRevision:CANDIDATE_RUN,supported:method,refresh:()=>authority,authority,
    startAllowed:()=>true,reader:()=>true};
  return {dir,context,route};
}

test('no enrollment by direct import even with the genuine version object and a self-issued grant',()=>{
  const {dir,context,route}=fakeProgram();
  assert.throws(()=>pinRoute(dir,context,route),/Unsupported run revision/);
  assert.throws(()=>candidateRun(CANDIDATE_RUN),/Unsupported run revision/);
  assert.throws(()=>withOwnerReader(dir,context,()=>{}),/Unsupported run revision/);
  assert.deepEqual(readdirSync(dir),[]);
});

test('a copied selection record and loose files cannot restore builder or reader authority',()=>{
  const {dir,context,route}=fakeProgram();
  mkdirSync(join(dir,'.thc-route'));
  const record={revision:CANDIDATE_RUN.version,route,steps:[],refusals:[],review:{history:[]}};
  writeFileSync(join(dir,'.thc-route','state.json'),JSON.stringify({record,checksum:digest(record)}));
  writeFileSync(join(dir,'report.json'),JSON.stringify({runId:route.run,passed:true,task:'Private marker.'}));
  writeFileSync(join(dir,'HANDOFF.md'),'Private marker.');
  writeFileSync(join(dir,'deliverable.md'),'Private marker.');
  const status=readRun(dir);
  assert.equal(status.report,null);
  assert.equal(status.status,'paused');
  assert.deepEqual(status.files,[]);
  for (const name of ['report.json','HANDOFF.md','deliverable.md'])
    assert.deepEqual(readRunFile(dir,name),{missing:true});
  let invoked=false;
  assert.throws(()=>updateRoute(dir,context,()=>{invoked=true;}), /Unsupported run revision/);
  assert.equal(invoked,false);
});

// No public close, revision import, or claimed delivery object can write an
// owner artifact, even if a copied private directory is already present.
test('a low-level artifact helper cannot publish or retire a handoff while closed', async () => {
  const { dir } = fakeProgram();
  mkdirSync(join(dir, '.thc-route'));
  const { publishFile, retireHandoff } = await import('../src/delivery-files.js');
  assert.throws(() => publishFile(dir, 'HANDOFF.md', 'Not authorized'), /Unsupported run revision/);
  assert.throws(() => retireHandoff(dir, { source: {} }), /Unsupported run revision/);
  assert.deepEqual(readdirSync(dir), ['.thc-route']);
});

test('direct engine and session imports cannot enable a controlled turn or reader', async () => {
  const { dir, context } = fakeProgram();
  const { runChain } = await import('../src/chain.js');
  await assert.rejects(runChain({ runRevision: CANDIDATE_RUN, request: 'Test', config: {} }),
    /Unsupported run revision/);
  const control = await import('../src/candidate-controller.js');
  assert.throws(() => control.candidateController(dir, context), /Unsupported run revision/);
  assert.throws(() => control.candidateInspection(dir), /Unsupported run revision/);
  assert.throws(() => control.withCandidateOwner(dir, () => assert.fail('read')), /Unsupported run revision/);
  assert.deepEqual(readdirSync(dir), []);
});
