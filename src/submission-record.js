// An ordinary run is local, editable evidence. These checks detect torn
// writes and conflicts between independent files, not a forged whole run.
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { hasDuplicateKeys } from './json-keys.js';

export const sha = text => createHash('sha256').update(text).digest('hex');
export const commitment = record => sha(JSON.stringify(record));
export const externalUsage = record => ({ ...record.usage, submissionSha256: commitment(record) });

// A complete private record is installed before publishing its derived
// files. This checksum detects damage to that single record. The run,
// request, original reply, producer and authority are checked separately.
export function privateSubmission(data) {
  return { ...data, savedSha256: commitment(['submission/1', data]) };
}

export function intactSubmission(record) {
  if (record?.version !== 2 || typeof record.savedSha256 !== 'string') return false;
  const { savedSha256, ...data } = record;
  return savedSha256 === privateSubmission(data).savedSha256;
}

export function decoded(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) && !hasDuplicateKeys(text) ? value : undefined;
  } catch { return undefined; }
}

export function originalName(stage, marker) {
  const name = marker?.repairOf;
  const n = typeof name === 'string' && /\.(\d+)\.md$/.exec(name)?.[1];
  if (!n || !/^[1-9]\d*$/.test(n) || !Number.isSafeInteger(Number(n)) || name !== `originals/${stage}.${n}.md`) return null;
  return stage + '.' + n;
}

export function recordedRequest(request) {
  // A handler answer first consumed outside invoke can gain just
  // writtenBy.text in the prompt. No other request field may drift.
  const clean = structuredClone(request);
  if (clean?.writtenBy && typeof clean.writtenBy === 'object') delete clean.writtenBy.text;
  return commitment(clean);
}

export function committedCopy(record, usage, dir, read) {
  const { stage, origin, repair, text } = record;
  if (Object.hasOwn(record, 'savedSha256') && !intactSubmission(record)) return false;
  if (!origin || !usage || !record.usage || typeof text !== 'string') return false;
  if (repair === true) {
    if (!same(usage, record.usage)) return false;
    const base = originalName(stage, origin);
    if (!base) return false;
    const original = join(dir, 'originals');
    try { if (!lstatSync(original).isDirectory()) return false; } catch { return false; }
    const question = read(original, base + '.needs.md').text;
    if (typeof question !== 'string' || sha(question) !== origin.needs ||
        !read(dir, 'NEEDS-' + stage + '.md').missing) return false;
    const accepted = decoded(read(original, base + '.repair.json').text);
    const body = read(original, base + '.md').text;
    if (accepted?.submissionSha256 !== commitment(record) || body === undefined || sha(body) !== origin.original
      || !!accepted.declined !== record.declined || !read(dir, stage + '.repair.json').missing) return false;
    const { accepted: done, declined, submissionSha256, ...previous } = accepted;
    return done === true && commitment(previous) === origin.marker;
  }
  if (repair !== undefined || record.usage.provider !== 'external' || record.usage.model !== 'session'
    || record.usage.submissionVersion !== 2 || usage.submissionSha256 !== commitment(record)) return false;
  // A complete body can still be waiting for its first use. Check the
  // same question and peer record that the publisher committed to it.
  const question = read(dir, 'NEEDS-' + stage + '.md').text;
  const peer = read(dir, stage + '.claim.json');
  const claimant = peer.missing ? null : decoded(peer.text);
  if (typeof question !== 'string' || sha(question) !== origin.needs
      || claimant === undefined || commitment(claimant) !== origin.claims) return false;
  const request = decoded(read(dir, stage + '.prompt.json').text);
  if (!request || recordedRequest(request) !== origin.request) return false;
  const hash = sha(text).slice(0, 12);
  for (const stamp of [request.writtenBy, usage.writtenBy]) {
    if (stamp?.text !== undefined && stamp.text !== hash) return false;
  }
  if (usage.writtenBy && !same(usage.writtenBy, { ...request.writtenBy, text: hash })) return false;
  return (usage.promptHash === undefined || request.promptHash === usage.promptHash)
    && (usage.inputsFingerprint === undefined || request.inputsFingerprint === usage.inputsFingerprint);
}
