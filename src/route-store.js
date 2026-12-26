// Private, versioned candidate records. Never interpret damage or an unknown
// version as an empty folder. This checksum detects damage, not authorship.
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, renameSync, writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { acquireRunLock, LOCK_FILE, ownsRunLock } from './run-lock.js';
import { candidateRun, CANDIDATE_RUN } from './run-revision.js';

export const ROUTE_DIR = '.thc-route';
const state = 'state.json';
export const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export function requireRoute(ok, reason) {
  if (!ok) throw Object.assign(new Error(reason), { controlFlow: true, reason });
}

// An omitted conditional node never carries an answer or a reservation.
export function omitted(record, id) {
  const marker = record.omissions?.find(r => r.id === id);
  if (!marker) return null;
  requireRoute(record.route.decisions.some(d => d.id === id && d.optional)
    && !record.steps.some(s => s.request.id === id), 'Invalid omission');
  return marker;
}

export function readRegular(path) {
  let fd;
  try {
    if (!lstatSync(path).isFile()) throw new Error('Expected regular file');
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    requireRoute(fstatSync(fd).isFile(), 'Unsafe route file');
    return readFileSync(fd, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function hasRoute(dir) {
  try {
    requireRoute(lstatSync(join(dir, ROUTE_DIR)).isDirectory(), 'Unsafe route directory');
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

export function readRoute(dir) {
  if (!hasRoute(dir)) return null;
  let row;
  try { row = JSON.parse(readRegular(join(dir, ROUTE_DIR, state))); } catch { /* fail closed below */ }
  const record = row?.record;
  requireRoute(record && row.checksum === digest(record), 'Incomplete route record');
  requireRoute(record.revision === CANDIDATE_RUN.version, 'Incompatible route record');
  requireRoute(record.route?.run === basename(resolve(dir)) && Array.isArray(record.steps), 'Wrong route record');
  return record;
}

function syncDirectory(dir) {
  const fd = openSync(dir, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

const updating = new Set();

// Synchronous so the CLI can lend its existing lease. Other callers must
// acquire the very same lock. No user or model callback runs during a write.
export function updateRoute(dir, context, change, { create = false } = {}) {
  requireRoute(candidateRun(context?.runRevision), 'Missing route capability');
  const release = context.lease ?? acquireRunLock(dir);
  const folder = join(resolve(dir), ROUTE_DIR);
  try {
    requireRoute(ownsRunLock(dir, release) && !updating.has(folder), 'Invalid route lock');
    updating.add(folder);
    try {
      const current = readRoute(dir);
      requireRoute(create ? !current : !!current, create ? 'Route already pinned' : 'Missing route record');
      // Only a new, empty root can acquire this interpretation. Never
      // reinterpret ordinary or ambiguous legacy evidence as an approval.
      if (create) requireRoute(readdirSync(dir).every(n => n === LOCK_FILE), 'Expected a fresh run folder');
      const record = current ?? { revision: context.runRevision.version, steps: [], refusals: [] };
      const before = digest(record);
      const result = change(record);
      requireRoute(!result?.then && record.route?.run === basename(resolve(dir)), 'Invalid route update');
      const checksum = digest(record);
      if (before === checksum) return result;
      if (create) {
        mkdirSync(folder, { mode: 0o700 });
        syncDirectory(dir);
      }
      const tmp = join(folder, randomUUID());
      const fd = openSync(tmp, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ record, checksum }));
        fsyncSync(fd);
      } finally { closeSync(fd); }
      requireRoute(ownsRunLock(dir, release), 'Lost route lock');
      renameSync(tmp, join(folder, state));
      syncDirectory(folder);
      return result;
    } finally { updating.delete(folder); }
  } finally { if (!context.lease) release(); }
}
