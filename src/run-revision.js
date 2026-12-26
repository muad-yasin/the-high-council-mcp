// A revision identifies data. It cannot grant access, even to someone who
// imports this exact instance. No option, environment variable or run file
// supplies the independent gate. Ordinary runs never load it.
import { createRequire } from 'node:module';
const local = createRequire(import.meta.url);
export const CANDIDATE_RUN = Object.freeze({ version: '0.8.5-dev.3' });
export function candidateEnabled() {
  return local('./inactive-boundary.js').enrolled === true;
}

export function candidateAccess(dir) {
  candidateRun(CANDIDATE_RUN);
  return local('./inactive-boundary.js').access(dir);
}

export function candidateRun(revision) {
  if (revision == null) return false;
  if (revision !== CANDIDATE_RUN || !candidateEnabled()) throw new Error('Unsupported run revision');
  return true;
}
