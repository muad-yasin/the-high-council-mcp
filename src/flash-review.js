// Private rehearsal only. The real ladder, not the pricing graph, chooses
// the next call. A wave is an upper allowance, never a request to a seat.
import { digest, updateRoute, requireRoute as need, omitted } from './route-store.js';
import { checkPin, stepOf } from './route-decision.js';
import { sealed } from './run-state.js';
import { finalReadLabel } from './final-read.js';
import { returnLabelOf } from './proposer-return.js';
import { buildCheckLabel } from './build-check.js';

export function reviewAllowance(config, initial, allowance) {
  const { builder, critics, proposers } = config.seats;
  const steps = [...initial];
  let prior = ['build'], wave = 0;
  const source = ['core','build'];
  const add = (rows, rule, role='review') => {
    wave++;
    for (const [label,actor] of rows) steps.push({ id:label, label, actor, role,
      after:prior, read:[...source], detail:{ wave, rule }, conditional:rule!=='required' });
    prior = rows.map(([label])=>label);
    source.push(...prior);
  };
  const handler = (label,rule='allowed',role) => add([[label,builder.lab]],rule,role);
  for (const pass of [1,2]) {
    for (const layer of [1,2,3]) {
      const pair = critics.filter(s=>s.layer===layer);
      const tasks = (kind,suffix='') => pair.map(s=>[kind+'-'+pass+suffix+'-'+s.lab,s.lab]);
      const first = allowance===2 && layer>1 ? 'deferable' : 'required';
      add(tasks('panel'),pass===1 ? first : 'revised');
      const rounds = allowance===2 && layer===1 ? 3 : 1;
      for (let k=1; k<=rounds; k++) {
        const suffix = k===1 ? '' : '-x'+k;
        add(tasks('ldebate',suffix),'allowed');
        add(tasks('lreply',suffix),'allowed');
      }
    }
    if (pass===1) {
      for (const kind of ['alt','post','answer'])
        add(proposers.map(s=>[returnLabelOf(kind,1,s.lab),s.lab]),'return');
      handler('revise-1');
    }
  }
  handler(buildCheckLabel(1),'required');
  handler(buildCheckLabel(2));
  handler('dispute');
  add(critics.filter(s=>s.layer===3).map(s=>[finalReadLabel(s.lab),s.lab]),'allowed');
  handler('handoff','required','delivery');
  return steps;
}

// Only the internal ladder can attest to a first pass cut short by an
// objection. It must see a complete signed prefix, then the objecting
// layer, then exclusively unasked layers. Recompute on replay.
export function firstDeferral(rows) {
  const block = rows.find(r=>r.state==='objected')?.layer;
  if (![1,2].includes(block) || rows.length!==3 || !rows.every((r,i)=>
    r.round===1 && r.layer===i+1 && r.labs.length===2 && !r.carried
    && r.state===(r.layer<block ? 'signed_off' : r.layer===block ? 'objected' : 'not_asked'))) return null;
  return { block, deferred:rows.slice(block).flatMap(r=>r.labs.map(lab=>'panel-1-'+lab)) };
}

// The engine may advance past unused contingencies only. It cannot
// silently discard a started wave, a missing reviewer or a missing reply.
// Explicit omissions record what never ran, without manufacturing answers.
export function enterWave(dir, context, route, next, deferral) {
  const wave = next.choices[0].frame.detail?.wave;
  if (!wave) return;
  updateRoute(dir,context,record=>{
    checkPin(record.route,context);
    need(digest(record.route)===digest(route) && !record.paused && !record.cancelled && !record.breach,
      'Stopped rehearsal');
    need(!omitted(record,next.id), 'Review branch closed');
    if (stepOf(record,next.id)) return;
    const revised = !!stepOf(record,'revise-1');
    const returning = record.steps.some(s=>s.request.id.startsWith('return-'));
    const rule = next.choices[0].frame.detail.rule;
    if (rule==='revised') need(revised,'Missing revision');
    const corrective = rule==='return' || next.id==='revise-1';
    if (deferral && corrective)
      need(deferral.deferred.every(id=>!stepOf(record,id)), 'Started deferred panel');
    for (const d of route.decisions) {
      const meta = d.choices[0].frame.detail;
      if (!meta?.wave || meta.wave>=wave || omitted(record,d.id)) continue;
      const previous = stepOf(record,d.id);
      if (previous) { need(sealed(previous),'Incomplete review wave'); continue; }
      const deferred = meta.rule==='deferable';
      need(d.optional && !(meta.rule==='revised' && revised) && !(meta.rule==='return' && returning)
        && (!deferred || (corrective && deferral?.deferred.includes(d.id))), 'Missing required review');
      (record.omissions ??= []).push({id:d.id,reason:'not_requested',before:next.id,
        ...(deferred && { deferredBy:deferral.block })});
    }
    const owed = returning || record.omissions?.some(o=>o.deferredBy);
    need(!owed || revised || corrective,'Unintegrated return');
  });
}
