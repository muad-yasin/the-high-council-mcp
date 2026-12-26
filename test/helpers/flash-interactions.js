// Planning aid for a possible future review. Even an empty list of
// changes cannot approve a selection, release a hold or confer authority.
import { digest } from '../../src/route-store.js';

const axes=['behaviour','cost','permissions','interfaces'];
const keys=row=>Object.keys(row).sort();
const complete=rows=>rows && rows.length && new Set(rows.map(t=>t.id)).size===rows.length &&
  rows.every(t=>t.id && t.version && t.checks?.length && axes.every(k=>typeof t[k]==='string' && t[k])
    && t.reads?.every(x=>x!==t.id && rows.some(r=>r.id===x)));

export function studyChanges(previous,proposed,evidence) {
  const all={scope:'whole', reusable:[], permission:false};
  if (!complete(previous?.units) || !complete(proposed?.units) || !previous.body || !proposed.body ||
      !proposed.core || proposed.core!==previous.core || !proposed.authority || proposed.authority!==previous.authority ||
      !evidence?.priorSigned || !evidence.independentMap || !evidence.exactBoundary ||
      evidence.priorSigned!==previous.body || evidence.mapping!==digest([previous,proposed]) ||
      evidence.holds?.length!==0 || evidence.unresolved?.length!==0) return all;
  const before=Object.fromEntries(previous.units.map(u=>[u.id,u]));
  const after=Object.fromEntries(proposed.units.map(u=>[u.id,u]));
  const union=[...new Set([...keys(before),...keys(after)])];
  // A removed feature still changes the conditions for the features it
  // used. Name affected neighbours in the approved interaction inventory.
  const changed=new Set(union.filter(k=>!before[k]||!after[k]||digest(before[k])!==digest(after[k])));
  for (const k of union) {
    const proof=evidence.coverage?.[k];
    if (!proof || !proof.independent || !proof.reviewed || !proof.method ||
        proof.body!==previous.body || proof.unit!==digest(before[k]??null)) changed.add(k);
  }
  let again=true;
  while (again) {
    again=false;
    for (const u of [...previous.units,...proposed.units]) {
      if (!changed.has(u.id) && u.reads.some(k=>changed.has(k))) { changed.add(u.id);again=true; }
    }
  }
  const reusable=keys(after).filter(k=>!changed.has(k));
  return reusable.length ? {scope:'examine',reusable,
    review:[...changed].sort(),permission:false} : all;
}
