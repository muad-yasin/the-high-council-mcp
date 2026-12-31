// The private build has no officer. Fixtures substitute an independent
// office before loading the controller. No input from a chain, run, reader
// or provider can enroll that office or supply an approval.
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { candidateAccess, CANDIDATE_RUN } from './run-revision.js';
import { withOwnerReader } from './owner-access.js';
import { digest, requireRoute as need } from './route-store.js';

export function folderIdentity(dir) {
  const full = resolve(dir);
  const here = lstatSync(full, { bigint: true });
  const parent = lstatSync(dirname(full), { bigint: true });
  need(here.isDirectory() && parent.isDirectory(), 'Unsafe run folder');
  return digest([realpathSync(full), [parent, here].map(s => [String(s.dev), String(s.ino)])]);
}

// Every operation checks the current holder. The process may outlive a
// grant or the folder itself. The saved program is evidence only.
export function candidateSession(dir, role) {
  const full = resolve(dir);
  function fresh() {
    const access = candidateAccess(full);
    need(access && access[role] === true && ['owner', 'execute', 'stage', 'inspect'].includes(role), 'Unavailable session');
    need(access.folder === folderIdentity(full) && access.authority?.run === basename(full),
      'Different run folder');
    return access;
  }
  const session = fresh();
  const pin = session.authority.approvedRoute;
  const current = () => {
    const a = fresh();
    need(a.authority.approvedRoute === pin, 'Changed session');
    return a;
  };
  const authorized = (name, id) => {
    const list = current()[name];
    return typeof id === 'string' && Array.isArray(list) && list.includes(id);
  };
  const context = {
    runRevision: CANDIDATE_RUN, supported: session.program.method,
    authority: session.authority, refresh: () => current().authority,
    now: () => current().now?.() ?? Date.now(),
    currentProgram: () => current().program, currentScope: () => current().scope,
    startAllowed: hash => current().start === hash && hash === pin,
    faithful: id => authorized('faithful', id),
    interaction: () => current().interaction, permitWindow: id => authorized('windows', id),
    approvedCore: id => authorized('criteria', id),
    reviewed: id => current().review === id, activeSelection: () => current().active,
    confirmed: d => authorized('decisions', digest(d)), permitted: d => authorized('permits', digest(d)),
    released: id => authorized('releases', id),
    reader: (key, hash) => current().owner === true && key === basename(full) && hash === pin,
    mayRegenerate: ref => ref.selection && current().regenerate === ref.selection,
    get layout() { return current().layout; },
  };
  return { context, current };
}

export function withCandidateOwner(dir, job) {
  const { context } = candidateSession(dir, 'owner');
  return withOwnerReader(dir, context, job);
}
