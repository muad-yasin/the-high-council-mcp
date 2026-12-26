// One inactive path from approved inputs to the versioned owner result.
// All selection and disclosure decisions come from outside the handler.
// Pilot issues have their own external authority and never enter here.
import { resolve } from 'node:path';
import { candidateSession } from './candidate-session.js';
import { digest, readRoute, requireRoute as need } from './route-store.js';
import { checkRecordAccess, coreReference } from './route-decision.js';
import { previewRoute } from './dry-run.js';
import { planCreative, startCreative, proposalIdentity } from './creative-program.js';
import { runChain, isOfflineMockChain } from './chain.js';
import { reportJsonShape } from './report-shape.js';
import { saveReview, finishReview, checkedSource, checkReviewAccess } from './delivery-files.js';
import { inspectionSources } from './owner-provenance.js';
import { updateReceipt } from './route-budget.js';
import { previewReview, bindReview, choosePath, selectedWork, recordedChoice } from './selected-work.js';
import { previewDelivery, reopenDelivery, prepareDelivery, finishDelivery, publishHandoff } from './owner-delivery.js';

export { folderIdentity, withCandidateOwner } from './candidate-session.js';

// The independent reviewer has a distinct audience and a separate release
// for each exact set of private passages. Inspecting never approves a draft,
// selects a path, or publishes excerpts to an owner, writer or builder.
export function candidateInspection(path) {
  const dir = resolve(path);
  const { current, context } = candidateSession(dir, 'inspect');
  function examine(job) {
    return updateReceipt(dir, context, record => {
      checkReviewAccess(record, context);
      const run = record.route.run;
      need(record.route.creative && !record.cancelled && !record.paused && !record.breach,
        'Unavailable review');
      if (!record.source) {
        const reference = coreReference(record);
        const step = record.steps.at(-1);
        need(reference && step?.execution.frame.role === 'core' && !step.execution.confirmation,
          'No pending proposal');
        return job({ kind: 'criteria', run, reference, criteria: JSON.parse(step.execution.answer.text).criteria });
      }
      const { plan, report } = checkedSource(dir, record);
      const signed = record.drafts.find(row => row.sha256 === report.design_record.exit)?.text ?? null;
      return job({ kind: 'review', run, reference: record.source.id, signed,
        sources: inspectionSources(record, report, plan), tables: structuredClone(record.source.tables) });
    });
  }
  return Object.freeze({
    target: () => examine(digest),
    read(id) {
      return examine(data => {
        const ids = current().inspections;
        need(Array.isArray(ids) && digest(data) === id && ids.includes(id), 'Unreleased inspection');
        return data;
      });
    },
  });
}

export function candidateController(path) {
  const dir = resolve(path);
  const { current, context } = candidateSession(dir, 'execute');
  const inputs = () => {
    const { config, brief, spec } = current().design;
    need(isOfflineMockChain(config) && spec.rehearsal === undefined, 'Unsupported transport');
    const route = planCreative(config, brief, spec);
    need(digest(route) === context.refresh().approvedRoute, 'Unapproved program');
    return { config, brief, spec, route };
  };
  context.currentProgram = () => {
    const { config, brief, spec } = inputs();
    return proposalIdentity(config, brief, spec, context);
  };
  return Object.freeze({
    preview() {
      const { config, brief, route } = inputs();
      return previewRoute(config, brief, route, context);
    },
    start() {
      const { config, brief, spec } = inputs();
      return startCreative(dir, context, config, brief, spec);
    },
    proposedCore() {
      const record = readRoute(dir);
      checkRecordAccess(record, context);
      return coreReference(record);
    },
    async collect() {
      const { config, brief, spec } = inputs();
      const record = readRoute(dir);
      need(record, 'Missing route record');
      checkRecordAccess(record, context);
      if (record.source) return finishReview(dir, context);
      const result = await runChain({
        request: brief.task, config, draft: brief.draft, runId: spec.run, runRevision: context.runRevision,
        log() {}, creative: { dir, context, spec, brief, isolated: true,
          deliver: packet => current().deliver(packet) },
      });
      const report = reportJsonShape({ runId: spec.run, chain: config.name, task: 'request',
        taskText: brief.task, config, result });
      return saveReview(dir, context, { result, report });
    },
    reviewId: index => previewReview(dir, context, index),
    bind: index => bindReview(dir, context, index),
    publicationId: release => previewDelivery(dir, context, release),
    publish(release) {
      const id = prepareDelivery(dir, context, release);
      return finishDelivery(dir, context, id);
    },
    recoverCompanions: id => finishDelivery(dir, context, id),
    choose: decision => choosePath(dir, context, decision),
    confirmRecorded: decision => recordedChoice(dir, context, decision),
    handoff(ref, regenerate = false) {
      return publishHandoff(dir, context, ref, { regenerate });
    },
    builder() {
      const { data } = reopenDelivery(dir, context);
      if (!data.choice?.construction) return { construction: false, gap: data.next };
      const work = selectedWork(dir, context);
      need(work.construction && digest(work.ref) === digest(data.choice.ref), 'Changed construction authority');
      return work;
    },
  });
}
