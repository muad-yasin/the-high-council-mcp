// An authorized editor can release passages, not a roster or the raw
// conversations. All references address the accepted version, never an inbox.
import { digest, requireRoute as need } from './route-store.js';
import { sealed, creativeState } from './run-state.js';
import { firstCoverage } from './creative-method.js';
import { secretShapesIn } from './outbound-scan.js';
import { hasControlCode, hasFormatCode } from './hidden-chars.js';
import { reviewIssues } from './review-record.js';

function prose(value) {
  need(typeof value === 'string' && value.trim() && value.length <= 4000
    && !hasControlCode(value) && !hasFormatCode(value) && !secretShapesIn(value, { exemptReservedHosts: true }).length,
  'Unsafe or missing passage');
  return value;
}

function strings(row, names) {
  return Object.fromEntries(names.map(k => [k, prose(row[k])]));
}

function readBack(record, report, plan) {
  const sources = new Map(), withdrawals = new Map();
  const bind = (id, source) => sources.set(id, { ...source, run: record.route.run });
  const ids = new Map();
  let examination = 0;
  for (const { id, choices } of record.route.decisions) {
    ids.set(id, choices[0].frame.role === 'review' ? 'review-' + (++examination) : id);
  }
  for (const step of record.steps) {
    if (!sealed(step)) continue;
    const { frame, answer } = step.execution;
    const key = ids.get(step.request.id);
    const raw = frame.rule && frame.role !== 'writer' ? JSON.parse(answer.text) : null;
    const text = raw?.text ?? answer.text;
    bind(key, { text, version: answer.hash, role: frame.role, stage: step.request.id });
    if (frame.role === 'peer' && raw.withdrawal) {
      const w = raw.withdrawal;
      const origin = record.steps.find(s => s.request.id === w.id);
      need(sealed(origin) && origin.execution.answer.actor === answer.actor
        && origin.execution.frame.role === 'development' && w.quote === sources.get(w.id)?.text
        && frame.sources.some(s => s.id === w.id && s.hash === origin.execution.answer.hash && !s.via),
      'Unverified withdrawal');
      withdrawals.set(w.id, { by: key, reason: prose(w.reason) });
    }
  }
  for (const d of record.drafts ?? []) bind('draft-' + d.pass, { version: d.sha256, text: d.text });
  bind('plan', { version: report.delivered_text.sha256, text: plan });
  return { sources, withdrawals, ids };
}

export function inspectionSources(record, report, plan) {
  const { sources } = readBack(record, report, plan);
  return Array.from(sources, ([id, { version, text }]) => ({ id, version, text }));
}

function locate(sources, ref) {
  const source = sources.get(ref?.id);
  need(source && source.run === ref.run && source.version === ref.version
    && Object.keys(ref).every(k => ['run', 'id', 'version', 'quote'].includes(k)), 'Unknown or outdated passage');
  const quote = prose(ref.quote);
  const start = source.text.indexOf(quote);
  need(start >= 0 && start === source.text.lastIndexOf(quote), 'Missing or ambiguous quotation');
  return { id: ref.id, version: ref.version, start, quote };
}

function coverage(record) {
  const stats = firstCoverage(record);
  return Object.fromEntries(Object.entries(stats).map(([k, { counts, ...view }]) => [k, view]));
}

// Never recompute historical IDs using the active process's criteria or
// collision table. The original, owner-specific invitation is authoritative.
function originalIssue(record, layer, issue) {
  if (!issue?.problem || !issue.criterion || !issue.raised_by || !issue.raised_in) return null;
  const source = record?.steps?.find(s => s.request.id === issue.raised_in);
  if (record && (!sealed(source) || source.execution.answer.actor !== issue.raised_by)) return null;
  return { pass: layer.pass, layer: layer.layer, criterion: prose(issue.criterion), problem: prose(issue.original_problem ?? issue.problem),
    version: source?.execution.answer.hash ?? digest([issue.raised_by, issue.raised_in, layer.pass,
      issue.id, issue.criterion, issue.problem]) };
}

function heard(record, report) {
  const closed = [];
  for (const layer of report.layer_debates ?? []) {
    for (const issue of layer.objections ?? []) {
      if (issue.outcome !== 'withdrawn_argued') continue;
      const reply = issue.reply;
      const original = originalIssue(record, layer, issue);
      const key = 'lreply-' + layer.pass + (reply?.round > 1 ? '-x' + reply.round : '') + '-' + issue.raised_by;
      const source = record?.steps?.find(s => s.request.id === key);
      const proven = !record || (sealed(source) && source.execution.answer.actor === issue.raised_by);
      const done = original && proven && reply?.action === 'withdraw' && reply.id === issue.id
        && layer.rounds.some(r => r.round === reply.round && r.withdrawn > 0);
      closed.push({ id: issue.id, pass: layer.pass, verified: !!done, kind: 'exchange', original,
        ...(done ? { reason: prose(reply.text), quote: reply.quote ? prose(reply.quote) : null, round: reply.round,
          version: source?.execution.answer.hash ?? digest([issue.raised_by, issue.raised_in, layer.pass, reply]) } : {}) });
    }
  }
  for (const row of report.answer_back_replies ?? []) {
    if (row.effect !== 'withdrawn') continue;
    const who = row.seat ?? row.lab;
    const prompt = report.answer_back?.find(b => b.round === row.round && (b.seat ?? b.lab) === who
      && b.objection_ids?.includes(row.id));
    const panel = record?.steps?.find(s => s.request.id === 'panel-' + row.round + '-' + who);
    let response;
    if (sealed(panel) && panel.execution.answer.actor === who) {
      try { response = JSON.parse(panel.execution.answer.text); } catch { /* no exact quoted reason */ }
    }
    const replies = Array.isArray(response?.answers) ? response.answers.filter(a => a?.id === row.id) : [];
    const reply = replies.length === 1 && replies[0];
    const candidates = (report.layer_debates ?? []).flatMap(layer => {
      if (layer.pass >= row.round || (prompt?.raised_round != null && layer.pass !== prompt.raised_round)) return [];
      return (layer.objections ?? []).filter(o => o.id === row.id && o.raised_by === who)
        .map(issue => originalIssue(record, layer, issue));
    });
    const original = candidates.length === 1 ? candidates[0] : null;
    const verified = !!(original && row.quoted && prompt && reply && typeof reply.evidence === 'string'
      && /^withdrawn[.!]*$/i.test(String(reply.status).trim()));
    closed.push({ id: row.id, pass: row.round, verified, kind: 'answer_back', original,
      ...(verified ? { reason: prose(reply.evidence), version: panel.execution.answer.hash } : {}) });
  }
  return closed;
}

// A mark records a comparison of literal evidence. An absent passage is
// insufficient to infer the reason for an omission.
function comparison(record, sources, mark) {
  const origin = locate(sources, mark.origin);
  const before = record.drafts[0], after = record.drafts.at(-1);
  const then = mark.then ? locate(sources, mark.then) : null;
  const now = mark.now ? locate(sources, mark.now) : null;
  const why = mark.why ? locate(sources, mark.why) : null;
  need((!then || then.id === 'draft-1') && (!now || now.id === 'draft-' + after.pass)
    && (!why || why.id !== origin.id), 'Wrong comparison version');
  const found = (draft, text) => draft.text.includes(text);
  const known = (d, ref) => d.received?.some(([id, hash]) =>
    id === sources.get(ref.id)?.stage && hash === ref.version);
  const during = ref => sources.get(ref.id)?.role === 'review'
    && !known(before, ref) && known(after, ref);
  // A changed string alone establishes neither improvement nor causality.
  // An assessment belongs to the cleared comparison, never to the panel.
  const assessment = mark.assessment == null ? null : strings(mark.assessment, ['effect', 'reason']);
  need(!assessment || ['improved', 'regressed'].includes(assessment.effect), 'Unknown assessment');
  let change = 'uncertain';
  if (then && now && known(before, origin)) {
    if (then.quote === now.quote) change = 'preserved';
    else if (assessment) change = assessment.effect;
  } else if (then && !now && known(before, origin) && !found(after, then.quote)) {
    if (!why) change = 'lost';
    else if (during(why)) change = 'removed';
  } else if (!then && now && !found(before, now.quote) && !found(before, origin.quote)) {
    if (during(origin)) change = 'introduced';
    else if (known(before, origin)) change = 'recovered';
  }
  return { label: prose(mark.label), origin, then, now, why, change, assessment };
}

// Several ideas may come from the same turn. Reject only a repeated
// reference or entry, never a similar observation by a different author.
function distinct(rows) {
  need(new Set(rows.map(digest)).size === rows.length, 'Duplicate entry');
  return rows;
}

function findings(sources, withdrawals, entries) {
  if (entries == null) return null;
  need(Array.isArray(entries), 'Missing curation');
  return distinct(entries.map(row => {
    const source = locate(sources, row.source), against = locate(sources, row.against);
    need(['rejected', 'deferred', 'superseded', 'unexplored'].includes(row.disposition)
      && source.id !== 'plan' && source.quote !== against.quote, 'Missing counterargument or disposition');
    return { ...strings(row, ['idea', 'benefit', 'origin', 'objection', 'dissent', 'limits', 'reopen']),
      source, against, disposition: row.disposition, withdrawn: withdrawals.get(source.id) ?? null };
  }));
}

// A paused batch is neither an ending nor a verdict. The release identifies
// this exact attempt, earlier debate and draft. A released prefix is never
// a grant to read its replacement or any of the underlying prompts.
export function exchangeRelease(record) {
  const step = record.steps.at(-1);
  const e = step?.execution;
  const attempt = e?.attempts.at(-1);
  if (!e?.exchange || !attempt || sealed(step) || e.conflict || record.source) return null;
  need(step.decision.packet.exchange === digest(e.exchange), 'Changed exchange');
  const draft = record.drafts.find(d => d.pass === e.exchange.pass);
  need(draft, 'Missing draft');
  return digest(['exchange', digest(record.route), draft.sha256, step.decision, attempt.id]);
}

export function partialProceedings(record, context) {
  const id = exchangeRelease(record);
  if (!id || context.released?.(id) !== true) return null;
  const row = record.steps.at(-1).execution.exchange;
  const { pass, layer, interrupted: { phase, round } } = row;
  need(row.rounds.length + 1 === round && row.rounds.every((r, i) => r.round === i + 1),
    'Incomplete exchange history');
  const withdrawn = heard(record, { layer_debates: [row] });
  const standing = row.objections.filter(o => o.outcome !== 'withdrawn_argued').map(o =>
    ({ id: o.id, criterion: prose(o.criterion), problem: prose(o.problem), severity: o.severity ?? null }));
  return { id, pass, layer, phase, round, completed: row.rounds.length, standing, withdrawn };
}

export function reviewObligations(report, record = null) {
  const issues = reviewIssues(report);
  return {
    open: issues.map(({ id, criterion, problem, severity, holding }) => ({
      id, criterion, problem, severity, holding: !!holding })),
    unresolved: report.signed_text?.open_objections ?? null,
    withdrawn: heard(record, report),
    suggestions: (report.review_notes?.items ?? []).map(({ id, answer }) => ({
      id, status: answer?.status ?? 'unanswered', reviewedWork: false })),
  };
}

export function proceedings(record, report, plan, release) {
  const { sources, withdrawals, ids } = readBack(record, report, plan);
  const state = creativeState(record);
  const excerpts = distinct(release.excerpts.map(ref => locate(sources, ref)));
  const turns = state.turns.map(t => {
    const id = ids.get(t.id);
    // Sources on engineering steps describe grant ancestry. Only actual
    // prepared attachments count here. Panel span evidence is kept separately.
    const prepared = !['review', 'delivery'].includes(t.role);
    const passages = prepared ? t.sources.map(s => ({ id: ids.get(s.id), version: s.hash,
      ...(s.via ? { via: s.via, excerpt: s.excerpt } : {}) })) : [];
    return { id, role: t.role, complete: t.complete, version: t.hash, pass: t.pass, omitted: t.omitted,
      exposure: t.exposure, packet: t.packet, bytes: t.bytes, passages,
      excerpts: excerpts.filter(r => r.id === id), withdrawn: withdrawals.get(id) ?? null,
      omissions: t.omissions.map(o => ({ id: ids.get(o.id), reason: o.reason })) };
  });
  const disposition = strings(release, ['recommendation', 'alternative', 'omission', 'limits', 'reason']);
  need(Object.values(disposition).every(line => plan.includes(line)), 'Unreviewed closing claim');
  need(disposition.recommendation !== disposition.alternative, 'Missing alternative');
  return {
    authority: { run: record.route.run, source: record.source.id, revision: record.revision },
    disposition, turns, coverage: coverage(record),
    comparison: release.comparison.map(m => comparison(record, sources, m)),
    objections: reviewObligations(report, record),
    discoveries: findings(sources, withdrawals, release.discoveries),
  };
}
