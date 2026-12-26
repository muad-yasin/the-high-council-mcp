// Files are copies of one committed source. Exclusive linking gives a new
// file an atomic name without replacing a pre-existing owner's copy.
import { publishOnce } from './atomic-publication.js';
import { closeSync, fsyncSync, openSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ROUTE_DIR, readRegular, digest, requireRoute as need } from './route-store.js';
import { candidateEnabled } from './run-revision.js';
import { checkRecordAccess } from './route-decision.js';
import { routeMismatch } from './stale-guard.js';
import { updateReceipt } from './route-budget.js';
import { textSha256 } from './text-labels.js';
import { verifyResult, reviewPair } from './creative-evidence.js';

export const BOARD = 'BOARD.md';
export const DISCOVERIES = 'DISCOVERIES.md';
export const HANDOFF = 'HANDOFF.md';
export const DELIVERABLE = 'deliverable.md';
export const REPORT = 'report.json';

function sync(dir) {
  const fd = openSync(dir, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

export function publishFile(dir, name, text) {
  need(candidateEnabled(), 'Unsupported run revision');
  need([BOARD, DISCOVERIES, HANDOFF, DELIVERABLE, REPORT].includes(name) && typeof text === 'string',
    'Unexpected artifact');
  const path = join(dir, name);
  const existing = readRegular(path);
  if (existing !== null) {
    need(existing === text, 'Existing artifact differs');
    return;
  }
  publishOnce(dir, name, text, { ownerOnly: true, from: join(dir, ROUTE_DIR) });
}

// The earlier unselected handler output stays sealed. A choice only
// authorizes the handoff for that event, with a matching file identity.
export function handoffAt(dir, record) {
  const text = readRegular(join(dir, HANDOFF));
  if (text === null) return null;
  const event = record.review?.history.at(-1);
  need(event?.original?.text === text && event.original.sha256 === textSha256(text)
    && record.delivery?.builder?.selection === event.hash, 'Unknown handoff');
  return text;
}

export function retireHandoff(dir, record) {
  need(candidateEnabled(), 'Unsupported run revision');
  if (!record.source) return;
  if (handoffAt(dir, record) !== null) {
    renameSync(join(dir, HANDOFF), join(dir, ROUTE_DIR, randomUUID()));
    sync(join(dir, ROUTE_DIR));
    sync(dir);
  }
  if (record.delivery) delete record.delivery.builder;
}

function sourceId(record, report, plan, tables = record.source?.tables) {
  const pair = reviewPair(record, report.signed_text);
  const snapshot = { ...pair, criteria: report.criteria_sha256, body: report.delivered_text?.body_sha256,
    ending: report.ending_word, record: 'owner-delivery' };
  need(digest(snapshot) === digest(report.design_record) && report.runId === record.route.run
    && typeof plan === 'string' && report.delivered_text?.sha256 === textSha256(plan), 'Different design');
  // Bind the reviewer-only join to the same sealed answers as the plan.
  // Neither the report nor the builder projection contains the raw rows.
  const answers = record.steps.filter(s => s.request.id.startsWith('panel-') && s.execution?.answer)
    .map(s => [s.request.id, s.execution.answer.hash, digest(s.execution.answer.text)]);
  return digest([digest(record.route), report, textSha256(plan), answers, tables]);
}

export function checkReviewAccess(record, context) {
  checkRecordAccess(record, context);
  if (record.route.creative) {
    need(!routeMismatch(record.route, context.currentProgram?.()), 'Stale program');
  }
}

export function checkedSource(dir, record) {
  need(candidateEnabled(), 'Unsupported run revision');
  need(record.source?.state === 'saved', 'Missing review files');
  const plan = readRegular(join(dir, DELIVERABLE));
  const report = JSON.parse(readRegular(join(dir, REPORT)));
  need(record.source.id === sourceId(record, report, plan), 'Changed review files');
  return { report, plan };
}

export function saveReview(dir, context, { result, report }) {
  updateReceipt(dir, context, record => {
    checkReviewAccess(record, context);
    need(!record.paused && !record.cancelled && !record.breach, 'Stopped review');
    const tables = verifyResult(record, result, report);
    const plan = result.deliverable;
    const id = sourceId(record, report, plan, tables);
    need(!record.source || record.source.id === id, 'Different review');
    record.source ??= { id, tables, state: 'writing', original: result.handoff ?? null,
      failed: !!result.handoffError || !result.handoff, pending: { report, plan } };
  });
  return finishReview(dir, context);
}

// A crash after either file leaves this exact source retryable. Never
// reconstruct a signature from a convenient draft or a complete-looking file.
export function finishReview(dir, context) {
  return updateReceipt(dir, context, record => {
    checkReviewAccess(record, context);
    const { source } = record;
    need(source && !record.cancelled && !record.paused && !record.breach, 'No review to publish');
    if (source.state === 'writing') {
      const { report, plan } = source.pending;
      need(source.id === sourceId(record, report, plan), 'Different pending review');
      publishFile(dir, DELIVERABLE, plan);
      publishFile(dir, REPORT, JSON.stringify(report, null, 2));
      delete source.pending;
      source.state = 'saved';
    }
    checkedSource(dir, record);
    return source.id;
  });
}
