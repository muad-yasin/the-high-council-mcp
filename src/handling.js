// An invoking session is a stage recipient, never a provider. Only these
// assignments of the controlled Standard method have that interpretation.
import { isDeepStrictEqual as same } from 'node:util';
import { digest } from './route-store.js';

// A control-flow pause carries an identity, never the material to show.
// The MCP reader revalidates the live assignment before every transfer.
export const sessionPin = step => digest([step.request, step.decision, step.execution.prompt,
  step.execution.frame, step.execution.epoch, step.execution.channel]);
export class SessionPending extends Error {
  constructor(step) {
    super('Awaiting the invoking session');
    this.controlFlow = true;
    this.stage = step.request.choice.stage;
    this.pin = sessionPin(step);
  }
}

export const SESSION = 'invoking-mcp/1';
export const CONTROLLED = 'controlled-3';
const roles = new Map([
  ['creative-core', 'core'], ['creative-reading', 'interpretation'],
  ['creative-outline', 'outline'], ['build', 'writer'],
  ['revise-1', 'review'], ['build-check-1', 'review'], ['build-check-2', 'review'],
  ['dispute', 'review'], ['handoff', 'delivery'],
]);

export function sessionChoice(c) {
  const role = roles.get(c?.stage);
  const a = c?.cost;
  return !!role && c.actor === 'editor' && c.purpose === role && c.frame?.role === role
    && c.frame.participant === false && same(c.recipients, ['editor']) && same(c.channels, ['mcp'])
    && a?.mode === SESSION && a.kind === role && a.protected === true && a.attempts === 0
    && a.depth === 1 && !Object.hasOwn(a,'tariff') && c.bound === 0
    && same(a.seat, { provider: 'external', model: 'session', host: 'invoking-mcp',
      effort: 'high', retention: 'none', tools: [] });
}

export function sessionStep(route, step) {
  const c = step?.request?.choice;
  if (route?.creative?.rehearsal !== CONTROLLED || !sessionChoice(c)) return false;
  const id = c.stage.replace(/^creative-/, '');
  const spec = route.decisions.find(d => d.id === id);
  return step.request.id === id && !!spec && same(spec.choices, [c]);
}

// The signed witnesses are rechecked with the enrolled monitor by
// checkHistory. Pure readers can additionally detect a torn local join.
export function completedSession(step) {
  const e = step?.execution;
  const h = e?.handling;
  const a = e?.answer;
  return !!(h && a && sessionChoice(step.request.choice) && !e.conflict && e.channel === 'mcp'
    && !e.issued && !e.attempts.length && !a.attempt && a.via === 'mcp'
    && a.actor === 'editor' && a.purpose === step.request.choice.purpose
    && h.packet === step.decision.packet.hash && h.packet === e.promptHash
    && typeof a.text === 'string' && a.hash === digest(a.text)
    && h.accepted?.body?.challenge?.answer === a.hash && h.id === h.accepted.body.challenge.id
    && h.id === h.opened?.body?.challenge?.id && h.id === a.handoff);
}

export function sessionSummary(record) {
  const steps = record.steps.filter(s => sessionStep(record.route, s));
  const rows = steps.map(s => {
    const h = s.execution.handling;
    const opened = h?.opened?.body.now ?? null;
    const closed = h?.accepted?.body.now ?? null;
    return { stage: s.request.choice.stage, received: completedSession(s),
      opened, closed, elapsedMs: closed == null || opened == null ? null : closed - opened,
      interruptions: h?.resumptions?.length ?? 0 };
  });
  return { mode: SESSION, stages: rows, issued: rows.filter(r => r.opened != null).length,
    completed: rows.filter(r => r.received).length,
    elapsedMs: rows.reduce((v,r) => v + (r.elapsedMs ?? 0),0),
    interruptions: rows.reduce((v,r) => v + r.interruptions,0), subscriptionUsage: null };
}
