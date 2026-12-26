// The Full extension is local to this method. In particular S24 is a
// barrier, never a source for either reunion or the optional interaction.
import { digest, requireRoute as need, updateRoute } from './route-store.js';
import { stepOf } from './route-decision.js';
import { descent } from './creative-method.js';

export const FULL = Object.freeze({ id: 'reunions', version: '1' });
const crossings = ['peer-3', 'peer-1'];
const original = step => JSON.parse(step.execution.answer.text);

export function reunions(config, spec) {
  const { seed, reunion } = spec;
  need(['situation', 'intact'].includes(reunion?.transfer) && typeof reunion.late === 'boolean', 'Missing reunion terms');
  const { steps, origin, last } = descent(config, seed);
  const editor = config.seats.builder.lab;
  const shared = steps.map(s => s.id);
  steps.push({ id: 'earlier-outline', role: 'outline', actor: editor, after: last, read: shared,
    detail: { snapshot: true, freeze: true } });
  steps.push({ id: 's24', role: 'writer', actor: editor, after: ['earlier-outline'], read: [...shared, 'earlier-outline'],
    detail: { snapshot: true } });

  const direct = ['develop-1', 'develop-2', 'p19', 'peer-1', 'peer-2'];
  const protectedSide = ['develop-3', 'develop-4', 'develop-5', 'peer-3', 'peer-4', 'peer-5'];
  const readers = ['h', 'i', 'j'].map(id => origin[id]);
  const branches = ['bridge-left', 'bridge-right', 'protected'];
  for (const [i, id] of branches.entries()) {
    const own = i === 0 ? direct : protectedSide;
    const cross = i === 0 ? protectedSide : direct;
    const allowed = i === 2 ? [] : reunion.late ? cross : [crossings[i]];
    steps.push({ id, role: 'reunion', participant: true, actor: readers[i],
      read: ['core', ...own, ...allowed], after: ['s24'], detail: { cross: allowed, focus: crossings[i] ?? null } });
  }
  const both = [...shared, ...branches];
  const order = parseInt(digest([seed, 'reunion'])[0], 16) % 2;
  const returns = ['synthesis-x', 'synthesis-y'];
  returns.forEach((id, i) => {
    const sources = [...both];
    if (i !== order) sources.reverse();
    steps.push({ id, role: 'synthesis', actor: origin[i ? 'y' : 'x'], participant: true,
      after: branches, read: ['core', ...sources.filter(k => k !== 'core')] });
  });
  return { origin, steps, last: returns, reunion: { transfer: reunion.transfer, late: reunion.late } };
}

// Freeze before the earlier outline exists. A situation is a verified,
// self-contained excerpt of the same original, never a fresh paraphrase.
// No adaptive replacement based on the private draft.
export function freezeCrossing(dir, context) {
  return updateRoute(dir, context, record => {
    const { transfer, late } = record.route.creative.reunion;
    if (record.crossing) return record.crossing;
    need(!stepOf(record, 'earlier-outline'), 'Missing frozen transfer');
    const excerpts = crossings.map(id => {
      const step = stepOf(record, id);
      const { hash } = step.execution.answer;
      const row = original(step);
      const prefix = row.situation;
      if (!row.text) return { id, hash, reason: 'pass' };
      if (transfer === 'intact') return { id, hash, length: row.text.length };
      if (!prefix) return { id, hash, reason: 'inseparable' };
      // The independent attestation is over the exact passage and proposed cut.
      if (context.faithful?.(digest([id, hash, prefix])) !== true) return { id, hash, reason: 'unverified' };
      return { id, hash, length: prefix.length };
    });
    const usable = excerpts.filter(e => e.length);
    const achieved = !usable.length ? (late ? 'late' : 'blocked') : usable.length < excerpts.length ? 'partial' : transfer;
    return record.crossing = { assigned: transfer, achieved, excerpts };
  });
}

// Use only the authorized view. The complete versions become available
// together later. Hidden text, exclusion reasons and source hashes are kept
// in the private manifest only.
export function projection(record, detail, ref, value, shown) {
  if (!detail?.cross?.includes(ref)) return { value, via: 'whole' };
  const frozen = record.crossing;
  need(frozen && frozen.achieved !== 'blocked', 'Unavailable transfer');
  if (frozen.achieved === 'late') return { value, via: 'late' };
  if (ref !== detail.focus) return { via: 'not_selected' };
  const cut = frozen.excerpts.find(c => c.id === ref);
  need(cut.hash === stepOf(record, ref).execution.answer.hash, 'Changed transfer');
  if (!cut.length) return { via: cut.reason };
  if (frozen.assigned === 'intact') return { value, via: 'intact' };
  const text = value.text.slice(0, cut.length);
  const rest = value.text.slice(cut.length).trim();
  const prior = shown.filter(p => p.value.text?.includes(text) || (rest && p.value.text?.includes(rest))).map(p => p.id);
  return { value: { text }, via: 'situation', prior };
}
