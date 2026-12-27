// Refusals of direct, unbilled handler answers only. Link the private
// submission first and retire that name last. A surviving link identifies
// one interrupted move. No archived file alone can supply an answer.
// A resume restores missing names under the lease and judges the original
// again, never taking a decision or a new answer from the archive.
import { linkSync, lstatSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { linkedCopy, publishOnce, syncDirectory } from './atomic-publication.js';
import { readLocalFile as read, submissionProblem } from './run-files.js';
import { ownsRunLock } from './run-lock.js';
import { committedCopy, decoded, externalUsage } from './submission-record.js';
import { nextSupersededN, SUPERSEDED_DIR } from './superseded-n.js';

const labelOf = /^(?:build-check|sort|retag-pick)-[1-9]\d*$/;
const keys = ['submission.json', 'usage.json', 'prompt.json', 'md'];

function check(ok) {
  // A-DRAFT
  if (!ok) throw new Error('The saved refusal conflicts with the original submission. Keep both sets of files. Check the original run and superseded folder against a verified backup.');
}

function parts(dir, label, n) {
  const archive = join(dir, SUPERSEDED_DIR);
  check(labelOf.test(label) && Number.isSafeInteger(n) && n > 0 && lstatSync(archive).isDirectory());
  return keys.map(ext => {
    const source = label + '.' + ext, dest = label + '.' + n + '.' + ext;
    return { source, dest, from: join(dir, source), to: join(archive, dest) };
  });
}

// Read only. For an interrupted unlink, each absent original must be
// covered by the same commitment, with a complete archive beside it.
export function pendingRefusals(dir) {
  const archive = join(dir, SUPERSEDED_DIR);
  let entries;
  try {
    const folder = lstatSync(archive);
    check(!folder.isSymbolicLink());
    if (!folder.isDirectory()) return [];
    entries = readdirSync(archive);
  } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  const slots = new Map();
  for (const file of entries) {
    const m = /^(.+)\.([1-9]\d*)\.(submission\.json|usage\.json|prompt\.json|md)$/.exec(file);
    if (!m || !labelOf.test(m[1])) continue;
    const [, label, number, ext] = m;
    if (!linkedCopy(join(dir, label + '.' + ext), join(archive, file))) continue;
    const n = Number(number);
    check(!slots.has(label) || slots.get(label) === n);
    slots.set(label, n);
  }
  const found = [];
  for (const [label, n] of slots) {
    const list = parts(dir, label, n);
    // A hand-written or earlier answer has no verifiable authority for
    // this operation. Preserve the partial move for manual inspection.
    check(linkedCopy(list[0].from, list[0].to));
    const saved = new Map(), missing = [];
    for (const row of list) {
      const current = read(dir, row.source), prior = read(archive, row.dest);
      check(!current.refusal && !prior.refusal && (!current.missing || !prior.missing));
      if (!current.missing && !prior.missing) check(linkedCopy(row.from, row.to));
      if (current.missing) missing.push(row);
      if (!prior.missing) saved.set(row.source, prior);
    }
    check(!missing.length || saved.size === keys.length);
    const reason = read(archive, label + '.' + n + '.refusal.json');
    if (!reason.missing) {
      const row = decoded(reason.text);
      check(!label.startsWith('retag-pick-') && saved.size === keys.length
        && row?.label === label && Number.isSafeInteger(row.pass)
        && row.n === Number(label.split('-').at(-1))
        && ['unreadable', 'no_reasons', 'ids_missing'].includes(row.why)
        && [row.missing, row.required].every(ids => Array.isArray(ids) && ids.every(id => typeof id === 'string')));
    } else check(!missing.length || label.startsWith('retag-pick-'));
    const view = (root, name) => saved.get(name) ?? read(root, name);
    const record = decoded(view(dir, label + '.submission.json').text);
    const usage = decoded(view(dir, label + '.usage.json').text);
    const prompt = decoded(view(dir, label + '.prompt.json').text);
    check(record?.stage === label && record.version === 2 && !record.repair
      && usage?.usd === 0 && same(usage, externalUsage(record))
      && view(dir, label + '.md').text === record.text && committedCopy(record, usage, dir, view));
    found.push({ label, n, record, prompt, missing });
  }
  return found;
}

function ensureLink(from, to) {
  if (!linkedCopy(from, to)) linkSync(from, to);
  check(linkedCopy(from, to));
}

export function restoreRefusal(dir, lease, pending) {
  check(ownsRunLock(dir, lease));
  for (const row of pending.missing) ensureLink(row.to, row.from);
  if (pending.missing.length) syncDirectory(dir);
  check(!submissionProblem(dir, pending.label));
}

export function archiveRefusal(dir, lease, label, data) {
  try {
    check(ownsRunLock(dir, lease) && labelOf.test(label) && !submissionProblem(dir, label));
    const archive = join(dir, SUPERSEDED_DIR);
    mkdirSync(archive, { recursive: true });
    syncDirectory(dir);
    const pending = pendingRefusals(dir).find(r => r.label === label);
    const n = pending?.n ?? nextSupersededN(dir, label);
    const files = parts(dir, label, n).filter(row => !read(dir, row.source).missing);
    const usage = read(dir, label + '.usage.json');
    check(usage.missing || decoded(usage.text)?.usd === 0);
    check(files.some(f => f.source === label + '.md'));
    for (const { from, to } of files) ensureLink(from, to);
    if (data) {
      const name = label + '.' + n + '.refusal.json';
      const prior = read(archive, name);
      if (prior.missing) publishOnce(archive, name, JSON.stringify(data));
      else check(pending && same(decoded(prior.text), data));
      check(same(decoded(read(archive, name).text), data));
    }
    syncDirectory(archive);
    check(ownsRunLock(dir, lease) && !submissionProblem(dir, label));
    for (const { from, to } of files.reverse()) {
      check(linkedCopy(from, to));
      unlinkSync(from);
      syncDirectory(dir);
    }
    return n;
  } catch (error) {
    // A-DRAFT
    throw Object.assign(new Error('Cannot file the refused answer for ' + label + ' (' + (error.code || error.message) +
      '). Keep the original and the superseded folder. Check both before resuming.'), { controlFlow: true });
  }
}
