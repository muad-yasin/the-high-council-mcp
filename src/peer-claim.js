// Peer-session dispatch (v3 plan §1, GLM-1 accepted, MISTRAL-1 cut - see PLAN.md's Scope
// ledger). Nine real runs were driven by handing an external stage to an already-running peer
// Claude Code session, not to a subagent - the harness had no record of this at all. A claim
// file, `runs/<id>/<stage>.claim.json`, is written by whoever intends to answer a stage, before
// it writes `<stage>.md`:
//
//   { "claimed_by": "cnc-harness-a7", "claimed_at": "2026-09-13T12:46:10.000Z" }
//
// `claimed_by` is a self-declared string, nothing more - this is BYOK, local-disk software with
// no identity infrastructure, and this module does not invent one. It buys staleness detection
// (a claim with no answer, older than a timeout) and contested-claim detection (two different
// claimants before an answer lands), never "who is right" - the harness cannot verify that, so
// it only makes the collision visible.
//
// File-based only, no subprocess spawning, no network call, no ledger: this module reads and
// writes exactly one JSON file per stage, inside the run folder it already belongs to.
import { existsSync, readFileSync, writeFileSync, renameSync, openSync, closeSync, unlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readRoute } from './route-store.js';
import { projectedFile } from './stage-view.js';

const DEFAULT_TIMEOUT_MS = 4 * 60 * 60 * 1000; // 4 hours - operator-tunable via the options arg,
// matching how MAX_USD_PER_RUN is a plain value the caller resolves before calling in, not a
// second config file this module reads for itself.

function claimPath(dir, stage) {
  return join(dir, `${stage}.claim.json`);
}

function answerPath(dir, stage) {
  return join(dir, `${stage}.md`);
}

function hasResponse(dir, stage) {
  const view = projectedFile(readRoute(dir), stage + '.md');
  return view ? !view.missing : existsSync(answerPath(dir, stage));
}

function readClaim(dir, stage) {
  const p = claimPath(dir, stage);
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

/**
 * Write a claim for a stage, the whole mechanism for declaring one (same posture as
 * AMENDMENTS.md, §2: writing it is the entire path). Called by whoever intends to answer the
 * stage, before it writes `<stage>.md`.
 *
 * If a claim already exists for this stage, its `claimed_by` differs from this one, and no
 * answer has landed yet, this is a contested claim: the harness cannot decide which claimant is
 * "correct", so the original claim's `claimed_by`/`claimed_at` are kept as the record of first
 * claim and the new claimant is appended to `contested_by`, rather than silently overwritten -
 * the same posture as `duplicate_answer` below for the answer file itself. Otherwise (no
 * existing claim, the same claimant re-claiming with nothing contested, or the stage already has
 * an answer - a fresh work cycle) this simply (re)writes the claim.
 *
 * Bug-audit fix, 2026-09-16: a real gap the original two-branch logic missed - the ORIGINAL
 * claimant re-claiming (e.g. a retry, a re-affirmation) while the claim is ALREADY contested and
 * still unanswered used to fall into the "else" branch (since `existing.claimed_by === claimedBy`
 * makes the first condition false), silently discarding the active `contested_by` record and
 * replacing it with a brand-new, contest-free claim - the exact information this module exists to
 * never lose. Now a third, explicit branch: same claimant, still contested, still unanswered ->
 * re-affirm the existing record byte-for-byte, `contested_by` included.
 */
export function writeClaim(dir, stage, claimedBy, { now = () => new Date() } = {}) {
  // Pre-release audit fix, 2026-09-23 (PreRelease_Audit_guards #2): this used to read, decide and
  // then writeFileSync with nothing between them, so two peers claiming the same fresh stage at
  // the same moment both read "no claim" and the last writer silently won, with no
  // `contested_by` - the collision this module exists to make visible. The whole
  // read-decide-write now runs under an exclusive lock file (O_EXCL via the 'wx' flag), so
  // claimants are serialised and every one of them lands on the record. The claim itself is
  // replaced atomically (temp file + rename), so a reader never sees half a file.
  const path = claimPath(dir, stage);
  const release = acquireClaimLock(`${path}.lock`);
  try {
    const existing = readClaim(dir, stage);
    const hasAnswer = hasResponse(dir, stage);
    let claim;
    if (existing && !hasAnswer && existing.claimed_by !== claimedBy) {
      if ((existing.contested_by || []).includes(claimedBy)) return existing;
      claim = { ...existing, contested_by: [...(existing.contested_by || []), claimedBy] };
    } else if (existing && !hasAnswer && existing.claimed_by === claimedBy && existing.contested_by?.length) {
      claim = { ...existing };
    } else {
      claim = { claimed_by: claimedBy, claimed_at: now().toISOString() };
    }
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(claim, null, 2));
    renameSync(tmp, path);
    return claim;
  } finally {
    release();
  }
}

// The lock is held only for the few milliseconds of one read-decide-write. A lock older than
// STALE_LOCK_MS can only be left by a process that died holding it, so it is broken rather than
// waited on forever. Waiting is bounded: past LOCK_WAIT_MS this throws instead of hanging a peer.
const STALE_LOCK_MS = 30 * 1000;
const LOCK_WAIT_MS = 10 * 1000;
function acquireClaimLock(lockPath) {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lockPath, 'wx'));
      return () => { try { unlinkSync(lockPath); } catch { /* already gone */ } };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    try {
      if (Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_MS) unlinkSync(lockPath);
    } catch { /* released or broken by someone else meanwhile - just retry */ }
    if (Date.now() > deadline) throw new Error(`peer-claim: could not lock ${lockPath} within ${LOCK_WAIT_MS / 1000} s`);
    sleepMs(5);
  }
}

// A short synchronous pause (writeClaim is synchronous by contract).
function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function readClaimFor(dir, stage) {
  return readClaim(dir, stage);
}

/**
 * Staleness and contest detection for one stage's claim.
 *
 * - No claim at all: no warning.
 * - The claim was contested (see `writeClaim`) and no `<stage>.md` exists yet: `contested_claim`.
 * - A claim exists, no `<stage>.md` yet, and `claimed_at` is older than `timeoutMs`:
 *   `stalled_claim` - safe for a third party to pick the stage up.
 * - A claim exists and `<stage>.md` already exists: no warning (the claim did its job).
 *
 * Returns `null` (no warning) or `{ type, stage, ... }`.
 */
export function checkClaimStaleness(dir, stage, { now = () => new Date(), timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const claim = readClaim(dir, stage);
  if (!claim) return null;
  const hasAnswer = hasResponse(dir, stage);

  if (claim.contested_by?.length && !hasAnswer) {
    return { type: 'contested_claim', stage, claimed_by: claim.claimed_by, contested_by: claim.contested_by };
  }

  if (hasAnswer) return null;

  const claimedAt = Date.parse(claim.claimed_at);
  if (Number.isNaN(claimedAt)) return null; // an unparsable claimed_at is not this check's job to flag
  const ageMs = now().getTime() - claimedAt;
  if (ageMs > timeoutMs) {
    return { type: 'stalled_claim', stage, claimed_by: claim.claimed_by, claimed_at: claim.claimed_at, ageMs };
  }
  return null;
}
