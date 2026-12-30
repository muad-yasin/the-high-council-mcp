// Private path review. Only the separate holder supplies these notes, against
// the signed source, before reviewing the proposed index. Never infer the
// inventory from that index, from criterion counts or from the generated work.
// A reviewer must still establish applicability and judge meaning.
import { isDeepStrictEqual as same } from 'node:util';
import { hasControlCode, hiddenIn } from './hidden-chars.js';
import { textSha256 } from './text-labels.js';
import { digest } from './route-store.js';

const key = s => typeof s === 'string' && /^[a-z][a-z0-9-]{0,40}$/.test(s);
const unique = xs => Array.isArray(xs) && xs.length > 0 && xs.every(key) && new Set(xs).size === xs.length;
const match = (a, b) => a.length === b.length && a.every(x => b.includes(x));
const line = t => t.action + ' => ' + t.expect;

export class RequiredChecksError extends Error {
  constructor(stage, id) {
    super('Required checks need review at ' + stage + (key(id) ? ' (' + id + ')' : ''));
    this.controlFlow = true;
    this.reason = this.message;
  }
}
function requireCheck(ok, stage, id) {
  if (!ok) throw new RequiredChecksError(stage, id);
}

// Compare the holder's own list with the signed body before considering an
// index, selected path, proposed handoff or display. No execution or rewriting.
// Positions are one-based LF lines. They are private diagnostics only.
// This never certifies semantic coverage, including of prose without arrows.
export function signedOutcomes(notes, body) {
  requireCheck(typeof body === 'string' && body.length && textSha256(body) === notes?.signed
    && Array.isArray(notes.cases), 'signed text');
  const fields = ['version', 'run', 'signed', 'criteria', 'paths', 'cases'];
  if (notes.version === 2) fields.push('codeExamples');
  requireCheck(same(Object.keys(notes).sort(), fields.sort()), 'inventory fields');
  const exceptions = notes.version === 2 ? notes.codeExamples : [];
  requireCheck((notes.version === 1 && !Object.hasOwn(notes, 'codeExamples')) ||
    (notes.version === 2 && Array.isArray(exceptions) && exceptions.length), 'source version');
  const lines = body.split('\n'), excused = new Set(), found = new Map(), actions = new Set();
  const issues = [], omitted = [], matched = [];
  for (const x of exceptions) {
    // A very narrow exception. The holder must explicitly describe a code
    // illustration at this exact line of this reviewed source. An arrow in
    // general prose, quoted text or an arbitrary fence cannot be waived.
    const n = x?.number;
    requireCheck(Number.isSafeInteger(n) && n > 1 && n < lines.length && !excused.has(n)
      && x.line === lines[n - 1] && typeof x.reason === 'string' && x.reason.trim()
      && /^~~~(?:java|type)script$/.test(lines[n - 2]) && lines[n] === '~~~'
      && /^const [a-zA-Z_]\w* = \([a-zA-Z_]\w*\) => [a-zA-Z_]\w*;$/.test(x.line), 'code example');
    excused.add(n);
  }
  for (const c of notes.cases) {
    requireCheck(typeof c?.line === 'string' && c.line.trim() && !found.has(c.line), 'inventory row', c?.id);
    found.set(c.line, c.id);
  }
  const seen = new Set();
  let fence = '';
  for (const [i, line] of lines.entries()) {
    const n = i + 1;
    const mark = /^\s*(```+|~~~+)/.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = '';
    if (excused.has(n)) {
      requireCheck(fence === '~~~' && !found.has(line), 'code example');
      continue;
    }
    if (!/=\s*>|⇒|⟹|→|＝＞/.test(line)) continue;
    const halves = line.split(' => ');
    if (fence || mark || halves.length !== 2 || halves.some(s => !s.trim() || /=\s*>|⇒|⟹|→|＝＞/.test(s))
        // Keep horizontal tabs and legitimate script and emoji characters.
        // A control or invisible break can split one apparent obligation.
        || hasControlCode(line.replaceAll('\t', '')) || hiddenIn(line, { allowQuiet: true })
        || seen.has(line) || actions.has(halves[0].trim())) {
      issues.push(n);
      continue;
    }
    seen.add(line);
    actions.add(halves[0].trim());
    if (found.has(line)) matched.push(n);
    else omitted.push(n);
  }
  const absent = [...found.keys()].filter(line => !seen.has(line)).map(line => found.get(line));
  return { scope: 'explicit_only', matched, omitted, ambiguous: issues, absent, exceptions: [...excused] };
}

export function requirementId(notes, head, body) {
  requireCheck(notes && notes.run === head.run && notes.signed === head.signed && notes.criteria === head.criteria
    && Array.isArray(notes.paths) && unique(notes.paths.map(p => p?.id))
    && Array.isArray(notes.cases) && unique(notes.cases.map(c => c?.id)), 'source');
  const checked = signedOutcomes(notes, body);
  requireCheck(!checked.ambiguous.length, 'ambiguous signed line ' + checked.ambiguous[0]);
  requireCheck(!checked.omitted.length, 'missing signed line ' + checked.omitted[0]);
  requireCheck(!checked.absent.length, 'inventory row', checked.absent[0]);
  return digest(notes);
}

function applicable(notes, path) {
  return notes.cases.flatMap(({ id, line, criterion, on }) => {
    const rule = on.find(r => r.path === path.id);
    return rule ? [{ id, line, criterion, part: rule.part, option: rule.option, cited: rule.cited }] : [];
  });
}

// Run after the structural checks, at binding and again on every reopen.
// All offered paths must have an explicit scope, including subsets and advice.
export function checkRequirements(notes, index, body) {
  const paths = notes.paths.map(p => p.id);
  requireCheck(match(paths, index.paths.map(p => p.id)), 'paths');
  const source = new Set(body.split('\n'));
  for (const c of notes.cases) {
    const t = index.examples.find(t => t.id === c.id);
    requireCheck(t && t.criterion === c.criterion && line(t) === c.line && source.has(c.line)
      && Array.isArray(c.on) && unique(c.on.map(r => r?.path))
      && c.on.every(r => paths.includes(r.path) && typeof r.cited === 'boolean'
        && (r.option === null || key(r.option)) && (r.part === null || key(r.part))), 'source example', c.id);
  }
  requireCheck(index.examples.length === notes.cases.length, 'example inventory');
  requireCheck(index.parts.every(part => index.paths.some(p => p.use.includes(part.id))), 'unassigned work');
  for (const path of index.paths) {
    const approved = notes.paths.find(p => p.id === path.id);
    const cases = applicable(notes, path);
    requireCheck(path.kind === approved.kind && same(approved.defaults, path.defaults ?? {})
      && cases.length && new Set(cases.map(c => c.line)).size === cases.length, 'scope', path.id);
    for (const c of cases) {
      requireCheck(path.proof.includes(c.id) === c.cited, 'citation', c.id);
      if (path.kind === 'advice') {
        requireCheck(c.cited && c.part === null && c.option === null, 'advice', c.id);
      } else {
        const part = index.parts.find(p => p.id === c.part);
        requireCheck(part && path.use.includes(c.part) && (part.option ?? null) === c.option
          && part.tests.includes(c.id), 'active work', c.id);
      }
    }
    const tests = index.parts.filter(p => path.use.includes(p.id)).flatMap(p => p.tests);
    requireCheck(path.proof.length === cases.filter(c => c.cited).length
      && (path.kind === 'advice' || tests.length === cases.length),
      'additional checks', path.id);
  }
}

export function checkAdvice(notes, path, advice) {
  const cases = applicable(notes, path);
  requireCheck(advice.checks.length === cases.length, 'advice', path.id);
  for (const c of cases) {
    const t = advice.checks.find(t => t.id === c.id);
    requireCheck(t && t.criterion === c.criterion && line(t) === c.line, 'advice', c.id);
  }
}

// Check the rendered destinations independently. Equal outputs from the same
// producer are insufficient when an example was lost before rendering.
export function checkRendered(notes, path, { draft, text, contract }) {
  const cases = applicable(notes, path);
  const known = new Set(notes.cases.map(c => c.line));
  requireCheck(cases.length && notes.paths.some(p => p.id === path.id && same(p.defaults, path.defaults)), 'decision', path.id);
  const lines = draft.split('\n').filter(s => known.has(s));
  const sections = text.split('## Final checklist\n\n');
  requireCheck(sections.length === 2, 'checklist');
  const milestones = sections[0].split(/^### M[1-9][0-9]* - /m).slice(1).map(s => s.trimEnd().split('\n'));
  const last = sections[1].split('\n\n');
  const rows = contract.obligations;
  requireCheck(same(milestones.map(m => m[0]), path.use) && rows.length === cases.length
    && lines.length === cases.length && last.length === cases.length
    && milestones.flat().filter(s => s.startsWith('- check: ')).length === cases.length, 'rendering', path.id);
  for (const c of cases) {
    const row = rows.find(o => o.id === c.id);
    const step = milestones.find(m => m[0] === c.part);
    requireCheck(step?.includes('- check: ' + c.criterion + ' | ' + c.line), 'milestone', c.id);
    requireCheck(last.includes('- [ ] ' + c.line), 'checklist', c.id);
    requireCheck(lines.includes(c.line), 'draft', c.id);
    requireCheck(row && row.criterion === c.criterion && row.check === c.line
      && (!c.option || row.text.endsWith(' ' + c.option + ' = ' + path.defaults[c.option])), 'contract', c.id);
  }
}
