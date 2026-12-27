// An old stage can include the only record of a payment. Link all of its
// names before retiring any. Keep the first original (usage when present)
// until last. A resume restores an interrupted move to its starting point
// under the run lease and leaves the decision to the normal cache checks.
// A completed archive, even with a leftover receipt, cannot answer a stage.
import { linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { linkedCopy, publishOnce, syncDirectory } from './atomic-publication.js';
import { acquireRunLock, ownsRunLock } from './run-lock.js';
import { decoded, sha } from './submission-record.js';
import { nextSupersededN, SUPERSEDED_DIR } from './superseded-n.js';
import { codeSha256, harnessVersion } from './version.js';

const marker = '.thc-publish-archive.json';
const positive = n => Number.isSafeInteger(n) && n > 0;
const where = dir => join(dir, SUPERSEDED_DIR);
const pathOf = dir => join(where(dir), marker);

function check(ok) {
  // A-DRAFT
  if (!ok) throw new Error('The saved stage and its archive disagree. Keep the run, including superseded and originals. Compare the records with a verified backup before continuing.');
}

function stat(path) {
  try { return lstatSync(path, { bigint: true }); }
  catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

function identity(path) {
  const part = stat(path);
  if (!part) return null;
  check(part.isFile() && part.ino !== 0n);
  return [String(part.dev), String(part.ino), sha(readFileSync(path))];
}

function plan(dir, label, n, repair) {
  check(typeof label === 'string' && /^[a-z0-9_][a-z0-9_.-]*$/i.test(label) && !label.includes('..')
    && positive(n) && (repair === null || positive(repair)));
  const paths = (from, to) => ({ from: join(dir, from), to: join(where(dir), to) });
  const base = label + '.' + n;
  const names = repair ? ['usage.json', 'prompt.json'] : ['usage.json', 'submission.json', 'prompt.json', 'md'];
  const pairs = names.map(k => paths(label + '.' + k, base + '.' + k));
  if (repair) {
    const originals = join(dir, 'originals');
    check(stat(originals)?.isDirectory());
    const stem = join(originals, label + '.' + repair);
    pairs.push({ from: stem + '.md', to: join(where(dir), base + '.md') },
      { from: join(dir, label + '.repair.json'), to: stem + '.released.json' });
  }
  return pairs;
}

function readMove(dir) {
  const folder = stat(where(dir));
  if (!folder || folder.isFile()) return null;
  check(folder.isDirectory());
  const file = pathOf(dir);
  const proof = identity(file);
  if (!proof) return null;
  const move = decoded(readFileSync(file, 'utf8'));
  check(move?.version === 1 && Array.isArray(move.sources) && same(identity(file), proof));
  return { move, proof };
}

export function pendingStageMove(dir) {
  return !!readMove(dir);
}

// An interrupted link has two names, one payment. Count the original until
// it is retired. Equal bytes, amounts or reservation ids never suffice.
export function movingUsage(dir, name) {
  if (!/\.[1-9]\d*\.usage\.json$/.test(name)) return false;
  try {
    const active = name.replace(/\.[1-9]\d*\.usage\.json$/, '.usage.json');
    const from = join(dir, active);
    if (!linkedCopy(from, join(where(dir), name))) return false;
    const pending = readMove(dir)?.move;
    return !!pending && name === pending.label + '.' + pending.n + '.usage.json'
      && same(pending.sources[0], identity(from));
  } catch { return false; }
}

function origin(dir, fingerprint) {
  return { run: identity(join(dir, 'run.json')), directory: sha(realpathSync(dir)),
    code: codeSha256(), producer: harnessVersion(), fingerprint: fingerprint ?? null };
}

function syncParents(rows, field) {
  for (const dir of new Set(rows.map(r => dirname(r[field])))) syncDirectory(dir);
}

function finish(dir, proof) {
  check(same(identity(pathOf(dir)), proof));
  unlinkSync(pathOf(dir));
  syncDirectory(where(dir));
}

function retire(from, to, proof) {
  check(linkedCopy(from, to) && same(identity(from), proof));
  unlinkSync(from);
  syncDirectory(dirname(from));
}

export function fileOldStage(dir, label, { lease, fingerprint, repair = null } = {}) {
  let local;
  try {
    if (!lease) lease = local = acquireRunLock(dir);
    const active = () => check(ownsRunLock(dir, lease));
    active();
    const n = nextSupersededN(dir, label);
    const rows = plan(dir, label, n, repair);
    const sources = rows.map(r => identity(r.from));
    if (!sources.some(Boolean)) return null;
    mkdirSync(where(dir), { recursive: true });
    syncDirectory(dir);
    check(stat(where(dir)).isDirectory() && !pendingStageMove(dir));
    const data = { version: 1, label, n, repair, sources, origin: origin(dir, fingerprint) };
    publishOnce(where(dir), marker, JSON.stringify(data), { ownerOnly: true });
    const { move, proof } = readMove(dir);
    check(same(move, data));
    const present = rows.map((r, i) => ({ ...r, proof: sources[i] })).filter(r => r.proof);
    for (const r of present) {
      active();
      check(same(identity(r.from), r.proof));
      linkSync(r.from, r.to);
    }
    syncParents(present, 'to');
    check(same(rows.map(r => identity(r.from)), sources) && same(rows.map(r => identity(r.to)), sources));
    for (const r of present.reverse()) {
      active();
      retire(r.from, r.to, r.proof);
    }
    active();
    finish(dir, proof);
    return n;
  } catch (error) {
    // A-DRAFT
    throw Object.assign(new Error('Cannot set aside stage ' + label + ' (' + (error.code || error.message) +
      '). Keep the entire run. Check the stage, payment and archive before resuming the unchanged run.'), { controlFlow: true });
  } finally { local?.(); }
}

export function recoverStageMove(dir, lease, fingerprint) {
  const pending = readMove(dir);
  if (!pending) return;
  const { move, proof } = pending;
  const active = () => check(ownsRunLock(dir, lease));
  active();
  const { label, n, repair, sources } = move;
  check(same(move.origin, origin(dir, fingerprint)));
  const rows = plan(dir, label, n, repair);
  check(rows.length === sources.length && sources.some(Boolean));
  const present = [];
  for (const [i, row] of rows.entries()) {
    const a = identity(row.from), b = identity(row.to), expected = sources[i];
    check(same(a || b, expected) && (!a || !b || linkedCopy(row.from, row.to)));
    if (expected) present.push({ ...row, proof: expected, a, b });
  }
  if (present.some(r => r.a)) {
    check(present[0].a && (present.every(r => r.a) || present.every(r => r.b)));
    for (const r of present) {
      if (r.a) continue;
      active();
      check(same(identity(r.to), r.proof));
      linkSync(r.to, r.from);
    }
    syncParents(present, 'from');
    check(same(rows.map(r => identity(r.from)), sources));
    for (const r of present.reverse()) {
      if (!r.b) continue;
      active();
      retire(r.to, r.from, r.proof);
    }
  }
  active();
  finish(dir, proof);
}
