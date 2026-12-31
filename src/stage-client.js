// A controlled reader for one already issued, local external pause. No
// runner, key lookup, general run browser, or automatic follow-up call.
import { AsyncLocalStorage } from 'node:async_hooks';
import { basename, resolve } from 'node:path';
import { candidateSession } from './candidate-session.js';
import { digest, readRoute, requireRoute as need } from './route-store.js';
import { usableAnswer } from './route-decision.js';
import { receiveStage, assignedStep } from './stage-receipt.js';
import { renderPausedStage } from './stage-instructions.js';
import { submitStageAnswer } from './stage-submission.js';
import { repairReply } from './repair-reply.js';
import { pilotClient } from './pilot-client.js';

const local = new AsyncLocalStorage();
export const currentStageSession = () => local.getStore();

// Opt in only through a verified private operator context. No string
// switch, stored ticket, MCP option or environment variable enables this.
export async function withInvokingStage(entry, job) {
  const client = pilotClient(entry);
  return local.run(client,job);
}

export function withCandidateStage(path, job) {
  const dir = resolve(path);
  const { current, context } = candidateSession(dir, 'stage');
  const offer = structuredClone(current().offer);
  const { label, ticket, actor, purpose, fingerprint, channel } = offer;
  need(['file','mcp'].includes(channel), 'Unavailable stage');
  Object.assign(context, { actor, purpose, ticket, fingerprint, assigned: () => {
    const access = current();
    need(digest(access.offer) === digest(offer), 'Changed assignment');
    return access;
  } });

  function check(run, stage, route) {
    need(basename(dir) === run && label === stage && channel === route, 'Wrong stage');
    const record = readRoute(dir);
    const step = assignedStep(record, context, stage);
    return { record, step };
  }
  function status(run, stage = label) {
    const { record, step } = check(run, stage, channel);
    const accepted = usableAnswer(record, step.execution);
    return { run, stage, channel, accepted, hash: accepted ? step.execution.answer.hash : null };
  }
  function view(run, stage, paging) {
    const { record, step } = check(run, stage, 'mcp');
    need(!step.execution.answer && !record.paused, 'Stage closed');
    return renderPausedStage(dir, context, stage, current().layout.directions, paging);
  }
  const client = {
    channel, layout: current().layout, repair: offer.repair === true,
    status, view,
    submit({ run, stage, content }) {
      check(run, stage, 'mcp');
      const { outcome } = submitStageAnswer(dir, stage, content, { stageContext: context });
      return { outcome, ...status(run, stage) };
    },
    mend({ run, stage, text, restore_rows, ids, decline }) {
      check(run, stage, 'mcp');
      const result = repairReply(dir, stage, { text, restoreRows: restore_rows, ids, decline, stageContext: context });
      need(result.outcome, 'Repair refused');
      return { outcome: result.outcome, ...status(run, stage) };
    },
    resume(argv) {
      need(argv.length === 2 && argv[0] === '--resume' && resolve(argv[1]) === dir, 'Wrong resume');
      const run = basename(dir);
      check(run, label, 'file');
      receiveStage(dir, context, label);
      const result = status(run);
      if (result.accepted) return result;
      return { ...result, ...renderPausedStage(dir, context, label, current().layout.directions) };
    },
  };
  return local.run(client, job);
}
