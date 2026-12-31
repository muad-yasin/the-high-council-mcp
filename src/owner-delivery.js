// No public switch. This path requires a pinned offline controller, a
// separate disclosure decision and an explicitly supplied presentation.
import { join } from 'node:path';
import { digest, readRegular, requireRoute as need } from './route-store.js';
import { grantStatus, updateReceipt } from './route-budget.js';
import { routeMismatch } from './stale-guard.js';
import { proposalProgress } from './run-state.js';
import { reviewPair } from './creative-evidence.js';
import { resolveWork } from './selected-work.js';
import { RequiredChecksError } from './required-checks.js';
import { compareChoices } from './choice-comparison.js';
import { proceedings, partialProceedings } from './owner-provenance.js';
import { PARTIAL_BOARD_FILE } from './report-shape.js';
import { textSha256 } from './text-labels.js';
import { checkReviewAccess, checkedSource, publishFile, handoffAt, retireHandoff,
  BOARD, DISCOVERIES, HANDOFF, DELIVERABLE } from './delivery-files.js';

function controlled(record, context) {
  need(record.route.creative, 'Incompatible program');
  checkReviewAccess(record, context);
}

function publication(dir, context, record, release) {
  controlled(record, context);
  need(!record.paused && !record.cancelled && grantStatus(dir).complete, 'Incomplete delivery');
  const { report, plan } = checkedSource(dir, record);
  const proof = proceedings(record, report, plan, release);
  const { discoveries, ...board } = proof;
  const words = context.layout;
  const outputs = { [BOARD]: words.board(board) };
  if (discoveries?.length) outputs[DISCOVERIES] = words.discoveries(proof.authority, discoveries);
  const identities = Object.fromEntries(Object.entries(outputs).map(([name, text]) => {
    need(typeof text === 'string' && text.trim(), 'Missing companion');
    return [name, textSha256(text)];
  }));
  const id = digest([proof.authority, proof, identities]);
  return { id, proof, outputs, report, plan };
}

export function previewDelivery(dir, context, release) {
  return updateReceipt(dir, context, record => publication(dir, context, record, release).id);
}

function approved(context, content) {
  need(context.released?.(content.id) === true, 'Unreleased passages');
}

function currentDelivery(dir, context, record) {
  const saved = record.delivery;
  need(saved, 'No closing record');
  const data = publication(dir, context, record, saved.release);
  need(data.id === saved.id, 'Different closing record');
  approved(context, data);
  return data;
}

export function prepareDelivery(dir, context, release) {
  return updateReceipt(dir, context, record => {
    const content = publication(dir, context, record, release);
    approved(context, content);
    const previous = record.delivery;
    if (!previous) record.delivery = { id: content.id, release, state: 'writing', history: [] };
    else if (previous.id !== content.id) {
      // Only a missing companion may be supplied later. Recheck the new
      // disclosure and preserve every other passage and the builder record.
      const core = ({ discoveries, ...other }) => digest(other);
      need(previous.state === 'missing' && previous.release.discoveries == null
        && Array.isArray(release.discoveries) && core(previous.release) === core(release)
        && publication(dir, context, record, previous.release).id === previous.id,
      'Another closing record');
      Object.assign(previous, { id: content.id, release, state: 'writing' });
    }
    return content.id;
  });
}

// Persist intent before installation. If the second file is interrupted,
// replay the exact same version. A different owner file is left alone.
export function finishDelivery(dir, context, id) {
  return updateReceipt(dir, context, record => {
    const { outputs, proof } = currentDelivery(dir, context, record);
    const d = record.delivery;
    need(id === d.id, 'Stale closing record');
    let file = BOARD;
    try {
      publishFile(dir, file, outputs[BOARD]);
      file = DISCOVERIES;
      if (outputs[file]) publishFile(dir, file, outputs[file]);
      else need(readRegular(join(dir, file)) === null, 'Unexpected discoveries');
      d.state = proof.discoveries == null ? 'missing' : proof.discoveries.length ? 'written' : 'empty';
      delete d.failed;
    } catch {
      d.state = 'failed';
      d.failed = file;
    }
    d.history.push({ id, sequence: d.history.length + 1, state: d.state, file: d.failed ?? null });
    return d.state;
  });
}

function installBuilder(record, context, dir, reference, regenerate) {
  const view = resolveWork(dir, context, record, { preparing: true });
  need(digest(reference) === digest(view.ref), 'Stale selection');
  const delivery = record.delivery;
  if (!view.construction) {
    retireHandoff(dir, record);
    return { status: view.status, gap: view.gap };
  }
  const event = record.review.history.at(-1);
  const hash = textSha256(view.handoff);
  need(!regenerate || event.original, 'No original handoff');
  // A second copy needs its own authority even when the caller uses
  // the original write action or the previous write was interrupted.
  if (event.original) {
    need(regenerate === true && context.mayRegenerate?.(view.ref) === true, 'No regeneration authority');
  }
  event.original ??= { text: view.handoff, sha256: hash };
  need(event.original.text === view.handoff && event.original.sha256 === hash, 'Changed original handoff');
  delivery.builder = { selection: event.hash, sha256: hash, state: 'writing', regenerate };
  return { status: view.status, sha256: hash };
}

export function publishHandoff(dir, context, reference, { regenerate = false } = {}) {
  const prepared = updateReceipt(dir, context, record => {
    currentDelivery(dir, context, record);
    return installBuilder(record, context, dir, reference, regenerate);
  });
  if (!prepared.sha256) return prepared;
  return updateReceipt(dir, context, record => {
    currentDelivery(dir, context, record);
    const builder = record.delivery.builder;
    const view = resolveWork(dir, context, record, { preparing: true });
    need(view.construction && builder?.selection === reference.selection
      && builder.state === 'writing' && builder.regenerate === regenerate
      && builder.sha256 === textSha256(view.handoff), 'Changed construction authority');
    if (regenerate) need(context.mayRegenerate?.(view.ref) === true, 'No regeneration authority');
    try {
      publishFile(dir, HANDOFF, view.handoff);
      builder.state = 'written';
    } catch {
      builder.state = 'failed';
    }
    const event = record.review.history.at(-1);
    (event.copies ??= []).push({ sha256: builder.sha256, regenerate, state: builder.state });
    return { ...prepared, state: builder.state, regenerate };
  });
}

function nextAction(view, curation, copies) {
  if (!view) return 'verify_review';
  if (view.gap && !view.construction) return view.gap === 'no_build' ? 'read_advice' : view.gap;
  if (view.construction && !copies[HANDOFF]) return 'recover_handoff';
  if (!['empty', 'written'].includes(curation)) return 'recover_companion';
  return view.status === 'partial' ? 'selected_subset' : 'read_handoff';
}

function projectedChoice(view, review, ready) {
  if (!view) return null;
  const { ref, status, gap, recommendation, choice, declined, reason, advice, presentation } = view;
  return { ref, status: view.construction && !ready ? 'blocked' : status,
    gap: view.construction && !ready ? 'handoff_failed' : gap,
    recommendation, choice, declined, reason, presentation, advice,
    options: review.index.paths.map(({ id, kind, reason }) => ({ id, kind, reason })),
    decisions: review.history.map(({ hash, decision: d }) => ({ hash, path: d.path, declined: d.declined })),
    contract: view.contractVersion, verify: view.verify ?? [],
    construction: ready, work: ready ? view.work : [], defaults: ready ? view.defaults : {},
    obligations: ready ? view.contract.obligations : [] };
}

// Funding may be settled before the delivery exists. A stale record, a
// pending choice and a failed publication must never read as finished work.
function ownerProgress(progress, next, curation) {
  const ready = ['read_handoff', 'read_advice', 'selected_subset'].includes(next);
  const complete = ready && next !== 'selected_subset' && ['empty', 'written'].includes(curation);
  return { ...progress, routeComplete: progress.complete, ready, complete, next };
}

function snapshot(dir, context, record, pair) {
  const { id, proof, report, plan, outputs } = currentDelivery(dir, context, record);
  const { delivery, review } = record;
  const view = review ? resolveWork(dir, context, record) : null;
  const files = { [DELIVERABLE]: plan };
  let curation = delivery.state;
  if (curation !== 'writing') {
    for (const name of [BOARD, DISCOVERIES]) {
      const file = readRegular(join(dir, name));
      if ((outputs[name] ?? null) !== file) curation = 'failed';
      else if (file !== null && (name === BOARD || curation === 'written')) files[name] = file;
    }
  }
  const builder = delivery.builder;
  const actual = handoffAt(dir, record);
  const ready = !!(view?.construction && actual && builder?.state === 'written'
    && builder.selection === view.ref.selection && builder.sha256 === textSha256(actual) && view.handoff === actual);
  if (ready) files[HANDOFF] = actual;
  const artifacts = Object.fromEntries(Object.entries(files).map(([name, text]) => [name, textSha256(text)]));
  const choice = projectedChoice(view, review, ready);
  const turns = proof.turns;
  const funding = grantStatus(dir);
  const timeline = funding.attempts.map(a => ({
    turn: turns[record.route.decisions.findIndex(d => d.id === a.turn)].id,
    index: a.index, input: a.inputBytes, packet: a.packet, outcome: a.settlement?.outcome ?? null,
    exposure: a.exposure, paid: a.settlement?.units ?? null, held: a.settlement ? 0 : a.held,
  }));
  const next = nextAction(view, curation, files);
  const progress = ownerProgress(proposalProgress(record, funding, null), next, curation);
  const data = {
    projection: 'owner-delivery', version: record.revision, run: record.route.run, id,
    source: record.source.id, report: digest(report), pair: report.design_record,
    ending: report.ending_word, passed: report.passed, agreed: view?.agreed ?? null,
    progress, timeline, coverage: proof.coverage, objections: proof.objections,
    disposition: proof.disposition, choice, comparison: proof.comparison, artifacts, curation,
    selections: review?.history.length ?? 0, editions: delivery.history.length,
    regenerated: ready && builder.regenerate, copies: ready ? review.history.at(-1).copies.length : 0,
    discoveries: curation === 'written' ? proof.discoveries : curation === 'empty' ? [] : null,
    integrity: report.delivered_text.same_as_signed && report.design_record.signed ? 'reviewed' : 'check_ending',
    next,
  };
  // Virtual scoped view. The original report.json stays sealed.
  files['owner.json'] = JSON.stringify(data, null, 2);
  // This is a read-time owner view, never a saved artifact or an input
  // to the writer, study presentation, construction or billing.
  if (choice?.options.length > 1) {
    const changes = compareChoices(review.index, report.criteria, choice.ref, choice.choice, pair);
    const page = context.layout.choices(changes);
    need(typeof page === 'string' && page.trim(), 'Missing owner comparison');
    files['CHOICES.md'] = page;
  }
  return { data, files };
}

// Reopen without chat. A changed grant or unresolved version permits only
// the minimum status needed to find the original work and reconcile it.
export function reopenDelivery(dir, context, pair = null) {
  return updateReceipt(dir, context, record => {
    const { route } = record;
    need(route.creative && context.reader?.(route.run, digest(route)) === true, 'Missing owner reader');
    const changed = routeMismatch(route, context.currentProgram?.());
    const funding = grantStatus(dir);
    const progress = proposalProgress(record, funding, changed);
    const minimal = next => ({
      data: { projection: 'progress', version: record.revision, run: route.run,
        progress: ownerProgress(progress, next), next, choice: null, curation: record.delivery?.state ?? 'missing' },
      files: {},
    });
    if (changed || record.cancelled || funding.breach) {
      return minimal(progress.next);
    }
    try { controlled(record, context); } catch { return minimal('authority_changed'); }
    if (!funding.complete || !record.delivery) {
      const result = minimal(!funding.complete ? progress.next
        : record.source?.state === 'saved' ? 'prepare_delivery' : 'recover_review');
      result.data.pair = reviewPair(record);
      try {
        const exchange = partialProceedings(record, context);
        if (exchange) {
          const data = { ...result.data, exchange };
          const board = context.layout.summary(data);
          return { data, files: { [PARTIAL_BOARD_FILE]: board, 'owner.json': JSON.stringify(data, null, 2) } };
        }
      } catch { /* Missing or unsafe history must never hide an outstanding attempt. */ }
      return result;
    }
    try { return snapshot(dir, context, record, pair); } catch (error) {
      return minimal(error instanceof RequiredChecksError ? 'verify_required_checks' : 'verify_record');
    }
  });
}
