// Read-only predicates shared by the decision and file readers. They do
// not need to load a controller or an authorization provider.
import { completedSession, sessionStep } from './handling.js';
import { digest } from './route-store.js';

// The answer and the charge can race. Both arrival paths join the same
// attempt, and readers also check the evidence in older candidate records.
export function deliveryIssue({ attempts, answer }) {
  if (!answer || !attempts.length) return null;
  const a = attempts.at(-1);
  if (a.id === answer.attempt && (!a.settlement || (a.exposure === 'delivered'
    && a.settlement.exposure === 'delivered' && ['answered', 'awaiting'].includes(a.settlement.outcome)))) return null;
  return { attempt: a.id, reason: 'Inconsistent delivery' };
}

// Acceptance preserves the only answer. A funded answer is fit to
// use only after its own delivery and charge have both been confirmed.
export function usableAnswer(record, execution) {
  return !record.cancelled && !record.paused && received(record, execution)
    && (!record.route.funding || (!breachOf(record) && execution.attempts.every(a => a.settlement)));
}

export function received(record, e) {
  if (e?.handling) {
    const step = record.steps.find(s => s.execution === e);
    return sessionStep(record.route, step) && completedSession(step);
  }
  return !!(e?.answer && !e.conflict && (!record.route.funding || e.attempts.length > 0)
    && typeof e.answer.text === 'string' && e.answer.hash === digest(e.answer.text) && !deliveryIssue(e));
}

export function breachOf(record) {
  if (record.breach) return record.breach;
  for (const step of record.steps) {
    const disputed = step.execution.attempts?.find(a => a.dispute);
    if (disputed) return { attempt: disputed.id, reason: 'Inconsistent pilot charge' };
    const { answer } = step.execution;
    if (answer && (typeof answer.text !== 'string' || answer.hash !== digest(answer.text))) {
      return { attempt: answer.attempt, reason: 'Changed stage evidence' };
    }
    const issue = deliveryIssue(step.execution);
    if (issue) return issue;
  }
  return null;
}
