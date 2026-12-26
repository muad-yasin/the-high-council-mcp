// Private references for the controlled run. Preserve the actual writer return,
// panel inputs, reviewed draft and delivered file as distinct pieces of evidence.
import { digest, requireRoute as need, updateRoute } from './route-store.js';
import { checkPin, stepOf } from './route-decision.js';
import { routeAccounting } from './route-budget.js';
import { textSha256 } from './text-labels.js';
import { sealed } from './run-state.js';
import { promptSha256Of } from './cache-integrity.js';
import { rowCriterionIndex } from './criteria-ledger.js';

const results = new WeakMap();
const reports = new WeakMap();

export function rememberDraft(dir, context, pass, text) {
  updateRoute(dir, context, record => {
    checkPin(record.route, context);
    need(!record.cancelled && !record.paused && typeof text === 'string', 'Stopped review');
    const drafts = record.drafts ??= [];
    const row = { pass, sha256: textSha256(text), text };
    const prior = drafts.find(r => r.pass === pass);
    if (prior) need(prior.sha256 === row.sha256 && prior.text === text, 'Different draft on replay');
    else {
      need(pass === drafts.length + 1 && !record.source, 'Out of order review');
      // Record what actually existed at entry. Later comments, including
      // those seen during replay, cannot explain an earlier revision.
      row.received = record.steps.filter(sealed).map(s => [s.request.id, s.execution.answer.hash]);
      drafts.push(row);
    }
  });
}

// Keep exact offsets of literal text in what was sent. Failure to locate a
// complete line is not evidence that the reviewer read it, or ignored it.
function spans(text, user) {
  const full = user.indexOf(text);
  if (full !== -1) return [[0, text.length, full]];
  const rows = [];
  for (const match of text.matchAll(/[^\n]+/g)) {
    const line = match[0];
    if (line.trim().length < 16 || text.indexOf(line) !== text.lastIndexOf(line)) continue;
    const at = user.indexOf(line);
    if (at !== -1 && at === user.lastIndexOf(line)) rows.push([match.index, match.index + line.length, at]);
  }
  return rows;
}

export function examined(record) {
  const drafts = record.drafts ?? [];
  const reads = [];
  for (const d of drafts) {
    need(d.sha256 === textSha256(d.text), 'Damaged draft');
    const panels = record.steps.filter(s => s.request.id.startsWith('panel-' + d.pass + '-'));
    for (const [index, step] of panels.entries()) {
      const { prompt, attempts } = step.execution;
      const attempt = attempts.at(-1);
      const packet = promptSha256Of(prompt.system, prompt.user);
      need(packet === step.decision.packet.hash && (!attempt || attempt.packet === packet), 'Changed review packet');
      const sent = attempt?.exposure === 'delivered';
      reads.push({ pass: d.pass, reader: index + 1, packet, exposure: attempt?.exposure ?? null,
        returned: sealed(step), shown: sent ? spans(d.text, prompt.user) : [] });
    }
  }
  return reads;
}

export function reviewPair(record, signed) {
  const { route, drafts = [] } = record;
  const ref = id => {
    const turn = stepOf(record, id);
    return sealed(turn) ? turn.execution.answer.hash : null;
  };
  const views = examined(record);
  const last = drafts.findLast(d => views.some(v => v.pass === d.pass && v.exposure === 'delivered'));
  const covered = last && last.sha256 === signed?.sha256 && signed.round === last.pass;
  return { version: record.revision, run: route.run, method: route.method, route: digest(route),
    accounting: routeAccounting(record), evidence: route.creative.brief, core: ref('core'), s24: ref('s24'),
    ...(route.creative.flash?.earlier && { s12: ref(route.creative.flash.earlier) }), writer: ref('build'),
    entry: drafts[0]?.sha256 ?? null, lastExamined: last?.sha256 ?? null,
    exit: covered ? last.sha256 : null, signed: !!(covered && signed.signed_off),
    passes: drafts.map(({ pass, sha256 }) => ({ pass, sha256 })), views };
}

// Only a result that actually returned from the controlled review can
// originate a delivery. There is deliberately no command-line opt-in.
export function finishedResult(record, result, readings = new Map()) {
  const pair = reviewPair(record, result.signedText);
  // Only the packet actually parsed by the judge loop may supply a row.
  // Never recover one by picking a JSON block from an archived answer.
  const tables = [];
  for (const step of record.steps) {
    const stage = step.request.choice.stage;
    const vote = readings.get(stage);
    if (!vote) continue;
    const { pass, answer, identity, criteria, rows } = vote;
    const draft = record.drafts.find(d => d.pass === pass);
    need(draft && stage.startsWith('panel-' + pass + '-') && sealed(step)
      && answer === step.execution.answer.hash && answer === digest(step.execution.answer.text)
      && digest(criteria) === digest(result.criteria), 'Changed review evidence');
    const map = rowCriterionIndex({ criteria: rows }, criteria);
    tables.push({ run: pair.run, revision: pair.version, stage, pass, draft: draft.sha256,
      prompt: step.decision.packet.hash, answer, identity,
      rows: rows.map(original => {
        const at = map.get(original);
        return { id: at === undefined ? null : 'C' + (at + 1),
          requirement: at === undefined ? null : criteria[at], original };
      }) });
  }
  need(tables.length === readings.size, 'Missing review evidence');
  results.set(result, { pair, hash: digest(result), tables });
  return result;
}

export function recordReport(result, report, config) {
  const saved = results.get(result);
  if (!saved) return report;
  need(saved.hash === digest(result) && saved.pair.run === report.runId, 'Changed review result');
  report.design_record = { ...saved.pair, criteria: report.criteria_sha256,
    body: report.delivered_text?.body_sha256, ending: report.ending_word, record: 'owner-delivery' };
  reports.set(report, { result: saved.hash, hash: digest(report), config: digest(config) });
  return report;
}

export function verifyResult(record, result, report) {
  const saved = reports.get(report);
  need(saved && saved.config === record.route.engineering && saved.result === digest(result)
    && saved.hash === digest(report) && digest(reviewPair(record, result.signedText)) === digest(results.get(result)?.pair)
    && report.design_record.route === digest(record.route) && report.design_record.run === record.route.run
    && textSha256(result.deliverable) === report.delivered_text?.sha256, 'Unverified review result');
  return structuredClone(results.get(result).tables);
}
