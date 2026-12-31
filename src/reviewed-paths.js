// An index over a reviewed body, never a plan editor. No proposed choice
// can synthesize a new combination of independently reviewed components.
import { requireRoute as need } from './route-store.js';
import { OBJECTION_ID } from './ending-matrix.js';

const line = s => typeof s === 'string' && s.trim() && !/[\n\r]/.test(s);
const key = s => line(s) && /^[a-z][a-z0-9-]{0,40}$/.test(s);
const unique = a => Array.isArray(a) && new Set(a).size === a.length;
const ids = a => unique(a) && a.every(key);
const present = (body, text) => line(text) && body.split('\n').includes(text);
const testText = t => `${t.action} => ${t.expect}`;
const okTest = t => [t.action, t.expect].every(s => line(s) && !s.includes('=>'))
  && t.action !== t.expect && !/^(?:test|check|ok|pass|true|C[0-9]+)\.?$/i.test(t.expect);

export function pathOf(index, id) {
  return index.paths.find(p => p.id === id);
}

// All active criteria keep an independently identified observable example.
// This checks fidelity to reviewed examples. It cannot certify their quality.
export function checkPaths(index, body, criteria) {
  const { parts, paths, examples, presentation, recommended } = index;
  need(['B', 'C'].includes(presentation) && typeof index.requiresBuild === 'boolean' &&
    ids(parts.map(p => p.id)) && ids(paths.map(p => p.id)) && pathOf(index, recommended)
    && (presentation !== 'C' || paths.filter(p => p.kind !== 'subset').length >= 2), 'Invalid choices');
  const required = criteria.map((_, i) => 'C' + (i + 1));
  need(required.length && ids(examples.map(t => t.id)) && examples.every(t => okTest(t)
    && required.includes(t.criterion) && present(body, testText(t))), 'Missing reviewed example');
  for (const p of parts) {
    need(ids(p.needs) && ids(p.excludes) && (p.option == null || key(p.option))
      && [p.entry, p.work, p.reason, ...p.verify].every(t => present(body, t))
      && ids(p.tests) && p.tests.length && p.tests.every(id => examples.some(t => t.id === id)),
      'Invalid reviewed work');
    need([...p.needs, ...p.excludes].every(id => id !== p.id && parts.some(q => q.id === id)),
      'Unknown dependency');
  }
  for (const path of paths) {
    const { kind, use, options, proof, reason } = path;
    need(['build', 'advice', 'subset'].includes(kind) && ids(use) && ids(options)
      && present(body, reason) && ids(proof) && proof.length, 'Invalid path');
    const standing = path.standing ?? [];
    need(Array.isArray(standing) && unique(standing.map(s => s.id))
      && standing.every(s => typeof s.id === 'string' && OBJECTION_ID.test(s.id) && proof.includes(s.test)),
    'Invalid standing issue');
    const active = [];
    for (const id of use) {
      const part = parts.find(p => p.id === id);
      need(part && part.needs.every(k => active.includes(k))
        && !part.excludes.some(k => use.includes(k)), 'Incompatible or missing dependency');
      need(!part.option || options.includes(part.option), 'Unchosen obligation');
      active.push(id);
    }
    const selected = parts.filter(p => active.includes(p.id));
    const checks = selected.flatMap(p => p.tests);
    need(options.every(choice => selected.some(p => p.option === choice)), 'Unimplemented choice');
    if (kind === 'advice') {
      need(!index.requiresBuild && !use.length && !options.length && !path.defaults
        && [path.advice, path.limits, path.reconsider].every(t => present(body, t)), 'Inapplicable advice');
    } else {
      need(use.length && unique(checks) && proof.every(id => checks.includes(id)), 'Missing path check');
      need(path.defaults && Object.keys(path.defaults).length === options.length
        && options.every(k => typeof path.defaults[k] === 'boolean'), 'Missing operating choice');
    }
    const covered = proof.map(id => examples.find(t => t.id === id)?.criterion);
    need(!covered.includes(undefined) && (kind === 'subset' || required.every(c => covered.includes(c))),
      'Missing mandatory check');
  }
  return index;
}

export function selectedParts(index, path) {
  return path.use.map(id => {
    const part = index.parts.find(p => p.id === id);
    const standing = path.standing?.filter(s => part.tests.includes(s.test)) ?? [];
    return { ...part, standing, tests: part.tests.map(k => index.examples.find(t => t.id === k)) };
  });
}

// Render only approved facts into the existing milestone and contract formats.
// A default applies to operation. A false default still has build obligations.
export function materials(parts, defaults, status, ref) {
  const obligations = [];
  // The trusted index binds the standing ID to the applicable work and
  // its check. Never transfer raw claim text about an unchosen option.
  const citedWork = (p, test) => {
    const ids = p.standing?.filter(s => !test || s.test === test).map(s => s.id);
    return ids?.length ? p.work + ' [' + ids.join(', ') + ']' : p.work;
  };
  const milestones = parts.map((p, i) => {
    const exit = p.tests.map(t => {
      const setting = p.option ? ' ' + p.option + ' = ' + defaults[p.option] : '';
      obligations.push({ id: t.id, text: citedWork(p, t.id) + setting, criterion: t.criterion, check: testText(t) });
      return `- check: ${t.criterion} | ${testText(t)}`;
    });
    return [`### M${i + 1} - ${p.id}`, 'Entry: ' + p.entry, 'Work: ' + citedWork(p),
      'Exit:', ...exit].join('\n');
  });
  const settings = Object.entries(defaults).map(([k, v]) => `${k} = ${v}`);
  const verify = parts.flatMap(p => p.verify);
  const draft = parts.flatMap(p => [p.entry, citedWork(p), p.reason, ...p.tests.map(testText), ...p.verify])
    .concat(settings).join('\n');
  const text = [`Status: ${status}`, `<!-- derived ${ref.source} ${ref.selection} -->`,
    ...(verify.length ? ['## Verify First', ...verify] : []),
    ...settings, '## Milestones', ...milestones, '## Final checklist',
    ...obligations.map(o => '- [ ] ' + o.check)].join('\n\n');
  return { draft, text, contract: { obligations } };
}
