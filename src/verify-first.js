// 0.8.4 D17 (plan A T1.3, slice 1; STEP3 F4; T3.3 entries 2, 3 and 5): the "Verify first" list. List 1 is written by the HANDOFF SEAT from the plan's UNVERIFIED markers (the seat paragraph of entry 2 asks for it); the
// harness reads it back, checks that no marker is left out, and appends the one harness line of entry 5. Pure and offline. Every sentence here is a held word (test/held-prompts/held-084-a.js) and does nothing until
// src/roles.js records it: with the words unrecorded every function returns its input and the gap check returns no gap (T1.3: the gap "ships with List 1, after the maintainer's yes on T3.3's entry 2, since without
// that section every handoff would get it"). The callers are src/cli.js (the gap check: both lintMilestones calls pass the plan) and, for the entry-5 line, the run's handoff stage in src/chain.js and the `--from-run` block in src/cli.js.
//
// What the heuristics are, so the plan and the code cannot drift:
//   - The "Verify first" section of a seat's handoff is a markdown heading that starts "Verify first" (any level, an optional number before it, anything after it) with the lines up to the next heading, or a line that starts with the label "Verify first:" with the lines that follow
//     it up to a blank line or the next heading.
//   - Use a complete claim or settle-by phrase (8 or more characters), an identifier-like token or
//     an existing F-number label. None may silently stand for a second marker. Check the content,
//     omitting the heading and appended harness line. The empty case names nothing.
import { held } from './held-roles.js';
import { unverifiedMarkers } from './claim-markers.js';

const norm = s => String(s ?? '').toLowerCase().replace(/[\s ]+/g, ' ').replace(/[`'"*’‘“”]/g, '').trim();
const HEADING = /^\s{0,3}#{1,6}\s+/;
const LABEL = /^\s*(?:[-*]\s*)?\**verify first\**\s*:/i;
const HEAD_VF = /^\s{0,3}#{1,6}\s+(?:\d+(?:\.\d+)*[.)]?\s+)?\**verify first\b.*$/i;   // "## Verify first", "## 2. Verify first", "## Verify first (before any code)"
const heldText = name => { const t = held(name)?.(); return typeof t === 'string' && t ? t : null; };

/** The section of a seat's handoff text: { found, start, end, lines } with `start` the index of its first line and `end` one past its last non-empty line (indexes into the text's lines). */
export function verifyFirstSection(handoff) {
  const all = String(handoff ?? '').split('\n');
  for (let i = 0; i < all.length; i += 1) {
    const headingForm = HEAD_VF.test(all[i]);
    if (!headingForm && !LABEL.test(all[i])) continue;
    const inline = !headingForm && /:\s*\S/.test(all[i]);   // "Verify first: nothing - ..." keeps its content on the label line
    let end = i + 1;
    if (!inline) {
      while (end < all.length && !HEADING.test(all[end])) {
        if (!headingForm && end > i + 1 && all[end].trim() === '') break;   // a label's block ends at its first blank line; a heading's section at the next heading
        end += 1;
      }
    }
    while (end > i + 1 && all[end - 1].trim() === '') end -= 1;
    return { found: true, start: i, end, lines: all.slice(i, end) };
  }
  return { found: false, start: -1, end: -1, lines: [] };
}

const tokensOf = text => (String(text).match(/[A-Za-z_][\w./-]{3,}/g) || []).map(t => t.replace(/[.,;:/-]+$/, '')).filter(t => t.length >= 5 && /[_/.]|[a-z][A-Z]/.test(t)).map(t => t.toLowerCase());
// Compare complete phrases and whole identifiers. A label is evidence only
// when the plan actually puts it at the start of a marked assertion.
const phrase = text => norm(text).replace(/[.!?\s]+$/, '');
function references({ claim, body }) {
  const words = new Set([...tokensOf(claim), ...tokensOf(body)]);
  const full = phrase(claim);
  const label = /^(f\d+)(?:\s*[:)]\s*|\s+[–—-]\s+|\s+)/.exec(full);
  if (label) words.add(label[1]);
  const phrases = [full, phrase(body)];
  if (label) phrases.push(full.slice(label[0].length));
  for (const p of phrases) if (p.length >= 8) words.add(p);
  return words;
}

function mentions(text, word) {
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const end = at + word.length;
    if (/[\p{L}\p{N}_./-]/u.test(text[at - 1] ?? '')) continue;
    if (/[\p{L}\p{N}_/-]/u.test(text[end] ?? '')) continue;
    if (text[end] === '.' && /[\p{L}\p{N}_]/u.test(text[end + 1] ?? '')) continue;
    return true;
  }
  return false;
}

function unnamed(markers, handoff) {
  const [first = '', ...rest] = verifyFirstSection(handoff).lines;
  const inline = LABEL.test(first) ? first.replace(LABEL, '') : '';
  const lines = [inline, ...rest].filter(line => line !== heldText('handoffNoTestsLine')).map(norm).filter(Boolean);
  if (!lines.length || /^nothing(?:\s*[-–—]|$)/.test(lines[0])) return markers;
  const hay = lines.join(' ');
  // Count each reference once per marker. A shared path, label or
  // instruction alone cannot distinguish the two checks.
  const refs = markers.map(references);
  const counts = new Map();
  for (const words of refs) for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  return markers.filter((m, i) => ![...refs[i]].some(w => counts.get(w) === 1 && mentions(hay, w)));
}

/**
 * Gaps for a handoff: [{ kind: 'verify_first_missing', message }], one per UNVERIFIED marker of the plan's own sections that the handoff's "Verify first" section does not name (T1.3, F4: the gap check and List 1 read
 * one set). Inert (always []) until the seat paragraph of entry 2 is recorded; also [] when the plan has no marker. The message is A-DRAFT (plan A l.93).
 */
export function verifyFirstGaps({ plan, handoff }) {
  if (!heldText('verifyFirstParagraph')) return [];
  const markers = unverifiedMarkers(plan);
  if (!markers.length) return [];
  return unnamed(markers, handoff).map(m => ({ kind: 'verify_first_missing', message: `section ${m.section} of the plan rests on '${m.claim.slice(0, 80)}', which the plan marks UNVERIFIED, and the 'Verify first' section does not name it.` }));
}

const DEPENDENCY_ANCHOR = 'If the plan has the build session install or download anything';
const STATUS_ANCHOR = 'Say which, and why, in the next section.';
const once = (text, anchor, what) => {
  const found = String(text).split(anchor).length - 1;
  if (found !== 1) throw new Error(`withVerifyFirst: the handoff prompt must carry ${what} once (found ${found}), so the "Verify first" words have no place to go`);
};

/**
 * The handoff seat's system text with the drafted seat words (T3.3 entry 2, with STEP3 F4's sentence): the "Verify first" paragraph goes right BEFORE the dependency paragraph, and (milestone form only, entry 3) the
 * needs_evidence rule right after the Status instruction. Inert while the words are unrecorded; loud when an anchor is not in the text exactly once.
 */
export function withVerifyFirst(system, { milestones = false } = {}) {
  let out = String(system);
  const paragraph = heldText('verifyFirstParagraph');
  if (paragraph) { once(out, DEPENDENCY_ANCHOR, 'the dependency paragraph'); out = out.replace(DEPENDENCY_ANCHOR, () => `${paragraph}\n\n${DEPENDENCY_ANCHOR}`); }
  const rule = milestones ? heldText('verifyFirstStatusRule') : null;
  if (rule) { once(out, STATUS_ANCHOR, 'the Status instruction'); out = out.replace(STATUS_ANCHOR, () => `${STATUS_ANCHOR} ${rule}`); }
  return out;
}

/**
 * T3.3 entry 5, as the plan places it ("the last line of List 1"; entry 2: it "may still follow the 'nothing' line"): when no fenced block of the task is a test file (src/fence-tests.js noFencedTestFile), the harness
 * appends its line after the last line of the seat's "Verify first" section; if the seat wrote none, the line is appended at the end of the text as its own line (the missing section is reported by the gap check). Inert while
 * the line is unrecorded, idempotent, and never touches the text otherwise.
 */
export function withNoTestsLine(handoff, noFencedTestFile) {
  const line = heldText('handoffNoTestsLine');
  const text = String(handoff ?? '');
  if (!noFencedTestFile || !line || text.includes(line)) return text;
  const sec = verifyFirstSection(text);
  if (!sec.found) return `${text.replace(/\s+$/, '')}\n\n${line}\n`;
  const lines = text.split('\n');
  lines.splice(sec.end, 0, line);
  return lines.join('\n');
}
