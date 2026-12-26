// Two fixed reading graphs for the private compact profile. IDs here
// identify positions, never accounts, model names, permissions or cash.
import { isDeepStrictEqual as same } from 'node:util';
import { digest, requireRoute as need } from './route-store.js';
import { RUN_FOLDER } from './run-folder.js';

const labs = ['amber', 'birch', 'cedar', 'delta', 'ember', 'flint'];
const openings = [...'abcdef'];
const proposers = [1, 3, 4];
const pairs = [0, 1];
export const FLASH = Object.freeze(Object.fromEntries(['a','b','a-full','b-full'].map(key =>
  [key, Object.freeze({ id: 'flash-' + key, version: '1' })])));

export function inspectFlash(config, verify = null) {
  const { critics, proposers: roster } = config.seats;
  need(critics?.length === labs.length && critics.every((s, i) => s.lab === labs[i]
    && s.layer === 1 + Math.floor(i / 2) && (verify ? verify(s,i) : s.provider === 'mock' && s.model === 'mock-review-' + labs[i])
    && !s.persona && Number.isSafeInteger(s.maxTokens) && s.maxTokens > 0),
    'Changed compact roster');
  need(roster?.length === proposers.length && proposers.every((pos, i) => {
    const { layer, ...seat } = critics[pos];
    return same(roster[i], seat);
  }), 'Changed return roster');
}

export function flashPlan(config, spec) {
  const { method, approved, flash, run } = spec;
  const full = approved === 'full';
  const arm = ['a','b'].find(k => same(method, FLASH[k + (full ? '-full' : '')]));
  need(arm && (full || approved === 'standard') && !spec.window && !spec.comparison && !spec.reunion,
    'Unsupported compact method');
  const { pair, protected: clean, runs } = flash;
  if (runs!==undefined) {
    // Use ordinary run folder names when rehearsing fresh CLI/MCP reads.
    // Bind both assignments together. Never weaken the public folder check.
    const keys=full?['flash-a-full','flash-b-full']:['flash-a','flash-b'];
    need(runs && Object.keys(runs).length===2 && keys.every(k=>typeof runs[k]==='string'
      && RUN_FOLDER.test(runs[k]) && runs[k].endsWith('Z')) && runs[keys[0]]!==runs[keys[1]],
      'Unmatched compact folders');
  }
  need(/^[a-z0-9][a-z0-9-]{0,47}$/.test(pair) && typeof pair === 'string'
    && spec.seed===pair && run === (runs ? runs[method.id] : pair+'-'+method.id) && ['a','b'].includes(clean)
    && same(flash, { pair, protected: clean, ...(runs && {runs}) }), 'Missing compact assignment');
  const origin = Object.fromEntries(openings.map((k, i) => [k, labs[i]]));
  const editor = config.seats.builder.lab;
  const steps = [];
  const add = (id, role, actor, read, after, detail) =>
    steps.push({ id, role, actor, read, after, participant: actor !== editor, ...(detail && { detail }) });
  for (const id of openings) add(id, 'opening', origin[id], [], []);
  add('core', 'core', editor, [], openings);
  const u = ['u1','u2'];
  const developments = ['develop-1','develop-2'];
  const peers = ['peer-1','peer-2'];
  for (const i of pairs) {
    if (arm === 'a') add(u[i], 'descent', labs[2+i], ['core', openings[4+i], openings[i]], ['core']);
    else add(u[i], 'orientation', labs[4+i], ['core', ...openings], ['core']);
  }
  for (const i of pairs) {
    const read = arm === 'a' ? [openings[i], openings[2+i], u[1-i], openings[5-i], openings[1-i]]
      : ['a','b',u[i]];
    add(developments[i], 'development', labs[(arm === 'a' ? 0 : 2) + i], ['core', ...read], u);
  }
  add('reading', 'interpretation', editor, ['core', ...developments], developments);
  for (const i of pairs) {
    const read = ['core', ...developments];
    if (openings[i] !== clean) read.push('reading');
    add(peers[i], 'peer', labs[i], read, ['reading']);
  }
  const assignment = { ...flash, profile: '2/2/2', earlier: full ? 's12' : null };
  if (!full) return { steps, origin, last: peers, flash: assignment };

  // Pin the Standard draft before either returning comparison. Do not
  // include even a synopsis or hash of it in any participant's packet.
  const history = steps.map(s => s.id);
  add('earlier-outline', 'outline', editor, history, peers, { snapshot: true });
  add('s12', 'writer', editor, [...history, 'earlier-outline'], ['earlier-outline'], { snapshot: true });
  const readers = ['compare-1','compare-2'];
  const last = ['synthesis-1','synthesis-2'];
  for (const i of pairs) {
    const exposed = openings[i] !== clean;
    const read = ['core', ...openings, ...u, ...developments, ...(exposed ? ['reading', ...peers] : [peers[i]])];
    add(readers[i], 'reunion', labs[2+i], read, ['s12']);
  }
  for (const i of pairs) add(last[i], 'synthesis', labs[4+i],
    ['core', ...history.filter(k => k !== 'core'), ...readers], readers);
  return { steps, origin, last, flash: assignment };
}

// The old "understanding" was common to every packet. A provisional
// hypothesis only enters as the separately authorized reading turn.
export function flashCommon(brief) {
  const { task, confirmed, permissions, fixed, amendments, draft, criteria } = brief;
  const evidence = brief.evidence.map(({ id, text }) => ({ id, text }));
  return { task, confirmed, permissions, fixed, amendments, draft, criteria, evidence };
}

export function pinFlash(brief, assignment) {
  const valid = a => Array.isArray(a) && a.every(s => typeof s === 'string' && s.trim());
  need(!Object.hasOwn(brief, 'understanding') && valid(brief.confirmed)
    && valid(brief.permissions) && brief.permissions.length && valid(brief.criteria) && brief.criteria.length,
    'Missing confirmed compact brief');
  return { ...assignment, common: digest(flashCommon(brief)) };
}
