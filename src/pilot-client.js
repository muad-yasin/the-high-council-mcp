// Same external-prompt and submit flow as a managed MCP stage. The
// invoking session can operate exactly one authorized Standard member.
// The server, never a tool argument, owns the route and the ticket.
import { digest, readRoute, requireRoute as need } from './route-store.js';
import { sessionPin, sessionStep, completedSession, SessionPending } from './handling.js';
import { byStage, checkPin, checkRecordAccess, remainingWork } from './route-decision.js';
import { checkPilotFolder, checkSessionAccess } from './pilot-control.js';
import { stageRequest } from './stage-receipt.js';
import { renderPausedStage } from './stage-instructions.js';
import { submitStageAnswer } from './stage-submission.js';
import { runPilotMember } from './pilot-package.js';
import { SESSION_LAYOUT } from './pilot-terms.js';
import { measureReading } from './pilot-prompt.js';

export function pilotClient(entry) {
  const { dir, context, route } = entry;
  const { run } = route;
  const layout = Object.freeze(structuredClone(entry.layout));
  const tickets = new Map();
  let active, advancing = false, delivered;
  function access(id) {
    need(id === run && digest(layout) === SESSION_LAYOUT && !route.solo, 'Wrong operator or member');
    checkPilotFolder(route,dir);
    checkSessionAccess(route);
    const record = readRoute(dir);
    need(record && digest(record.route) === digest(route) && !record.cancelled, 'Wrong run');
    checkRecordAccess(record,context);
    return record;
  }
  access(run);

  function status(id, stage) {
    const record = access(id);
    const step = stage && byStage(record,stage);
    if (stage) need(sessionStep(route,step), 'Wrong role');
    const pending = record.steps.find(s => sessionStep(route,s) && !s.execution.answer);
    const accepted = !!step && completedSession(step);
    const retryHash = pending?.execution.handling?.resumptions.at(-1)?.body.retryHash;
    return { run, ...(stage && { stage, accepted, hash: accepted ? step.execution.answer.hash : null }),
      complete: !!delivered && remainingWork(record).complete, paused: !!record.paused,
      waiting: pending ? [pending.request.choice.stage] : [], running: advancing,
      ...(retryHash && { retryHash, originalRequired:true }) };
  }
  function stageContext(s,pin) {
    const { actor, purpose } = s.request.choice;
    return { ...context, actor, purpose, fingerprint: s.decision.packet.fingerprint, sessionPin: pin };
  }
  function view(id, stage, paging) {
    const record = access(id);
    const s = byStage(record,stage);
    need(!advancing && active?.stage === stage && sessionStep(route,s) && active.pin === sessionPin(s)
      && !s.execution.answer, 'No assigned stage');
    const measured = measureReading(run,layout,s.request.choice,s.execution.prompt,paging);
    const page = renderPausedStage(dir,stageContext(s,active.pin),stage,() => layout.directions,paging);
    const { ticket, ...visible } = page;
    need(digest({ run,...visible }) === digest(measured.page), 'Changed session rendering');
    const prior = tickets.get(stage);
    const width = paging?.maxChars ?? null;
    const grant = prior && prior.width === width && prior.ticket === page.ticket ? prior
      : { width, ticket: page.ticket, pin: active.pin, parts: page.parts, read: new Set() };
    need(grant.pin === active.pin && grant.parts === page.parts, 'Changed page');
    grant.read.add(page.part);
    tickets.set(stage,grant);
    return { run, ...visible };
  }

  // The engine rebuilds the exact prompt from its sealed predecessors
  // on every restart. A pending stage on disk cannot authorize itself.
  async function resumeRun(id) {
    need(!advancing, 'Already running');
    const old = access(id);
    need(!old.paused, 'Stopped member');
    if (delivered && remainingWork(old).complete) return { ...status(id), resumed:false };
    advancing = true;
    active = null;
    try {
      try {
        delivered = await runPilotMember(entry);
      } catch (error) {
        if (!(error instanceof SessionPending)) throw error;
        const s = byStage(access(id),error.stage);
        need(sessionStep(route,s) && !s.execution.answer && sessionPin(s) === error.pin, 'Stale pause');
        if (s.execution.handling) {
          stageRequest(dir,{ ...stageContext(s,error.pin), resuming:true },error.stage);
        }
        active = { stage: error.stage, pin: error.pin };
      }
    } finally { advancing = false; }
    return { ...status(id), resumed: true };
  }

  async function submit({ run:id, stage, content }) {
    const s = byStage(access(id),stage);
    const grant = tickets.get(stage);
    need(!advancing && sessionStep(route,s) && grant && grant.pin === sessionPin(s)
      && grant.parts === grant.read.size && (s.execution.answer || active?.stage === stage),
    'No complete session reading');
    const expected = s.execution.handling?.resumptions.at(-1)?.body.retryHash;
    need(!expected || s.execution.answer || digest(content) === expected, 'Original answer required');
    const ctx = { ...stageContext(s,grant.pin), ticket:grant.ticket };
    const { outcome } = submitStageAnswer(dir,stage,content,{ stageContext:ctx });
    if (outcome !== 'accepted') return { outcome, ...status(id,stage), resumed:false };
    active = null;
    await resumeRun(id);
    return { outcome, ...status(id,stage), resumed:true };
  }

  // Only the operator's five operations are registered in the MCP server.
  // The harness retains the finished private result for later inspection.
  return { channel:'mcp', layout, status, view, submit, resumeRun, finish() {
    checkPin(route,context);
    need(delivered && status(run).complete, 'Incomplete result');
    return delivered;
  } };
}
