// An answer's name is its publication point. Direct 'wx' at that name
// would let another reader mistake half a reply for a completed stage.
// The contract writer can rely on a separate ledger. Stage readers cannot.
import { closeSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function publicRunFile(name) {
  return typeof name === 'string' && !/^\.thc-publish-/i.test(name)
    && !/\.submission\.json(?:\.|$)|\.tmp-[a-z0-9-]+$/i.test(name);
}

export function syncDirectory(dir) {
  // Node does not expose a directory flush on Windows. The data file
  // itself is flushed on every platform before its name becomes visible.
  if (process.platform === 'win32') return;
  const fd = openSync(dir, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// A successful write can return fewer bytes than requested. Keep the
// single-write rule for ledgers and refuse to publish a partial view.
export function writeAndSync(fd, text) {
  if (writeSync(fd, text) !== Buffer.byteLength(text)) {
    throw Object.assign(new Error('Incomplete record write'), { code: 'EIO' });
  }
  fsyncSync(fd);
}

// The descriptor is a newly created, empty regular file. Account for
// short writes even on the contract writer's exclusive-create fallback.
export function writeComplete(fd, data) {
  writeFileSync(fd, data);
  if (fstatSync(fd).size !== Buffer.byteLength(data)) throw new Error('Incomplete file write');
  fsyncSync(fd);
}

function sameFile(file, mine) {
  const part = lstatSync(file, { bigint: true });
  return part.isFile() && part.dev === mine.dev && part.ino === mine.ino;
}

// The only resumable two-name state is a link to this very file.
// Equal contents at an independently created destination do not suffice.
export function linkedCopy(from, dest) {
  try {
    const source = lstatSync(from, { bigint: true });
    return source.isFile() && sameFile(dest, source);
  } catch { return false; }
}

// The caller owns the run lock and has validated the exact repair.
// Flush the archive entry before removing its source name. A crash
// between those actions leaves the same inode at both names.
export function archiveOnce(from, dest) {
  const dir = dirname(dest);
  if (!lstatSync(dir).isDirectory()) throw new Error('Invalid repair archive');
  const source = lstatSync(from, { bigint: true });
  if (!source.isFile()) throw new Error('The saved repair is not a regular file');
  try { linkSync(from, dest); }
  catch (err) {
    if (err.code !== 'EEXIST' || !sameFile(dest, source)) {
      throw new Error('Cannot archive the repair exclusively (' + (err.code || 'write failed') +
        '). Keep both files and check the originals folder before resuming.');
    }
  }
  syncDirectory(dir);
  if (!sameFile(dest, source) || !sameFile(from, source)) throw new Error('The repair changed while archiving');
  unlinkSync(from);
  syncDirectory(dirname(from));
}

function discard(file, mine) {
  try { if (mine && sameFile(file, mine)) unlinkSync(file); } catch { /* Leave a hidden remnant, never another writer's file. */ }
}

export function publishOnce(dir, name, data, { ownerOnly = false, from = dir, probe = false } = {}) {
  const tmp = join(from, '.thc-publish-' + randomUUID());
  const dest = join(dir, name);
  const fd = openSync(tmp, 'wx', ownerOnly ? 0o600 : 0o666);
  let mine, linked = false;
  try {
    try {
      mine = fstatSync(fd, { bigint: true });
      writeComplete(fd, data);
    } finally { closeSync(fd); }
    if (!sameFile(tmp, mine)) throw new Error('Temporary file changed');
    linkSync(tmp, dest);
    linked = true;
    if (!sameFile(dest, mine)) throw new Error('Publication changed');
    syncDirectory(dir);
  } catch (error) {
    // A visible payment whose directory flush failed is still counted.
    // Report the failure without reserving the same call a second time.
    if (linkedCopy(tmp, dest) && mine && sameFile(tmp, mine)) error.published = true;
    throw error;
  } finally {
    if (probe && linked) discard(dest, mine);
    discard(tmp, mine);
  }
}

// Probe the exact pair of directories under the caller's lock, using
// fresh names and no run content. Never try a weaker write on failure.
export function checkPublication(dir, from = dir) {
  try {
    publishOnce(dir, '.thc-publish-' + randomUUID(), '1', { ownerOnly: true, from, probe: true });
    return null;
  } catch (e) {
    const hint = ['ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS'].includes(e.code)
      ? 'Use a filesystem supporting hard links within this run.'
      : ['ENOSPC', 'EDQUOT'].includes(e.code) ? 'Check space and quota.'
        : ['EPERM', 'EACCES', 'EROFS'].includes(e.code) ? 'Check permissions and hard-link support.'
          : 'Check the run folder and hard-link support.';
    return `Cannot publish a complete file exclusively (${e.code || e.message}). ${hint} Keep the original run intact.`;
  }
}
