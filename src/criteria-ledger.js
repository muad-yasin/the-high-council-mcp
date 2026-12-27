// Sign-off is bound to the approved list (item 194). The historical name
// and position heuristics below are descriptive only. No vote, evidence,
// replacement text or new indexed objection can rely on them.

import { isReadableVerdict, isMetVerdict } from './criteria-kinds.js';

/** Positional ids for a criteria list: C1, C2, ... (the list order is the run's, and fixed for it). */
export const criterionIds = criteria => (Array.isArray(criteria) ? criteria : []).map((_, i) => `C${i + 1}`);

// Item 194. Decide identity on the original strings, never on a bag of
// words. Display grammar only. Preserve Unicode, internal spaces, path and
// identifier case, quotes, units, comparison signs and every number.
const clean = value => typeof value === 'string' ? value.trim() : '';
const wrappers = [['**', '**'], ['`', '`'], ['“', '”'], ['‘', '’'], ['"', '"'], ["'", "'"]];
function unquote(s) {
  for (const [left, right] of wrappers) {
    if (s.startsWith(left) && s.endsWith(right) && s.length > left.length + right.length) {
      return s.slice(left.length, -right.length).trim();
    }
  }
  return s;
}
// A single sentence stop on a plain line of words is optional. Do not
// trim punctuation on code, numbers, filenames or quoted strings.
const prose = s => /^[A-Za-z]+(?: [A-Za-z]+)+\.$/.test(s) ? s.slice(0, -1) : s;
function binding(value) {
  const raw = clean(value);
  const id = /^C([1-9]\d*)$/.exec(raw);
  if (id) return { number: Number(id[1]), idOnly: true, raw };
  const m = /^(?:(?:C|Criterion )([1-9]\d*)(?:[.:)] +| +)|(?:\(([1-9]\d*)\)|([1-9]\d*)[.):]) +)/.exec(raw);
  const body = m ? raw.slice(m[0].length) : raw;
  return { raw, body, text: unquote(body), ...(m && { number: Number(m[1] ?? m[2] ?? m[3]) }) };
}
// Ordinary lists can contain a title which already starts with its
// own marker. Copying that entire title is lossless. The private route
// continues to require titles without a leading display marker.
export const hasCriterionMarker = value => binding(value).number !== undefined;

function matchesTitle(ref, title) {
  return !!title && !!ref.text &&
    (ref.raw === title || ref.body === title || prose(ref.text) === prose(title));
}
function binds(ref, criterion, number) {
  const c = clean(criterion);
  if (!c || (ref.number !== undefined && ref.number !== number)) return false;
  if (ref.idOnly) return true;
  if (!matchesTitle(ref, c)) return false;
  // A second number must not name another entry, even under wrappers.
  const nested = ref.text !== ref.raw ? binding(ref.text).number : undefined;
  return nested === undefined || nested === number;
}
export function criterionConflict(row, text, number) {
  return !binds(binding(row), text, number);
}
function indexOfBinding(ref, list) {
  if (ref.number !== undefined) {
    const i = ref.number - 1;
    if (!binds(ref, list[i], i + 1)) return -1;
    // Consider both readings of a labelled row. If either the complete
    // title or the text after the marker also names a different item,
    // the reviewer must choose a bare ID. Never assign by row position.
    if (!ref.idOnly && list.some((item, k) => k !== i && matchesTitle(ref, clean(item)))) return -1;
    return i;
  }
  let index = -1;
  for (let i = 0; i < list.length; i++) {
    if (!binds(ref, list[i], i + 1)) continue;
    if (index >= 0) return -1;
    index = i;
  }
  return index;
}
export function criterionIndexOf(text, criteria) {
  return Array.isArray(criteria) ? indexOfBinding(binding(text), criteria) : -1;
}

// A duplicate supplies no evidence, in either order. Include conflicting
// numbered claims when counting duplicates. Rows for other requirements
// are independent, including when a judge raised several distinct defects.
function rowsPerCriterion(rows, list, ids) {
  const out = ids.map(() => []);
  const seen = new Set();
  for (const r of rows) {
    const ref = binding(r.criterion);
    const i = indexOfBinding(ref, list);
    const slot = i >= 0 ? i : ref.number - 1;
    if (!(slot >= 0 && slot < list.length)) continue;
    if (seen.has(slot)) out[slot] = [];
    else if (i >= 0) out[slot].push(r);
    seen.add(slot);
  }
  return out;
}

// Compatibility for ordinary objection keys and descriptive failure grouping.
const norm = s => String(s ?? '').toLowerCase().replace(/[`*_"'‘’“”]/g, '').replace(/\s+/g, ' ').replace(/[.;:,]+$/, '').trim();

// A row names its criterion when it equals it after normalisation, or (a reviewer that trims or
// extends a long criterion) one contains the other and the shorter side is at least 12 characters,
// or it is the id itself ("C3"), or (a reviewer that drops a word in the middle: a debate run lost a whole sign-off
// table to "shows a declared model as declared rather than verified" for "... rather than as verified") the shorter
// text of at least 8 words is the longer one with at most 2 words removed, in order. Only `names` reads this; the
// exact match and the one-criterion-per-row rule in rowsPerCriterion are untouched, so a row that fits two criteria names none.
const wordsDropped = (a, b) => {
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (s.length < 8 || l.length - s.length > 2) return false;
  let i = 0;
  for (const w of l) if (i < s.length && w === s[i]) i++;
  return i === s.length;
};
// PR #2 fix unit (item 8; Sol): the words that DECIDE what a criterion requires. A row that is the criterion with ONE of these changed, "must write" for "must not write", "at least three" for "at most three", "thirty" for "three", is another requirement: the dropped-words
// match (`names`) and the position reading (`byPosition`, guard G6) must not put its verdict on the criterion. Negations count as one class (cannot = not), a bound or comparison word counts as itself, a number by its value (3 = three; only a SUBSTITUTED number counts). Only a row that is NEAR the criterion is
// compared (at most MAX_REQUIREMENT_EDITS words differ, counted as a multiset, so a dropped "the" or "as" is no edit that matters): a heavily reworded row has no word-for-word pair to compare, real judges condense long criteria this way (B3 run 5: 372 of 3102 table rows), and
// the position reading stays the evidence for it, as before. The same guard applies to trims, extensions and repair by position.
const NEGATION_WORDS = new Set(['not', 'no', 'never', 'cannot', 'cant', 'dont', 'doesnt', 'didnt', 'wont', 'isnt', 'arent', 'wasnt', 'werent', 'shouldnt', 'mustnt', 'without', 'nor', 'none', 'neither', 'nothing', 'nobody']);
const BOUND_WORDS = new Set(['least', 'most', 'more', 'less', 'fewer', 'fewest', 'than', 'exceed', 'exceeds', 'exceeding', 'over', 'under', 'above', 'below', 'minimum', 'maximum', 'min', 'max', 'only']);
const NUMBER_WORDS = new Map([...'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ').map((w, i) => [w, i]), ['thirty', 30], ['forty', 40], ['fifty', 50], ['sixty', 60], ['seventy', 70], ['eighty', 80], ['ninety', 90], ['hundred', 100], ['thousand', 1000]]);
export const MAX_REQUIREMENT_EDITS = 4;
// A text's words, each a canonical token: 'neg' for any negation, 'n:<value>' for a number, else the word; a row's leading list number ("3.", "C3:") is its position, not a number of the requirement.
// Keep 0.8.4 identity hashing reproducible for ordinary run records only.
const historicalTokens = text => (norm(text).replace(/^\s*(?:c|criterion\s*)?\d{1,2}\s*[.):\-]\s*/i, '').match(/[a-z0-9]+/g) || []).map(t => (NEGATION_WORDS.has(t) ? 'neg' : NUMBER_WORDS.has(t) ? `n:${NUMBER_WORDS.get(t)}` : /^\d+/.test(t) ? `n:${Number(/^\d+/.exec(t)[0])}` : t));
const isNumber = t => t.startsWith('n:');
const sameTokens = (x, y) => {
  const left = new Map(); for (const t of y) left.set(t, (left.get(t) || 0) + 1);
  const added = [];   // words of `a` the criterion does not have
  for (const t of x) { if (left.get(t) > 0) left.set(t, left.get(t) - 1); else added.push(t); }
  const removed = [...left].flatMap(([t, n]) => Array(n).fill(t));   // words of the criterion `a` does not have
  if (added.length + removed.length > MAX_REQUIREMENT_EDITS) return true;
  if ([...added, ...removed].some(t => t === 'neg' || BOUND_WORDS.has(t))) return false;   // a negation or a bound gained, lost or swapped
  return !(added.some(isNumber) && removed.some(isNumber));   // a number SUBSTITUTED (a number only dropped or only added is left to the other rules: in a long criterion it is mostly a retyping drift)
};
// Only the key used to recognise an existing objection may use this reading.
const historicalNames = (row, text, id) => {
  const r = norm(row);
  if (!r) return false;
  if (r === id.toLowerCase()) return true;
  const c = norm(text);
  if (r === c) return true;
  const [short, long] = r.length <= c.length ? [r, c] : [c, r];
  return (short.length >= 12 && long.includes(short)) || (wordsDropped(r.split(' '), c.split(' ')) && sameTokens(historicalTokens(r), historicalTokens(c)));
};

// An explicit row number constrains both the text match and the fallback. A
// number within the requirement (3.5 seconds, 10-20 files) is never a marker.
const LIST_MARKER = /^(?:(?:c|criterion\s*)(\d+)(?:\s*[.):\-]\s*|\s+|$)|\(?(\d{1,3})[.):\-]\s+)/;
function rowNumber(row) {
  const match = LIST_MARKER.exec(norm(row));
  return match && Number(match[1] ?? match[2]);
}
const rowWords = text => norm(text).replace(LIST_MARKER, '');
const requirementTokens = text => (rowWords(text).match(/[+-]?\d+(?:\.\d+)?%?|[a-z][a-z0-9]*/g) || []).map(t => {
  if (NEGATION_WORDS.has(t)) return 'neg';
  if (NUMBER_WORDS.has(t)) return 'n:' + NUMBER_WORDS.get(t);
  return /^[+-]?\d/.test(t) ? 'n:' + t : t;
});
export const sameRequirementWords = (a, b) => sameTokens(requirementTokens(a), requirementTokens(b));

function descriptionDiffers(row, text, number) {
  const ordinal = rowNumber(row);
  if (ordinal !== null && ordinal !== number) return true;
  if (norm(row) === 'c' + number) return false;
  return !sameRequirementWords(row, text);
}
const names = (row, text, id) => {
  const r = norm(row);
  const c = norm(text);
  if (!r) return false;
  if (r === id.toLowerCase() || r === c) return true;
  const [short, long] = r.length <= c.length ? [r, c] : [c, r];
  return ((short.length >= 12 && long.includes(short)) || wordsDropped(r.split(' '), c.split(' ')))
    && !descriptionDiffers(r, c, Number(id.slice(1)));
};

// Old text and position grouping. Keep separate from rowsPerCriterion.
const exactly = (row, text, id) => { const r = norm(row); return !!r && (r === id.toLowerCase() || r === norm(text)); };
function descriptiveRows(rows, list, ids) {
  const out = ids.map(() => []);
  for (const r of rows) {
    const exact = ids.map((id, i) => (exactly(r.criterion, list[i], id) ? i : -1)).filter(i => i >= 0);
    if (exact.length) { out[exact.find(i => !out[i].length) ?? exact[0]].push(r); continue; } // two criteria with identical text take one row each
    const loose = ids.map((id, i) => (names(r.criterion, list[i], id) ? i : -1)).filter(i => i >= 0);
    if (loose.length === 1) out[loose[0]].push(r);
  }
  if (out.some(x => !x.length)) return byPosition(rows, list, ids, out) ?? out;
  return out;
}

// Historical placement checks for grouping an existing failure with its row.
//   G1 complete: exactly one row per criterion the judge was asked for.
//   G2 its own words: each row's best word overlap (the same measure the catalog used: lower-cased [a-z0-9]+ words, a leading list number left out, Jaccard) is with its own position's criterion, and strictly (a tie fails).
//   G3 numbers agree: a leading list number on a row ("7.", "7)", "C7:", "criterion 7 -") is its own position.
//   G4 no text match elsewhere: a row the text match above placed (an exact or a single loose match) was placed at its own position.
//   G6 same requirement words (item 8): a negation, a bound (least, most, more than ...) or a number that differs between the row and its position's criterion puts the row on no criterion (sameRequirementWords above).
//   G5 not too short to claim a criterion: a row of fewer than 12 characters (after the normalisation the match uses) is never placed by position, the same floor the text match puts on a contained text ("plan" does
//      not stand for "The plan names a data store"). In the catalog's retyped tables every row has 12 words or more, so the floor refuses none of them.
//   G2 and G5 judge only the rows the text match could not place; a row it placed at its own position (its words, or its id "C3") stands as placed.
const wordSet = s => new Set(rowWords(s).match(/[a-z0-9]+/g) || []);
const jaccard = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n / ((a.size + b.size - n) || 1); };
function byPosition(rows, list, ids, textOut) {
  if (rows.length !== list.length) return null;   // G1
  const placedAt = new Map(textOut.flatMap((rs, i) => rs.map(r => [r, i])));
  const words = list.map(wordSet);
  for (const [k, r] of rows.entries()) {
    if (placedAt.has(r) && placedAt.get(r) !== k) return null;   // G4
    const n = rowNumber(r.criterion);
    if (n !== null && n !== k + 1) return null;
    if (placedAt.has(r)) continue;   // placed by the text match at its own position (its words, or its id "C3"): G5 and G2 judge only the rows the text match could not place
    if (norm(r.criterion).length < 12) return null;   // G5
    const sims = words.map(w => jaccard(wordSet(r.criterion), w));
    const best = Math.max(...sims);
    if (!(best > 0) || sims[k] !== best || sims.filter(s => s === best).length !== 1) return null;   // G2
    if (!sameRequirementWords(r.criterion, list[k])) return null;   // G6: its own words decide the requirement: not, least/most, a number. Word overlap cannot see them (item 8)
  }
  return ids.map((_, k) => [rows[k]]);
}

// Which criterion each table row is actually allowed to represent.
export function rowCriterionIndex(critique, criteria) {
  const list = Array.isArray(criteria) ? criteria : [];
  const rows = rowsOf(critique);
  if (!list.length || !rows.length) return new Map();
  return new Map(rowsPerCriterion(rows, list, criterionIds(list)).flatMap((rs, i) => rs.map(r => [r, i])));
}

/**
 * Which criteria a reply's table left out. Returns null when there is nothing to record: the reply
 * has no table at all (a different failure, visible on its own), or every criterion has a row.
 * Otherwise { criterion_ids, table_rows, criteria_total }.
 */
export function missingCriteriaRows(critique, criteria) {
  const list = Array.isArray(criteria) ? criteria : [];
  const rows = Array.isArray(critique?.criteria) ? critique.criteria.filter(r => r && typeof r === 'object' && !Array.isArray(r)) : [];
  if (!list.length || !rows.length) return null;
  const ids = criterionIds(list);
  const per = rowsPerCriterion(rows, list, ids);
  const missing = ids.filter((id, i) => !per[i].length);
  return missing.length ? { criterion_ids: missing, table_rows: rows.length, criteria_total: list.length } : null;
}

const rowsOf = critique => (Array.isArray(critique?.criteria) ? critique.criteria.filter(r => r && typeof r === 'object' && !Array.isArray(r)) : []);

// Historical lookup for existing objection keys.
function lookup(text, criteria, fits) {
  const list = Array.isArray(criteria) ? criteria : [];
  const ids = criterionIds(list);
  const exact = ids.map((id, i) => (exactly(text, list[i], id) ? i : -1)).filter(i => i >= 0);
  if (exact.length) return exact.length === 1 ? exact[0] : -1;
  const loose = ids.map((id, i) => (fits(text, list[i], id) ? i : -1)).filter(i => i >= 0);
  return loose.length === 1 ? loose[0] : -1;
}
// Use only to avoid duplicating a stated objection on a descriptive table.
export function descriptiveRowIndex(critique, criteria) {
  const list = Array.isArray(criteria) ? criteria : [];
  return new Map(descriptiveRows(rowsOf(critique), list, criterionIds(list)).flatMap((rs, i) => rs.map(r => [r, i])));
}
// Do not use this for verdicts or evidence. The 0.8.4 text key is already in
// saved replies and retag requests. Changing that key would orphan the hold.
export const historicalObjectionIndex = (text, criteria) => lookup(text, criteria, historicalNames);

/** The MET rows of `critique`'s table that the gate assigns to criterion number `index` (src/criteria-ledger.js rowsPerCriterion, the assignment signoffTableGap reads): `evidence` text only, in table order. */
export function metEvidenceFor(critique, criteria, index) {
  const list = Array.isArray(criteria) ? criteria : [];
  if (!(index >= 0 && index < list.length)) return [];
  return (rowsPerCriterion(rowsOf(critique), list, criterionIds(list))[index] || [])
    .filter(r => typeof r.verdict === 'string' && isMetVerdict(r.verdict) && typeof r.evidence === 'string')
    .map(r => r.evidence.trim()).filter(Boolean);
}

/**
 * What a sign-off's table lacks for it to count under `signoff_table.required` (owner decision 1, 5 Oct 2026: "a judge's sign-off without a full per-criterion
 * table with evidence does not count"). null when the table is full: a row for every criterion, each with non-empty evidence. Otherwise
 * { kind: 'no_table' | 'missing_rows' | 'unbound_rows' | 'no_evidence' | 'unreadable_verdict', criterion_ids, table_rows, criteria_total } (the first kind that applies, in that order).
 * A run with no criteria has nothing to check.
 */
export function signoffTableGap(critique, criteria) {
  const list = Array.isArray(criteria) ? criteria : [];
  if (!list.length) return null;
  const ids = criterionIds(list);
  const rows = rowsOf(critique);
  const base = { table_rows: rows.length, criteria_total: list.length };
  if (!rows.length) return { kind: 'no_table', criterion_ids: ids, ...base };
  const per = rowsPerCriterion(rows, list, ids);
  const missing = ids.filter((id, i) => !per[i].length);
  if (missing.length) return { kind: 'missing_rows', criterion_ids: missing, ...base };
  if (critique.criteria.length !== list.length) {
    return { kind: 'unbound_rows', criterion_ids: [], ...base, table_rows: critique.criteria.length };
  }
  const bare = ids.filter((id, i) => per[i].some(r => typeof r.evidence !== 'string' || !r.evidence.trim()));
  if (bare.length) return { kind: 'no_evidence', criterion_ids: bare, ...base };
  // 0.8.2: a row that says neither MET nor FAILED (UNCHECKED, "MET (partially)", SATISFIED) is not a verdict: a sign-off may not rest on it (the judge's reply is incomplete, never a failure of the plan).
  const unsaid = ids.filter((id, i) => per[i].some(r => typeof r.verdict !== 'string' || !isReadableVerdict(r.verdict)));
  return unsaid.length ? { kind: 'unreadable_verdict', criterion_ids: unsaid, ...base } : null;
}

/** One line for the log: what the table lacked. */
export const describeTableGap = gap => (gap.kind === 'no_table' ? 'no per-criterion table'
  : gap.kind === 'unbound_rows' ? 'extra or unrecognized rows' // A-DRAFT
    : gap.kind === 'missing_rows' ? `no row for ${gap.criterion_ids.join(', ')}`
    : gap.kind === 'unreadable_verdict' ? `a verdict that is neither MET nor FAILED for ${gap.criterion_ids.join(', ')}`
      : `no evidence for ${gap.criterion_ids.join(', ')}`);

/**
 * Rows a reply's table carries that name none of the criteria (ticket 16): recorded, never counted for or against anyone. [] when there are none.
 */
export function outsideCriteriaRows(critique, criteria) {
  const list = Array.isArray(criteria) ? criteria : [];
  if (!list.length) return [];
  const assigned = rowCriterionIndex(critique, list);
  return rowsOf(critique).filter(r => !assigned.has(r)).map(r => String(r.criterion ?? '(unnamed row)').slice(0, 300));
}
