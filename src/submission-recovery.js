// Installing an interrupted reply and continuing a run are different
// operations. This module cannot start work, increase a limit or send a
// request. Only an explicit resume or an exact retry can enter it.
import { basename, dirname, join } from 'node:path';
import { realpathSync, readdirSync, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { codeSha256, harnessVersion } from './version.js';
import { ownsRunLock } from './run-lock.js';
import { writeClaim } from './peer-claim.js';
import { firstSubmissionProblem, ordinaryHistory, readLocalFile as read, submissionProblem,
  trustedRunDir, writeRunFileAtomic } from './run-files.js';
import { checkPublication, linkedCopy } from './atomic-publication.js';
import { pendingRefusals, restoreRefusal } from './refusal-archive.js';
import { pendingStageMove, recoverStageMove } from './stage-archive.js';
import { acceptRepair, acceptanceFor, bindRepairDecision, repairMarkerOf } from './near-json.js';
import { commitment, decoded, externalUsage, intactSubmission, originalName, privateSubmission, recordedRequest, sha } from './submission-record.js';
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

// A standalone executable contains only the packager's snapshot. Never
// label it with the source-tree stamp. Bind the private submission to
// this executable separately, or stop before accepting a new submission.
let image;
function executableIdentity() {
  if (image) return image;
  let fd;
  try {
    // Read the running image on Linux even if the install was replaced.
    const path = process.platform === 'linux' ? '/proc/self/exe' : process.execPath;
    fd = openSync(path, 'r');
    const before = fstatSync(fd, { bigint: true });
    requireMatch(before.isFile() && before.size > 0n && before.size <= BigInt(Number.MAX_SAFE_INTEGER));
    const hash = createHash('sha256');
    const buf = Buffer.alloc(256 * 1024);
    let bytes = 0;
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      bytes += n;
      if (bytes > Number(before.size)) return null;
      hash.update(buf.subarray(0, n));
    }
    const after = fstatSync(fd, { bigint: true });
    if (BigInt(bytes) !== before.size || !['size','mtimeNs','ctimeNs'].every(k => before[k] === after[k])) return null;
    image = hash.digest('hex');
    return image;
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function producerIdentity() {
  const producer = harnessVersion();
  const code = codeSha256();
  requireMatch(typeof producer === 'string' && producer && producer !== 'unknown');
  if (process.pkg !== undefined) {
    const executableSha256 = executableIdentity();
    requireMatch(code === null && /^[a-f0-9]{64}$/.test(executableSha256));
    return { producer, code, executableSha256 };
  }
  requireMatch(/^[a-f0-9]{64}$/.test(code));
  return { producer, code };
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
    ...producerIdentity() };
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

// A historical usage or decision hash can be completed only by the
// identical explicit retry. A new complete record also identifies the
// matching retry while the derived files are still absent.
export function retryKind(dir, stage) {
  const usage = decoded(read(dir, stage + '.usage.json').text);
  if (usage?.submissionVersion === 2) return 'submit_stage';
  const saved = decoded(read(dir, stage + '.submission.json').text);
  if (saved?.stage === stage && intactSubmission(saved)) return saved.repair ? 'repair_reply' : 'submit_stage';
  const marker = decoded(read(dir, stage + '.repair.json').text);
  return marker?.submissionSha256 ? 'repair_reply' : null;
}

// A missing derived file is recoverable only for a complete new
// submission, before publication. A receipt from an older writer
// still requires its independent commitment or an exact explicit retry.
function verifyCommitment(dir, record) {
  const { stage, repair, origin, usage } = record;
  const sealed = intactSubmission(record);
  requireMatch(record.version === 2 && (!Object.hasOwn(record, 'savedSha256') || sealed)
    && same(origin, originFor(dir, record, origin?.claim)));
  const paid = component(dir, stage + '.usage.json');
  const body = read(dir, stage + '.md');
  requireMatch(body.missing || (repair && body.text === record.text));
  if (repair) {
    const marker = component(dir, stage + '.repair.json');
    requireMatch(same(paid, usage) && marker);
    if (sealed && body.missing && !marker.accepted && !Object.hasOwn(marker, 'submissionSha256')) return true;
    requireMatch(marker.submissionSha256 === commitment(record));
  } else {
    if (sealed && body.missing && paid === null) return true;
    requireMatch(same(paid, externalUsage(record)));
  }
  return false;
}

function interrupted(dir, stage) {
  const record = component(dir, stage + '.submission.json');
  requireMatch(record?.stage === stage && pinnedProducer(record));
  verifyCommitment(dir, record);
  return record;
}

function finish(dir, lease, record, authorized) {
  const { stage, text, repair, declined } = record;
  requireMatch(same(record, component(dir, stage + '.submission.json')));
  const pending = verifyCommitment(dir, record);
  assertLease(dir, lease);
  if (pending) {
    requireMatch(authorized && intactSubmission(record));
    if (repair) bindRepairDecision(dir, stage, repairMarkerOf(dir, stage), commitment(record));
    else exclusive(dir, stage + '.usage.json', JSON.stringify(externalUsage(record)));
    requireMatch(same(record, component(dir, stage + '.submission.json')) && !verifyCommitment(dir, record));
    assertLease(dir, lease);
  }
  if (!repair || read(dir, stage + '.md').missing) exclusive(dir, stage + '.md', text);
  if (repair) {
    requireMatch(same(record, component(dir, stage + '.submission.json')) && !verifyCommitment(dir, record));
    const marker = repairMarkerOf(dir, stage);
    assertLease(dir, lease);
    requireMatch(marker && acceptRepair(dir, stage, marker, { declined }));
  }
  const problem = submissionProblem(dir, stage);
  if (problem) throw new Error(problem);
}

// Preflight is read-only. Suppress only the one requested exact retry,
// or a complete transaction an explicit resume can finish under lock.
export function publicationIssue(dir, retry, stage, ready = [], filing = new Map()) {
  try {
    // A group in transit can have missing active names. Only the leased
    // resume may finish recovery and run the complete inspection again.
    if (pendingStageMove(dir)) return retry
      ? 'An earlier stage is being filed. Use resume_run or --resume on the unchanged run before answering again.'
      : null;
    for (const move of pendingRefusals(dir)) {
      if (retry) return 'A refused answer is being filed. Use resume_run or --resume on the unchanged run before answering again.';
      filing.set(move.label, move);
    }
  } catch (error) { return error.message; }
  return firstSubmissionProblem(dir, label => {
    if (filing.has(label)) return true;
    try {
      if (retry) return label === stage && retryKind(dir, label) === retry;
      ready.push(interrupted(dir, label));
      return true;
    } catch { return false; }
  });
}

// A paid repair keeps the exact paid usage, including its original
// writer stamp. It cannot use the external answer's first-use stamp.
// Record consumption separately under the original numbered request.
function repairUse(dir, record, publishing = false) {
  const base = originalName(record.stage, record.origin);
  requireMatch(base && !trustedRunDir(dirname(dir), basename(dir)).refusal);
  const archive = join(dir, 'originals');
  const name = base + '.used.submission.json';
  const file = read(archive, name);
  if (file.missing && !publishing) return { used: false };
  const prior = file.missing ? null : decoded(file.text);
  const history = component(dir, 'run.json')?.sittings;
  requireMatch(Array.isArray(history) && (file.missing || prior));
  const consumed = file.missing ? history.length : prior.consumed;
  const entry = history[consumed - 1];
  requireMatch(Number.isSafeInteger(consumed) && entry && consumed > record.usage.writtenBy.sitting);
  const receipt = { version: 1, submissionSha256: commitment(record), consumed, sittingSha256: commitment(entry) };
  requireMatch(file.missing ? entry.pid === process.pid : same(prior, receipt));
  return { archive, name, receipt, used: !file.missing };
}

export function recordRepairUse(dir, lease, row) {
  try {
    assertLease(dir, lease);
    const record = component(dir, row.label + '.submission.json');
    requireMatch(record?.version === 2 && record.repair === true && record.stage === row.label
      && record.text === row.text && record.usage.promptHash === row.promptHash
      && !submissionProblem(dir, row.label));
    const { archive, name, receipt, used } = repairUse(dir, record, true);
    if (!used) exclusive(archive, name, JSON.stringify(receipt), true);
  } catch (error) {
    throw Object.assign(error, { controlFlow: true });
  }
}

// A crash can happen after run.json changes but before the saved answer
// is used. A new sitting or PID does not acknowledge the old request.
function pinnedProducer(record) {
  const o = record?.origin;
  if (!o) return false;
  const observed = { producer: o.producer, code: o.code,
    ...(Object.hasOwn(o, 'executableSha256') && { executableSha256: o.executableSha256 }) };
  return same(observed, producerIdentity());
}

function pinnedLocation(dir, record) {
  return pinnedProducer(record) && record.origin.run === basename(dir) && record.origin.directory === sha(realpathSync(dir));
}

function currentStages(dir, current, filing) {
  const stages = new Set();
  if (!current) { requireMatch(!filing.size); return stages; }
  const meta = read(dir, 'run.json').text;
  const inputs = decoded(meta);
  const identity = typeof meta === 'string' && sha(meta);
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.submission.json')) continue;
    const record = component(dir, name);
    if (record?.version !== 2) continue;
    requireMatch(record.stage + '.submission.json' === name);
    const move = filing.get(record.stage);
    if (move) requireMatch(same(move.record, record) && read(dir, 'report.json').missing);
    const request = move?.prompt ?? (record.repair ? record.usage : component(dir, record.stage + '.prompt.json'));
    if (!move && record.origin.metadata !== identity) {
      const used = record.repair ? repairUse(dir, record).used
        : request.writtenBy?.text || component(dir, record.stage + '.usage.json')?.writtenBy?.text;
      if (used) continue;
    }
    requireMatch(pinnedLocation(dir, record)
      && Array.isArray(inputs?.sittings) && current.taskHash === inputs.taskHash
      && (current.contextHash ?? null) === (inputs.contextHash ?? null)
      && request.inputsFingerprint === current.fingerprint);
    requestVersion(inputs, request);
    stages.add(record.stage);
  }
  return stages;
}

export function recoverSubmissions(dir, lease, current) {
  assertLease(dir, lease);
  recoverStageMove(dir, lease, current?.fingerprint);
  const ready = [];
  const filing = new Map();
  const issue = publicationIssue(dir, null, null, ready, filing);
  if (issue) throw new Error(issue);
  const stages = currentStages(dir, current, filing);
  for (const move of filing.values()) {
    requireMatch(stages.has(move.label));
    restoreRefusal(dir, lease, move);
  }
  for (const record of ready) finish(dir, lease, record, stages.has(record.stage));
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
      if (claim) writeClaim(dir, stage, claim);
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
  const retry = retryKind(dir, stage);
  const earlier = component(dir, copy);
  if (retry) requireMatch(pinnedProducer(earlier ?? { origin: originFor(dir, record, claim) }));
  if (!retry) {
    requireMatch(!earlier && read(dir, stage + '.md').missing);
    if (!repair && claim) {
      // A refused request must not claim a pending question or contest a
      // peer. Check it first, then bind the exact resulting claim below.
      originFor(dir, record, null);
      assertLease(dir, lease);
      writeClaim(dir, stage, claim);
    }
  }
  record.origin = originFor(dir, record, claim);
  // A published fingerprint from a previous writer identifies the
  // required representation exactly. Never add a seal to an old one.
  const sealed = privateSubmission(record);
  const old = retry && !earlier && (repair ? component(dir, stage + '.repair.json')
    : component(dir, bill))?.submissionSha256 === commitment(record);
  const saved = old || (earlier && !Object.hasOwn(earlier, 'savedSha256')) ? record : sealed;
  if (earlier) requireMatch(same(earlier, saved));
  const pending = verifyCommitment(dir, saved);
  requireMatch(retry ? (!pending || earlier) : pending);
  assertLease(dir, lease);
  if (!earlier) exclusive(dir, copy, JSON.stringify(saved), true);
  finish(dir, lease, saved, true);
  return true;
}

// The first publication may have succeeded but its acknowledgement
// may have been lost. Returning it twice must not start another sitting.
export function priorAnswer(dir, stage, text, usage, claim = null) {
  const prior = component(dir, stage + '.submission.json');
  if (prior?.version !== 2 || prior.repair) return false;
  const issue = submissionProblem(dir, stage);
  if (issue) throw new Error(issue);
  if (prior.text !== text || prior.origin.claim !== claim
    || !same(prior.usage, { ...usage, submissionVersion: 2 })) return false;
  requireMatch(pinnedLocation(dir, prior));
  return true;
}
