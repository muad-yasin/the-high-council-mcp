// Inactive development profile. The resolver can inspect the shipped
// roster. Execution requires the internal revision and all-local test seats.
import { isDeepStrictEqual as same } from 'node:util';
import { candidateRun } from './run-revision.js';
import { lintChain } from './chain-lint.js';
import { EXCHANGE_ROUNDS, LAYER_ONE_EXCHANGE_ROUNDS } from './layer-debate.js';
import { isOfflineMockChain, infeasibleCriteria, metaCriteria } from './chain.js';
import { normaliseCriteria } from './criteria-kinds.js';
import { criterionConflict, criterionIndexOf, hasCriterionMarker } from './criteria-ledger.js';
import { requireRoute as need, digest } from './route-store.js';
import { secretShapesIn } from './outbound-scan.js';
import { planningScope, previewRoute } from './dry-run.js';
import { pricedChoice } from './route-cost.js';
import { checkRecordAccess, pinRoute } from './route-decision.js';
import { descent, METHOD } from './creative-method.js';
import { reunions, FULL } from './reunions.js';
import { withWindow, checkWindow } from './creative-window.js';
import { flashPlan, inspectFlash, pinFlash } from './flash-method.js';
import { FABRICATED, checkFixture, handler, participant as localSeat } from './flash-rehearsal.js';
import { reviewAllowance } from './flash-review.js';
import { PILOT, EDITION, pilotSeat, checkPilotSeat } from './pilot-terms.js';

const named = s => typeof s === 'string' && s.trim() !== '';
const handlerSlots = ['builder', 'skeleton', 'reviser', 'handoff', 'decider'];
export function inspectCouncil(config, compact = false, rehearsal = null) {
  const { seats } = config;
  const { critics, proposers } = seats;
  if (compact) inspectFlash(config, rehearsal===FABRICATED
    ? s=>same(s,{...localSeat(s.lab),layer:s.layer}) : rehearsal === PILOT
      ? s => same(s, { ...pilotSeat(s.lab), layer: s.layer }) : null);
  else {
    need(critics?.length === 12 && new Set(critics.map(s => s.lab)).size === critics.length
      && critics.every(s => named(s.lab) && named(s.model) && Number.isSafeInteger(s.maxTokens) && s.maxTokens > 0)
      && [5, 5, 2].every((n, i) => critics.filter(s => s.layer === i + 1).length === n), 'Incomplete layers');
    const top = critics.filter(s => s.layer === 3);
    for (const [lab, provider, model] of [['gpt6.2-astra', 'openrouter', 'openai/gpt-6.2-astra'],
      ['fable5.2', 'anthropic', 'claude-fable-5-2']]) {
      need(top.some(s => s.lab === lab && (s.provider === 'mock' || (s.provider === provider && s.model === model))),
        'Missing overseer');
    }
    need(proposers?.length === 3 && new Set(proposers.map(s => s.lab)).size === 3
      && ['opus5.5', 'deepseek-v4.1-flash', 'gpt6.2-sol'].every(lab => proposers.some(p => p.lab === lab))
      && proposers.every(p => critics.some(c => c.lab === p.lab && c.provider === p.provider && c.model === p.model)),
      'Changed return roster');
  }
  need(handlerSlots.every(k => seats[k]?.provider === seats.builder?.provider && seats[k]?.model === seats.builder?.model)
    && ['external', 'mock'].includes(seats.builder?.provider), 'Missing handler');
  need(config.proposals && config.debate && config.handoff && config.judging === 'all-roles'
    && config.signoff === 'unanimous' && config.signoff_table?.required && config.ladder
    && config.decisions?.enabled && config.answer_back?.enabled && config.dispute?.enabled
    && !config.descending && !config.preflight && !config.questions && !config.alternatives?.enabled
    && !config.deep_dive?.enabled && !config.ambiguity_union?.enabled && !config.transport, 'Unsupported engineering path');
  need(!lintChain(config).length, 'Chain lint');
  return { critics: critics.map(s => s.lab), returns: proposers.map(p => p.lab) };
}

export function checkCore(criteria, config) {
  // A list owns its IDs. Never let a label masquerade as an approved
  // sentence, or sign a value coerced or shortened by the legacy reader.
  need(Array.isArray(criteria) && criteria.every(item => {
    if (typeof item === 'string') return named(item);
    const text = item?.criterion ?? item?.text;
    return named(text) && text.trim().length <= 2000 &&
      (item.text === undefined || item.text === text) && (item.criterion === undefined || item.criterion === text) &&
      (item.check === undefined || typeof item.check === 'string' && item.check.trim().length <= 500);
  }), 'Unusable criteria');
  const { texts } = normaliseCriteria(criteria);
  need(texts.length && texts.length === criteria.length && !metaCriteria(texts, { shapeOnly: true }).length
    && new Set(texts.map(s => s.trim().toLowerCase())).size === texts.length
    && texts.every((text, i) => !/^(?:C|Criterion )\d+(?:$|[ .:)])/i.test(text.trim())
      && !hasCriterionMarker(text) && criterionIndexOf(text, texts) === i && !criterionConflict(text, text, i + 1))
    && !infeasibleCriteria(texts, config).length, 'Unusable criteria');
  return texts;
}

export function checkOwnerBrief(brief, compact) {
  need(Object.keys(brief).every(k => ['task', ...(compact ? ['confirmed', 'permissions'] : ['understanding']), 'fixed', 'amendments', 'intent', 'invited',
    'conflict', 'evidence', 'criteria', 'handler', 'draft'].includes(k)), 'Unapproved brief field');
  need(named(brief.task) && (compact || named(brief.understanding)) && Array.isArray(brief.evidence)
    && Array.isArray(brief.fixed) && brief.fixed.every(named) && Array.isArray(brief.amendments)
    && brief.amendments.every(named) && Array.isArray(brief.criteria)
    && named(brief.handler), 'Changed brief');
  need(brief.invited === true && brief.conflict === false
    && (brief.draft === null ? brief.intent === 'plan' : named(brief.draft) && brief.intent === 'improve'),
    'Unresolved invitation');
  need(brief.evidence.every(e => named(e.id) && named(e.text) && named(e.version)
    && Object.keys(e).every(k => ['id', 'text', 'allowed', 'version'].includes(k))
    && /^[a-z0-9-]+$/.test(e.id) && e.allowed === true)
    && new Set(brief.evidence.map(e => e.id)).size === brief.evidence.length, 'Unavailable evidence');
  need(!secretShapesIn(JSON.stringify(brief), { exemptReservedHosts: true }).length, 'Unsafe brief');
}

function checkBrief(config, brief, compact) {
  checkOwnerBrief(brief, compact);
  need(same(brief.criteria, config.criteria ?? []), 'Changed brief');
  need(brief.handler === config.seats.builder.lab, 'Unresolved invitation');
  if (brief.criteria.length) checkCore(brief.criteria, config);
}

// The two tiny methods are test fixtures supplied behind the development
// capability. No registry, selector or method-defined dispatch.
function schedule(config, spec) {
  need(named(spec.seed) && named(spec.run) && named(spec.grant)
    && spec.origin === 'owner' && spec.requested === spec.approved, 'Missing route authority');
  if (spec.flash) return flashPlan(config, spec);
  if (spec.comparison) {
    need(spec.approved === 'fixture' && spec.method.id === 'fixture' && spec.method.version === '1', 'Unsupported comparison');
    return structuredClone(spec.comparison);
  }
  if (spec.approved === 'full') {
    need(same(spec.method, FULL), 'Unsupported route');
    return withWindow(reunions(config, spec), spec.window);
  }
  need(same(spec.method, METHOD) && spec.approved === 'standard' && !spec.window && !spec.reunion, 'Unsupported route');
  return descent(config, spec.seed);
}

function duties(config, plan, extras = [], fabricated = false, allowance) {
  const editor = config.seats.builder.lab;
  const carried = plan.steps.map(s => s.id);
  const steps = [...plan.steps,
    { id: 'outline', role: 'outline', actor: editor, after: plan.last, read: carried },
    { id: 'build', role: 'writer', actor: editor, after: ['outline'], read: [...carried, 'outline'], label: 'build' }];
  if (fabricated) return reviewAllowance(config, steps, allowance);
  // A first-pass exchange happens inside its own layer. Authorize the
  // actual dependencies before the next panel. Siblings in a batch
  // cannot see each other's returns, even if a sibling finishes early.
  const inside = e => /^(ldebate|lreply)-1-/.test(e.label);
  const exchange = extras.filter(inside);
  let after = ['build'];
  for (const layer of [1, 2, 3]) {
    const next = [];
    for (const { lab } of config.seats.critics.filter(s => s.layer === layer)) {
      const label = 'panel-1-' + lab;
      steps.push({ id: label, label, actor: lab, role: 'review',
        read: layer === 1 ? ['core', 'build'] : ['core', 'build', ...after], after });
      next.push(label);
    }
    after = next;
    const labs = config.seats.critics.filter(s => s.layer === layer).map(s => s.lab);
    const limit = layer === 1 ? LAYER_ONE_EXCHANGE_ROUNDS : EXCHANGE_ROUNDS;
    for (let round = 1; round <= limit; round++) {
      const prefix = round === 1 ? '1-' : '1-x' + round + '-';
      for (const kind of ['ldebate-', 'lreply-']) {
        const batch = [];
        for (const actor of labs) {
          const label = kind + prefix + actor;
          if (!exchange.some(e => e.actor === actor && e.label === label)) continue;
          steps.push({ id: label, label, actor, role: 'review', read: ['core', 'build', ...after], after });
          batch.push(label);
        }
        if (batch.length) after = batch;
      }
    }
  }
  need(steps.filter(s => inside(s)).length === exchange.length, 'Invalid exchange assignment');
  for (const extra of extras.filter(e => !inside(e))) {
    need(named(extra.label) && /^(panel|revise|ldebate|lreply|return|rule|dispute|final-read)-/.test(extra.label),
      'Unsupported review extension');
    if (extra.label.startsWith('return-')) need(config.seats.proposers.some(p =>
      extra.actor === p.lab && extra.label.endsWith('-' + p.lab)), 'Changed return roster');
    steps.push({ id: extra.label, label: extra.label, actor: extra.actor, role: 'review',
      read: ['core', 'build', ...after], after });
    after = [extra.label];
  }
  steps.push({ id: 'handoff', label: 'handoff', role: 'delivery', actor: editor, read: ['core', 'build', ...after], after });
  return steps;
}

// A future turn's version denotes a single-assignment slot. The packet
// also binds the exact accepted answer hashes once they exist.
export function planCreative(config, brief, spec) {
  need(candidateRun(spec.runRevision), 'Missing route capability');
  const pilot = spec.rehearsal === PILOT;
  const fabricated = spec.rehearsal === FABRICATED || pilot;
  if (pilot) need(spec.approved === 'standard' && spec.engineeringAllowance === 2
    && spec.flash?.protected === 'b', 'Unsupported pilot design');
  need(spec.rehearsal===undefined || (fabricated && spec.flash && !spec.review && !spec.window
    && handlerSlots.concat('criteria').every(k=>same(config.seats[k],pilot ? pilotSeat('editor') : handler))
    && !config.prompt_cache && !config.seat_personas), 'Invalid rehearsal');
  const { engineeringAllowance } = spec;
  need(engineeringAllowance === undefined || (fabricated && engineeringAllowance === 2
    && /^v2-[a-z0-9]/.test(spec.flash.pair)), 'Invalid engineering allowance');
  const panel = inspectCouncil(config, !!spec.flash, spec.rehearsal);
  const editor = config.seats.builder.lab;
  need((fabricated || isOfflineMockChain(config)) && named(editor) && !panel.critics.includes(editor)
    && handlerSlots.every(k => config.seats[k].lab === editor), 'Unsupported transport');
  checkBrief(config, brief, !!spec.flash);
  const plan = schedule(config, spec);
  const { run, seed, method, grant, requested, approved, origin, words } = spec;
  need(words?.rulings && digest(words.rulings) === '7ad898ecb885b04673ff42b9a7aa7380ba1abb92fb5216f3b69c9a690d3df793',
    'Unapproved ruling language');
  need(words.binding && digest(words.binding) === '05342987c5953a3aedeee2ca818b4fa0ebd40755afa030f2f02b3aec12d8ac60',
    'Unapproved criterion language');
  const { scope, engineering } = planningScope(config, brief);
  const common = [{ id: 'brief', version: digest(brief) },
    ...brief.evidence.map(e => ({ id: 'source-' + e.id, version: e.version }))];
  const known = new Map(), ancestry = new Map();
  const program = duties(config, plan, spec.review, fabricated, engineeringAllowance);
  const decisions = program.map(({ id, role, actor, read, after, participant = false, label, detail, conditional }) => {
    const seat = actor === editor ? config.seats.builder : config.seats.critics.find(s => s.lab === actor);
    need(seat && (!participant || actor !== editor) && !known.has(id) && new Set(read).size === read.length
      && read.every(k => known.has(k)) && after.every(k => known.has(k)), 'Invalid assignment');
    // Require derivative disclosure permission as well as a direct grant.
    // A summary cannot grant access to evidence its recipient may not see.
    const lineage = [...new Set(read.flatMap(k => [k, ...ancestry.get(k)]))];
    ancestry.set(id, lineage);
    const inputs = [...common, ...lineage.map(k => known.get(k))];
    known.set(id, { id, version: digest([run, scope, seed, method, id]) });
    // Last required read of the funded draft by each overseer. The normal
    // panel may discharge this duty. Do not invent a separate stage.
    const lastRead = role === 'review' && seat.layer === 3 && /^(panel|final-read)-/.test(label)
      && !program.slice(program.findIndex(s => s.id === id) + 1)
        .some(s => s.actor === actor && /^(panel|final-read)-/.test(s.label));
    const optional = role === 'collaboration';
    const kind = optional ? 'optional' : participant ? 'creative' : lastRead ? 'final-read' : role;
    const cost = spec.price({ id, role, actor, kind, seat: structuredClone(seat) });
    need(cost?.kind === kind && cost.protected === !optional && cost.attempts === (pilot && actor === editor ? 0 : 1)
      && cost.output === seat.maxTokens
      && Number.isSafeInteger(spec.windows[actor]) && cost.input + cost.output <= spec.windows[actor], 'Uncovered work');
    if (pilot) checkPilotSeat(seat, cost);
    else if (fabricated) checkFixture(seat,cost);
    else need(cost.seat?.provider === 'mock' && cost.seat.host === 'local' && !cost.seat.tools.length
      && cost.seat.retention === 'none' && cost.seat.model === seat.model && cost.seat.effort === 'high', 'Uncovered work');
    const system = !label || role === 'writer' ? words?.[role] : null;
    need(named(system) || (label && role !== 'writer' && system === null), 'Missing invitation');
    const frame = { role, participant, read, system: digest(system), prepared: system !== null, ...(detail && { detail }) };
    const choice = pricedChoice({ branch: 'assigned', stage: label ?? 'creative-' + id, purpose: role,
      actor, recipients: [actor], inputs, channels: ['mcp'], stop: 'one response', frame }, cost);
    return { id, after, choices: [choice], ...((optional || (fabricated && conditional)) && { optional:true }) };
  });
  const funding = spec.funding(structuredClone(decisions));
  const creative = { requested, approved, origin, answers: plan.origin, brief: digest(brief),
    ...(spec.flash && { flash: pinFlash(brief, plan.flash) }),
    ...(fabricated && { rehearsal: pilot ? EDITION : 'local-only-1' }),
    ...(engineeringAllowance && { engineeringAllowance }),
    ...(plan.reunion && { reunion: plan.reunion }), ...(plan.window && { window: plan.window }),
    returns: panel.returns, windows: spec.windows, words: digest(words), version: spec.runRevision.version };
  const route = structuredClone({ run, seed, method, grant, scope, engineering, roster: [...panel.critics, editor],
    creative, decisions, funding });
  checkWindow(route);
  return route;
}

export function proposalIdentity(config, brief, spec, context) {
  const grant = context.refresh?.() ?? context.authority;
  return { method: context.supported, version: context.runRevision?.version, seed: spec.seed,
    ...planningScope(config, brief), grant: grant?.grant, revoked: !!grant?.revoked,
    words: digest(spec.words), brief: digest(brief), approved: grant?.approvedRoute,
    // A serialized identity cannot stand in for a live permission check.
    checkAccess: record => checkRecordAccess(record, context) };
}

export function startCreative(dir, context, config, brief, spec) {
  const route = planCreative(config, brief, spec);
  need(context.startAllowed?.(digest(route)) === true, 'New starts disabled');
  const preview = previewRoute(config, brief, route, context);
  need(!preview.reasons.length, preview.reasons[0]);
  pinRoute(dir, context, route);
  return preview;
}
