// Private candidate. The trusted controller supplies a live scope and the
// evidence of an owner's decision, never the participant or their answer.
import { join } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { digest, readRegular, readRoute, updateRoute, requireRoute as need } from './route-store.js';
import { remainingWork } from './route-decision.js';
import { checkPilotFolder } from './pilot-control.js';
import { checkReviewAccess, checkedSource, handoffAt, retireHandoff } from './delivery-files.js';
import { grantStatus } from './route-budget.js';
import { checkPaths, pathOf, selectedParts, materials } from './reviewed-paths.js';
import { checkAdvice, checkRendered, checkRequirements, requirementId, RequiredChecksError } from './required-checks.js';
import { criterionIndexOf } from './criteria-ledger.js';
import { checkThinContract } from './thin-contract-check.js';
import { sha256Of } from './thin-contract.js';
import { checksOf, checkLock, lockBlock } from './criteria-lock.js';
import { agreedOf, statusAllowedOf } from './ending-matrix.js';
import { reviewIssues } from './review-record.js';
import { lintMilestones } from './milestones.js';
import { lintContractDraft } from './contract-lint.js';
import { selectedPrompt } from './handoff-prompt.js';
import { contractDraftPrompt } from './contract-draft.js';
import { checkContract, loadCurrent, prepareLock, ensureGate, commitLock, GATE_KIND_LOCK } from './contract-record.js';

function source(dir, context, record) {
  checkPilotFolder(record.route, dir);
  checkReviewAccess(record, context);
  const scope = context.currentScope();
  const copy = record.route.creative ? checkedSource(dir, record) : null;
  const installed = copy ? handoffAt(dir, record) : null;
  const report = copy?.report ?? JSON.parse(readRegular(join(dir, 'report.json')));
  const deliverableText = copy?.plan ?? readRegular(join(dir, 'deliverable.md'));
  const handoffText = copy ? record.source.original : readRegular(join(dir, 'HANDOFF.md'));
  need(report?.runId === record.route.run && report.criteria?.length && typeof scope.taskText === 'string'
    && typeof deliverableText === 'string', 'Missing review source');
  const check = checkThinContract({ report, deliverableText, handoffText, taskText: scope.taskText,
    contextBundle: scope.contextBundle, hasContext: scope.contextBundle != null });
  need(check.exit === 0 && (!report.thin_contract.evidence.context_sha256 || typeof scope.contextBundle === 'string'),
    'Changed reviewed source');
  const body = scope.body ?? deliverableText;
  const signed = report.signed_text;
  need(signed?.sha256 === sha256Of(body) && report.delivered_text?.body_sha256 === signed.sha256
    && report.delivered_text.same_as_signed && deliverableText.includes(body), 'Unreviewed body');
  const head = { run: record.route.run, route: digest(record.route), report: digest(report),
    scope: record.route.scope, thin: report.thin_contract.sha256, signed: signed.sha256,
    requiresBuild: scope.requiresBuild,
    criteria: report.thin_contract.criteria_sha256, handoff: digest(handoffText) };
  const required = structuredClone(scope.required);
  head.required = requirementId(required, head, body);
  return { report, body, head, required, installed };
}

function contractAt(dir) {
  const prior = loadCurrent(dir);
  const checked = checkContract(dir);
  need(!prior.problem && (!checked.present || checked.exit === 0), 'Damaged contract');
  return prior.none ? null : { version: prior.record.version, sha256: prior.record.sha256 };
}

// Annotations and their applicability must themselves have been checked with
// this exact body. Content hashes detect drift. They do not prove authorship.
function reviewKey(dir, context, record, index) {
  const { report, body, head, required } = source(dir, context, record);
  need(index.requiresBuild === head.requiresBuild, 'Changed build scope');
  checkPaths(index, body, report.criteria);
  checkRequirements(required, index, body);
  return { head, id: digest([head, index]) };
}

export function previewReview(dir, context, index) {
  return updateRoute(dir, context, record => reviewKey(dir, context, record, index).id);
}

export function bindReview(dir, context, index) {
  return updateRoute(dir, context, record => {
    const { head, id } = reviewKey(dir, context, record, index);
    need(context.reviewed?.(id, head, index) === true, 'Unverified path index');
    need(!record.review || record.review.id === id, 'Amendment requires review');
    record.review ??= { id, head, index, history: [] };
    return id;
  });
}

function compatible(index, path, decision) {
  need(path && same(decision.use, path.use) && same(decision.defaults, path.defaults ?? {})
    && Array.isArray(decision.declined) && new Set(decision.declined).size === decision.declined.length
    && decision.declined.every(k => !path.options.includes(k) && index.parts.some(p => p.option === k)),
  'Incompatible selection');
}

function current(dir, context, record, pending = null) {
  const snapshot = source(dir, context, record);
  need(snapshot.head.requiresBuild === record.review?.head.requiresBuild, 'Changed build scope');
  const review = record.review;
  if (review && review.head.required !== snapshot.head.required) throw new RequiredChecksError('review binding');
  need(review && same(review.head, snapshot.head) && digest([review.head, review.index]) === review.id,
    'Stale or missing review');
  checkPaths(review.index, snapshot.body, snapshot.report.criteria);
  checkRequirements(snapshot.required, review.index, snapshot.body);
  need(context.reviewed?.(review.id, review.head, review.index) === true, 'Changed approval');
  const event = review.history.at(-1);
  if (record.source) {
    const active = context.activeSelection?.(review.id);
    // When the acknowledgment was interrupted, only the previously
    // approved holder may confirm this exact next receipt. This cannot
    // select work, restore an old grant or enable the builder.
    const interrupted = pending && event?.hash === digest(pending) && active === event.decision.previous;
    need(active === (event?.hash ?? null) || interrupted, 'Changed approval');
    for (const [i, row] of review.history.entries()) {
      need(row.hash === digest(row.decision) && row.decision.previous === (review.history[i - 1]?.hash ?? null)
        && row.decision.review === review.id && row.decision.run === record.route.run, 'Damaged choice history');
    }
  }
  if (event) need(event.hash === digest(event.decision) && event.decision.review === review.id
    && context.confirmed?.(event.decision) === true, 'Unverified selection');
  if (event) compatible(review.index, pathOf(review.index, event.decision.path), event.decision);
  return { ...snapshot, review, event, contract: contractAt(dir) };
}

// Each event is a complete new selection, bound to the previous one. Amendments
// outside the reviewed paths cannot become work by editing a previous answer.
export function recordedChoice(dir, context, decision) {
  return updateRoute(dir, context, record => {
    const { event } = current(dir, context, record, decision);
    need(event && event.hash === digest(decision), 'Different choice');
    return event.hash;
  });
}

export function choosePath(dir, context, decision) {
  return updateRoute(dir, context, record => {
    const { review, event, contract } = current(dir, context, record);
    const hash = digest(decision);
    if (event?.hash === hash) return hash;
    const path = pathOf(review.index, decision.path);
    need(path && decision.review === review.id && decision.run === record.route.run
      && decision.previous === (event?.hash ?? null) && same(decision.contract, contract),
      'Unreviewed choice or stale decision');
    need(typeof decision.reason === 'string' && decision.reason.trim() && typeof decision.proof === 'string'
      && decision.proof.trim() && !review.history.some(e => e.decision.proof === decision.proof)
      && context.confirmed?.(decision) === true, 'Unverified owner decision');
    compatible(review.index, path, decision);
    retireHandoff(dir, record);
    review.history.push({ decision, hash });
    return hash;
  });
}

function validCopy(view, copy, criteria) {
  const lock = checkLock(copy, { expected: criteria, expectedChecksSha256: view.checks });
  need(lock.ok && lock.run === view.ref.run, 'Invalid lock');
  const lint = lintMilestones({ text: copy, criteriaIds: view.criteriaIds, plan: view.draft, planText: view.draft });
  const errors = lint.findings.filter(f => f.kind !== 'status_not_ready'
    && !(view.status === 'partial' && f.kind === 'criterion_not_discharged'));
  need(!errors.length && copy === view.handoff, 'Inconsistent handoff');
}

function checkWorkCopy(view, copy) {
  const { handoff, contract } = copy;
  need(view.handoff && view.contract, 'No builder work');
  validCopy(view, handoff, view.criteria);
  for (const key of ['work', 'draft', 'defaults', 'declined', 'choice', 'criteria', 'criteriaIds', 'checks']) {
    need(!Object.hasOwn(copy, key) || same(copy[key], view[key]), 'Inconsistent selected material');
  }
  const lint = lintContractDraft(contract, { criteriaIds: view.criteriaIds });
  need(lint.ok && same(lint.obligations, view.contract.obligations), 'Inconsistent obligations');
}

// Some runs agreed on the top layer and the handler's check. Such a run
// never becomes a whole-panel signature, even after an owner decision.
function checkedAgreement(report) {
  const { ending, signed_text: signed, escalated_signoff: top } = report;
  const check = report.build_checks?.at(-1);
  return report.ending_word === 'escalated_signoff' && report.passed === false && signed.signed_off === false
    && ending?.kind === 'agreed' && ending.handler_check === 'good_to_build'
    && Array.isArray(ending.basis) && ending.basis.includes('layer_3_sign_off') && ending.basis.includes('handler_check')
    && Number.isInteger(signed.round) && signed.round > 0 && top?.pass === signed.round && signed.round === ending.pass && ending.pass === check?.pass
    && check.answer === ending.handler_check && check.kind === (top.ladder ? 'ladder' : 'escalated')
    && check.signed_sha === ending.signed_sha && check.signed_sha === signed.sha256.slice(0, 12);
}

// An outstanding issue may accompany an agreed design only through a
// reviewed, applicable check. A missing link grants no authority to drop it.
function coversStanding(index, path, open, criteria) {
  const links = path.standing ?? [];
  return links.length === open.length && new Set(open.map(o => o.id)).size === open.length
    && open.every(o => {
      const link = links.find(l => l.id === o.id);
      if (!link || !path.proof.includes(link.test)) return false;
      const test = index.examples.find(t => t.id === link.test);
    return test && criterionIndexOf(o.criterion, criteria) === Number(test.criterion.slice(1)) - 1;
    });
}

// Every destination starts here. The owner sees a reason even when there is
// no handoff. No status, signed body or locked contract is rewritten.
export function resolveWork(dir, context, record, { preparing = false } = {}) {
  const { report, review, event, contract, installed, required } = current(dir, context, record);
  const { index, head } = review;
  const decision = event?.decision;
  const path = decision && pathOf(index, decision.path);
  const ref = { run: head.run, source: head.signed, review: review.id, selection: event?.hash ?? null };
  const open = reviewIssues(report);
  const base = { ref, ending: report.ending_word, agreed: agreedOf(report), open,
    presentation: index.presentation, recommendation: index.recommended,
    choice: path?.id ?? null, declined: decision?.declined ?? [], reason: decision?.reason ?? null,
    construction: false, work: [], handoff: null, contract: null, contractVersion: contract, advice: null };
  const stop = (status, gap) => ({ ...base, status, gap });
  if (record.cancelled) return stop('blocked', 'cancelled');
  if (open.some(o => o.holding) || open.length !== (report.signed_text.open_objections ?? 0))
    return stop('blocked', 'objections');
  const panel = base.ending === 'signed_off' && report.passed === true && report.signed_text.signed_off === true;
  if (!base.agreed || report.ending?.handler_check === 'not_yet' || !(panel || checkedAgreement(report)))
    return stop('blocked', 'review');
  if (!remainingWork(record).complete || (record.route.funding && !grantStatus(dir).complete))
    return stop('blocked', 'incomplete');
  if (!path) return stop('needs_decision', 'undecided');
  if (!coversStanding(index, path, open, report.criteria)) return stop('blocked', 'objections');
  if (path.kind === 'advice') {
    const advice = { steps: path.advice, limits: path.limits, reconsider: path.reconsider,
      checks: path.proof.map(id => index.examples.find(t => t.id === id)),
      ...(open.length && { standing: path.standing }) };
    if (path.missing?.length) return stop('needs_evidence', 'advice');
    checkAdvice(required, path, advice);
    return { ...base, status: null, gap: 'no_build', advice };
  }
  if (!same(contract, event.locked ?? decision.contract)) return stop('blocked', 'contract_changed');
  const parts = selectedParts(index, path);
  const missing = parts.flatMap(p => p.verify);
  if (missing.length) return { ...stop('needs_evidence', 'verify_first'), verify: missing };
  if (context.permitted?.(decision) !== true) return stop('needs_decision', 'construction_authority');
  if (record.source?.failed || review.index.delivery !== 'available') return stop('blocked', 'handoff_failed');
  const status = path.kind === 'subset' ? 'partial' : 'ready_for_build';
  need(statusAllowedOf(base.ending, { agreed: base.agreed }).includes(status), 'Unsupported status');
  const { criteria, criteria_kinds: kinds, thin_contract: thin } = report;
  const criteriaIds = criteria.map((_, i) => 'C' + (i + 1));
  const { draft, text, contract: proposed } = materials(parts, path.defaults, status, ref);
  checkRendered(required, path, { draft, text, contract: proposed });
  const handoff = text + '\n' + lockBlock(criteria, { runId: ref.run, checks: checksOf(criteria, kinds) });
  const result = { ...base, construction: true, status, gap: path.kind === 'subset' ? 'undecided' : null,
    work: path.use, defaults: path.defaults, criteria, criteriaIds, checks: thin.checks_sha256,
    draft, handoff, contract: proposed };
  checkWorkCopy(result, result);
  if (event.original) need(event.original.sha256 === sha256Of(handoff), 'Changed handoff');
  if (contract) {
    const { record: locked } = loadCurrent(dir);
    if (!same(locked.obligations.map(({ id, text, criterion, check }) => ({ id, text, criterion, check })),
      proposed.obligations)) return stop('blocked', 'contract_amendment');
  }
  // After publication starts, only its own writer may reconstruct the
  // intended bytes. All active consumers, including the contract gate,
  // require the exact copy installed for the current selection.
  if (record.delivery && !preparing) {
    const builder = record.delivery.builder;
    if (!builder) return stop('blocked', 'prepare_handoff');
    need(builder.selection === event.hash && event.original?.text === handoff
      && builder.sha256 === event.original.sha256, 'Different handoff record');
    if (builder.state !== 'written' || installed !== handoff) return stop('blocked', 'recover_handoff');
  }
  return result;
}

export function selectedWork(dir, context) {
  return resolveWork(dir, context, readRoute(dir));
}

// No raw request, historical handoff or full plan at either writer. The
// active view has one authority and is checked even after regeneration.
export function selectedHandoff(dir, context, reference, { regenerate = false } = {}) {
  return updateRoute(dir, context, record => {
    const view = resolveWork(dir, context, record);
    need(same(reference, view.ref), 'Stale selection');
    if (!view.construction) return { ref: view.ref, status: view.status, gap: view.gap };
    const event = record.review.history.at(-1);
    need(!regenerate || event.original, 'No original handoff');
    event.original ??= { sha256: sha256Of(view.handoff), text: view.handoff };
    need(event.original.text === view.handoff, 'Changed handoff');
    return { ref: view.ref, ...event.original, regenerated: regenerate };
  });
}

export function selectedInputs(dir, context, reference) {
  const view = selectedWork(dir, context);
  need(same(reference, view.ref), 'Stale selection');
  if (!view.construction) return { status: view.status, gap: view.gap, ref: view.ref };
  const { criteria, draft, handoff } = view;
  const request = view.work.join(', ');
  const prompts = {
    ref: view.ref,
    handoff: selectedPrompt(view),
    contract: contractDraftPrompt({ provider: 'mock', request, draft, criteria, handoff }),
  };
  need(prompts.contract.ok && [prompts.handoff, prompts.contract].every(p => p.user.includes(draft)),
    'Inconsistent selected material');
  return prompts;
}

export function verifySelected(dir, context, copy) {
  const view = selectedWork(dir, context);
  need(same(copy.ref, view.ref), 'Stale selection');
  checkWorkCopy(view, copy);
  return true;
}

// The selection binds the proposal. The existing contract gate still owns
// consent and identity. Changing a selection cannot reuse an old proposal.
export function lockSelected(dir, context, copy, { commit = false } = {}) {
  return updateRoute(dir, context, record => {
    const view = resolveWork(dir, context, record);
    need(same(copy.ref, view.ref) && view.status === 'ready_for_build', 'Unavailable selection');
    checkWorkCopy(view, copy);
    const events = record.review.history;
    const event = events.at(-1);
    need(!view.contractVersion, 'Existing contract requires amendment');
    const prep = prepareLock(dir, view.contract, { criteriaIds: view.criteriaIds });
    need(prep.ok, 'Contract refused');
    const opts = { now: context.now };
    const pending = ensureGate(dir, { kind: GATE_KIND_LOCK, rel: prep.rel, sha256: prep.sha256 }, opts);
    need(pending.ok && !events.slice(0, -1).some(e => e.proposal?.gate === pending.gate), 'Stale contract gate');
    const proposal = { gate: pending.gate, sha256: prep.sha256 };
    if (!commit) {
      event.proposal = proposal;
      return proposal;
    }
    need(same(event.proposal, proposal) && pending.status === 'approved', 'Contract approval required');
    const locked = commitLock(dir, { ...prep, gate: pending.gate }, opts);
    need(locked.ok, 'Contract not locked');
    event.locked = { version: locked.record.version, sha256: locked.record.sha256 };
    return event.locked;
  });
}
