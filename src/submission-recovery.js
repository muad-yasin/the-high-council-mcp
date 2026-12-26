// Installing an interrupted reply and continuing a run are different
// operations. This module cannot start work, increase a limit or send a
// request. Only an explicit resume or an exact retry can enter it.
import { basename, dirname, join } from 'node:path';
import { realpathSync, readdirSync } from 'node:fs';
import { isDeepStrictEqual as same } from 'node:util';
import { codeSha256, harnessVersion } from './version.js';
import { ownsRunLock } from './run-lock.js';
import { firstSubmissionProblem, ordinaryHistory, readLocalFile as read, submissionProblem,
  trustedRunDir, writeRunFileAtomic } from './run-files.js';
import { checkPublication, linkedCopy } from './atomic-publication.js';
import { acceptRepair, acceptanceFor, bindRepairDecision, repairMarkerOf } from './near-json.js';
import { commitment, decoded, externalUsage, originalName, recordedRequest, sha } from './submission-record.js';
import { verifyIntegrityFooter } from './integrity.js';
import { secretShapesIn } from './outbound-scan.js';

function requireMatch(ok) {
  if (!ok) throw new Error('The saved submission does not match the pending request. Keep all files and use the original run, version and answer, or restore a verified backup.');
}

function assertLease(dir, lease) {
  requireMatch(ownsRunLock(dir, lease) && ordinaryHistory(dir));
}

function component(dir, name) {
  const part = read(dir, name);
  if (part.missing) return null;
  const value = decoded(part.text);
  requireMatch(value);
  return value;
}

function requestVersion(meta, request) {
  const writer = request.writtenBy;
  const sitting = meta.sittings[writer?.sitting - 1];
  requireMatch(Number.isSafeInteger(writer?.sitting) && typeof sitting?.version === 'string'
    && writer.version === sitting.version && writer.code_sha256 === sitting.code_sha256
    && /^[a-f0-9]{16}$/.test(request.promptHash) && /^[a-f0-9]{12}$/.test(request.inputsFingerprint));
}

function repairOrigin(dir, stage, bill, text, declined) {
  const marker = component(dir, stage + '.repair.json');
  const base = originalName(stage, marker);
  requireMatch(base && read(dir, stage + '.prompt.json').missing && typeof declined === 'boolean');
  const originalDir = join(dir, 'originals');
  const original = read(originalDir, base + '.md').text;
  const { submissionSha256, accepted, declined: saved, ...pending } = marker;
  requireMatch(typeof original === 'string' && bill.promptHash === marker.promptHash
    && bill.inputsFingerprint === marker.inputsFingerprint && bill.provider !== 'external'
    && bill.writtenBy.text === sha(original).slice(0, 12) && !Object.hasOwn(bill, 'submissionVersion')
    && (accepted === undefined || (accepted === true && !!saved === declined))
    && (saved === undefined || (accepted === true && saved === true))
    && (!declined || original === text) && acceptanceFor(marker, original, text).ok);
  // A cut between linking the approved record and dropping its original
  // name leaves two names. A competing archive entry still blocks.
  const archived = read(originalDir, base + '.repair.json');
  const old = read(originalDir, base + '.needs.md');
  const live = 'NEEDS-' + stage + '.md';
  if (!archived.missing) {
    requireMatch(accepted && read(dir, live).missing &&
      linkedCopy(join(dir, stage + '.repair.json'), join(originalDir, base + '.repair.json')));
  }
  if (accepted && read(dir, live).missing) requireMatch(typeof old.text === 'string');
  else if (!old.missing) requireMatch(accepted && linkedCopy(join(dir, live), join(originalDir, base + '.needs.md')));
  return { repairOf: marker.repairOf, original: sha(original), marker: commitment(pending),
    quoted: original, request: old.text, accepted };
}

function originFor(dir, record, claim) {
  const { stage, text, usage, repair, declined } = record;
  requireMatch(/^[a-z0-9_][a-z0-9._-]{0,199}$/i.test(stage) && !stage.includes('..')
    && ordinaryHistory(dir) && !trustedRunDir(dirname(dir), basename(dir)).refusal
    && read(dir, 'report.json').missing && typeof text === 'string' && text.isWellFormed());
  const run = read(dir, 'run.json').text;
  const meta = decoded(run);
  requireMatch(Array.isArray(meta?.sittings) && meta.sittings.length > 0 && typeof meta.startedAt === 'string'
    && typeof meta.chain === 'string' && typeof meta.taskHash === 'string');
  const proof = { run: basename(dir), directory: sha(realpathSync(dir)), metadata: sha(run),
    producer: harnessVersion(), code: codeSha256() };
  const needs = read(dir, 'NEEDS-' + stage + '.md');
  let question = needs.text;
  if (repair) {
    requestVersion(meta, usage);
    const { quoted, request, accepted, ...evidence } = repairOrigin(dir, stage, usage, text, declined);
    if (accepted) requireMatch(read(dir, stage + '.md').text === text);
    if (needs.missing) question = request;
    requireMatch(question?.includes('## The original reply\n\n' + quoted + '\n'));
    Object.assign(proof, evidence);
  } else {
    const prompt = component(dir, stage + '.prompt.json');
    requireMatch(prompt?.provider === 'external' && !Object.hasOwn(prompt.writtenBy ?? {}, 'text')
      && read(dir, stage + '.repair.json').missing && usage?.provider === 'external'
      && usage.model === 'session' && usage.usage?.input === 0 && usage.usd === 0 && usage.ms === 0
      && usage.usage.output === (text.match(/\S+/g) || []).length && usage.submissionVersion === 2
      && !secretShapesIn(text, { exemptReservedHosts: true }).length);
    requestVersion(meta, prompt);
    const claimant = component(dir, stage + '.claim.json');
    if (claim) requireMatch(claimant?.claimed_by === claim || claimant?.contested_by?.includes(claim));
    Object.assign(proof, { request: recordedRequest(prompt), claim, claims: commitment(claimant) });
  }
  requireMatch(typeof question === 'string' && verifyIntegrityFooter(question).ok);
  const header = question.split('\n', 1)[0];
  const prefix = repair ? '# Repair needed: ' : '# External stage: ';
  requireMatch(header === prefix + stage || (repair && header.startsWith(prefix + stage + ' (')));
  return { ...proof, needs: sha(question) };
}

function exclusive(dir, name, data, ownerOnly = false) {
  const result = writeRunFileAtomic(dir, name, data, { ownerOnly, createOnly: true });
  if (result.refusal) throw new Error(result.refusal);
}

// A first write may be only the external usage or the existing repair
// marker with the decision hash. Neither contains the missing answer.
// Only the identical explicit submission can supply that missing text.
export function retryKind(dir, stage) {
  const usage = decoded(read(dir, stage + '.usage.json').text);
  if (usage?.submissionVersion === 2) return 'submit_stage';
  const marker = decoded(read(dir, stage + '.repair.json').text);
  return marker?.submissionSha256 ? 'repair_reply' : null;
}

function verifyCommitment(dir, record) {
  const { stage, repair, origin, usage } = record;
  requireMatch(record.version === 2 && same(origin, originFor(dir, record, origin?.claim)));
  const paid = component(dir, stage + '.usage.json');
  if (repair) {
    const marker = component(dir, stage + '.repair.json');
    requireMatch(same(paid, usage) && marker?.submissionSha256 === commitment(record));
  } else requireMatch(same(paid, externalUsage(record)));
  const body = read(dir, stage + '.md');
  requireMatch(body.missing || (repair && body.text === record.text));
}

function interrupted(dir, stage) {
  const record = component(dir, stage + '.submission.json');
  requireMatch(record?.stage === stage);
  verifyCommitment(dir, record);
  return record;
}

function finish(dir, lease, record) {
  const { stage, text, repair, declined } = record;
  requireMatch(same(record, interrupted(dir, stage)));
  assertLease(dir, lease);
  if (read(dir, stage + '.md').missing) exclusive(dir, stage + '.md', text);
  if (repair) {
    requireMatch(same(record, interrupted(dir, stage)));
    const marker = repairMarkerOf(dir, stage);
    assertLease(dir, lease);
    requireMatch(marker && acceptRepair(dir, stage, marker, { declined }));
  }
  const problem = submissionProblem(dir, stage);
  if (problem) throw new Error(problem);
}

// Preflight is read-only. Suppress only the one requested exact retry,
// or a complete transaction an explicit resume can finish under lock.
export function publicationIssue(dir, retry, stage, ready = []) {
  return firstSubmissionProblem(dir, label => {
    try {
      if (retry) return label === stage && retryKind(dir, label) === retry;
      ready.push(interrupted(dir, label));
      return true;
    } catch { return false; }
  });
}

// Check changed tasks and seats even when the stop came immediately
// after publication, before acknowledgement. Keep ordinary past runs
// and previously consumed stages on their existing cache policy.
function currentStages(dir, current) {
  const stages = new Set();
  if (!current) return stages;
  const meta = read(dir, 'run.json').text;
  const inputs = decoded(meta);
  const identity = typeof meta === 'string' && sha(meta);
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.submission.json')) continue;
    const record = component(dir, name);
    if (record?.version !== 2 || record.origin?.metadata !== identity) continue;
    const request = record.repair ? record.usage : component(dir, record.stage + '.prompt.json');
    requireMatch(current.taskHash === inputs.taskHash && (current.contextHash ?? null) === (inputs.contextHash ?? null)
      && request.inputsFingerprint === current.fingerprint);
    stages.add(record.stage);
  }
  return stages;
}

export function recoverSubmissions(dir, lease, current) {
  assertLease(dir, lease);
  const ready = [];
  const issue = publicationIssue(dir, null, null, ready);
  if (issue) throw new Error(issue);
  const stages = currentStages(dir, current);
  for (const record of ready) finish(dir, lease, record);
  const remaining = firstSubmissionProblem(dir);
  if (remaining) throw new Error(remaining);
  return stages;
}

// Old hand-created fixtures and requests without a recorded sitting
// retain their original semantics. Never upgrade an existing receipt.
export function publishAnswer(dir, lease, stage, text, usage, { claim = null, repair = false, declined = false } = {}) {
  assertLease(dir, lease);
  const problem = checkPublication(dir) || publicationIssue(dir, repair ? 'repair_reply' : 'submit_stage', stage);
  if (problem) throw new Error(problem);
  const meta = component(dir, 'run.json');
  const copy = stage + '.submission.json';
  const bill = stage + '.usage.json';
  if (!meta?.sittings?.length) {
    requireMatch(!retryKind(dir, stage) && read(dir, copy).missing);
    if (!repair) {
      usage = { ...usage, submissionVersion: 1 };
      exclusive(dir, bill, JSON.stringify(usage));
    }
    const legacy = { version: 1, stage, text, usage, ...(repair ? { repair: true } : {}) };
    exclusive(dir, copy, JSON.stringify(legacy), true);
    exclusive(dir, stage + '.md', text);
    return false;
  }
  const record = { version: 2, stage, text,
    usage: repair ? usage : { ...usage, submissionVersion: 2 },
    ...(repair ? { repair: true, declined } : {}) };
  record.origin = originFor(dir, record, claim);
  const earlier = component(dir, copy);
  if (earlier) requireMatch(same(earlier, record));
  if (!retryKind(dir, stage)) {
    requireMatch(!earlier && read(dir, stage + '.md').missing);
    assertLease(dir, lease);
    if (repair) {
      requireMatch(same(component(dir, bill), usage));
      bindRepairDecision(dir, stage, repairMarkerOf(dir, stage), commitment(record));
    } else exclusive(dir, bill, JSON.stringify(externalUsage(record)));
  }
  verifyCommitment(dir, record);
  assertLease(dir, lease);
  if (!earlier) exclusive(dir, copy, JSON.stringify(record), true);
  finish(dir, lease, record);
  return true;
}

// The first publication may have succeeded but its acknowledgement
// may have been lost. Returning it twice must not start another sitting.
export function priorAnswer(dir, stage, text, usage, claim = null) {
  const prior = component(dir, stage + '.submission.json');
  if (prior?.version !== 2 || prior.repair) return false;
  const issue = submissionProblem(dir, stage);
  if (issue) throw new Error(issue);
  return prior.text === text && prior.origin.claim === claim
    && same(prior.usage, { ...usage, submissionVersion: 2 });
}
