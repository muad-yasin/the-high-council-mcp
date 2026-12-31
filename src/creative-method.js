// One routing method. Its output describes requests, never permission or
// evidence of delivery. The engineering roster is not a source of extra turns.
import { digest, requireRoute as need } from './route-store.js';
import { sealed } from './run-state.js';

export const METHOD = Object.freeze({ id: 'descent', version: '1' });
export const originalIds = Array.from('abcdefghijxy');
const first = ['abcdefx', 'abcghiy', 'acdeghjxy', 'bdfgijxy', 'cefhij'];
const own = 'gdbea';
const early = ['x', 'y', 'x', 'y', null];
const layer = (config, n) => config.seats.critics.filter(s => s.layer === n);
const number = (prefix, i) => prefix + (i + 1);
const series = (p, n) => Array.from({ length: n }, (_, i) => number(p, i));
const rotate = (array, seed) => {
  const offset = parseInt(digest(seed).slice(0, 8), 16) % array.length;
  return [...array.slice(offset), ...array.slice(0, offset)];
};

export function descent(config, seed) {
  const l = [1, 2, 3].map(n => rotate(layer(config, n).map(s => s.lab), [seed, n]));
  const origin = {};
  for (const [i, id] of Array.from(own).entries()) origin[id] = l[0][i];
  for (const [i, id] of Array.from('cfhij').entries()) origin[id] = l[1][i];
  [origin.x, origin.y] = l[2];
  const editor = config.seats.builder.lab;
  const developments = series('develop-', 5);
  const responses = series('peer-', 5);
  const steps = [];
  function add(id, role, actor, read, after, participant = true) {
    steps.push({ id, role, actor, read, after, participant });
  }
  for (const id of originalIds) add(id, 'opening', origin[id], [], []);
  // The barrier and the reading list are deliberately different.
  add('core', 'core', editor, [], originalIds, false);
  add('down-x', 'descent', l[1][0], ['core', 'x', 'a', 'd', 'e'], ['core']);
  add('down-y', 'descent', l[1][1], ['core', 'y', 'b', 'g', 'i'], ['core']);
  const packets = first.map((ids, i) => ['core', ...ids, ...(early[i] ? ['down-' + early[i]] : [])]);
  packets.forEach((read, i) => add(developments[i], 'development', l[0][i], read, ['down-x', 'down-y']));
  add('p19', 'interpretation', editor, ['core', ...developments], developments, false);
  responses.forEach((id, i) => {
    const ring = [0, 1, 2].map(n => developments[(i + n) % developments.length]);
    add(id, 'peer', l[0][i], [...packets[i], ...ring, ...(i < 2 ? ['p19'] : [])], ['p19']);
  });
  return { origin, steps, last: responses };
}

function combinations(ids, n, prefix = []) {
  if (!n) return [prefix.join('')];
  return ids.flatMap((id, i) => combinations(ids.slice(i + 1), n - 1, [...prefix, id]));
}

// The original route measures direct originals at its five development
// seats. Flash has two successive pairs of readers, turns 7 through 10.
// Count the same six opening slots across both waves, including a direct
// reading of one's own opening. A summary is not the underlying original.
export function firstCoverage(record) {
  const compact = !!record.route.creative?.flash;
  const ids = compact ? Object.keys(record.route.creative.answers) : originalIds;
  const readers = record.route.decisions.flatMap(d => {
    const frame = d.choices[0].frame;
    if (frame?.role !== 'development' && !(compact && ['descent', 'orientation'].includes(frame?.role))) return [];
    const step = record.steps.find(s => s.request.id === d.id);
    const execution = step?.execution;
    const attempt = execution?.attempts.at(-1);
    const delivered = attempt?.exposure === 'delivered' && attempt.settlement?.exposure === 'delivered'
      && attempt.packet === execution.promptHash;
    const usable = delivered && sealed(step) && !!JSON.parse(execution.answer.text).text;
    const planned = frame.read.filter(id => ids.includes(id));
    const received = delivered ? execution.frame.sources.filter(s => ids.includes(s.id)) : [];
    // Preserve the twelve-seat historical definition. In the compact
    // profile a delivered pass conveys no idea to combine with a second.
    const material = compact ? received.filter(s => !s.pass) : received;
    const actual = delivered && received.map(s => s.id);
    return [{ planned: (!compact && actual) || planned, delivered: actual, usable: usable && material.map(s => s.id) }];
  });
  const result = {};
  for (const kind of ['planned', 'delivered', 'usable']) {
    const sets = readers.map(r => r[kind]).filter(Boolean);
    const coverage = n => combinations(ids, n).map(key => {
      const count = sets.filter(set => [...key].every(id => set.includes(id))).length;
      return { key, count };
    });
    const pairs = coverage(2), triples = coverage(3);
    result[kind] = { readers: sets.length, pairs: pairs.filter(p => p.count).length,
      triples: triples.filter(t => t.count).length, singles: pairs.filter(p => p.count === 1).length,
      missing: pairs.filter(p => !p.count).map(p => p.key), counts: Object.fromEntries(pairs.map(p => [p.key, p.count])) };
  }
  return result;
}
