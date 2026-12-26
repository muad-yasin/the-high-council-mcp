// `council --dry-run --json`: the dry run as data, for a program that has to show a price and a
// missing-key list before anything is paid (the local web UI, an agent, a script). The human
// printout in cli.js stays as it was; this is the same numbers plus what that text never said:
// which seat lacks which key.
//
// Pure: it reads the environment only through providers.keyFor (presence, never the value) and
// prices with cost.js's estimateChainRows, the function the human printout and `council doctor`
// already use. No network call, no file written, nothing spent.
import { roundLimitsOf } from './overseer-rounds.js';
import { estimateChainRows, previewOfLadder, priceTableAge, expiredPriceRows, DEFAULT_ESTIMATE } from './cost.js';
import { everySeatSlotsOf, labOf } from './chain.js';
import { unpricedSeats } from './unpriced.js';
import { keyFor, envKeyName, isKeyOptional } from './providers.js';
import { callCeilingOf, routeCeilingOf } from './call-ceiling.js';
import { digest, requireRoute as need } from './route-store.js';
import { candidateRun } from './run-revision.js';
import { checkRoute, checkPin, checkAuthority } from './route-decision.js';
import { balances, routeQuote, units } from './route-cost.js';

export const DRY_RUN_SCHEMA_VERSION = 1;

// Internal only. Bind the exact inputs, even when the ordinary forecast does
// not move because the task fits inside its assumed prompt size.
export function planningScope(config, { task, criteria, evidence }) {
  need(typeof task === 'string' && Array.isArray(criteria) && Array.isArray(evidence), 'Incomplete scope');
  return { scope: digest([config, task, criteria, evidence]), engineering: digest(config) };
}

export function previewRoute(config, inputs, route, context) {
  need(candidateRun(context.runRevision), 'Unsupported preview');
  const pin = planningScope(config, inputs);
  need(route.engineering === pin.engineering && route.scope === pin.scope, 'Changed scope');
  const now = context.now?.() ?? Date.now();
  const ordinary = dryRunReport(config, { taskChars: inputs.task.length, now });
  const quote = routeQuote(route);
  const ceiling = routeCeilingOf(ordinary.callCeiling, quote, config.seats?.proposers?.length ?? 0);
  const reasons = [...quote.unknown];
  const add = reason => { if (!reasons.includes(reason)) reasons.push(reason); };
  let limits = null;
  try {
    checkRoute(route);
    checkPin(route, context);
    const grant = route.funding;
    need(grant && grant.members.length === 1, 'Shared grant needs sibling balances');
    limits = balances([{ route, steps: [] }]);
    if (limits.some(l => l.pathShortfall || l.callShortfall || !l.concurrent || !l.cap)) add('Insufficient grant');
    if (!units(now) || now < grant.from || now + quote.duration > grant.until) add('Time window');
    for (const { choices } of route.decisions) for (const c of choices) {
      const t = c.cost.tariff;
      if (c.cost.depth > grant.depth) add('Depth limit');
      if (t.asOf > now || t.until < now + quote.duration) add('Price window');
      if (c.cost.seat.provider !== 'mock') add('No audited adapter');
      for (const channel of c.channels) checkAuthority(route, context, c, channel);
    }
  } catch (e) {
    if (!e.reason) throw e;
    add(e.reason);
  }
  return { quote, ceiling, limits, reasons, taskChars: inputs.task.length, estimate: ordinary.estimate,
    taskWithinAssumption: ordinary.estimate.worstCaseWithTaskUsd === null,
    // These are estimates for the ordinary configuration only. No observation
    // of the route, including a complete preview, grants authority to send.
    pricedGraphOnly: true, additionalReview: null, dispatchAuthorized: false };
}


/** What a seat's provider needs before it can be called. The key's value is never read out. */
export function seatKeyStatus(provider) {
  if (provider === 'mock' || provider === 'external') return { envVar: null, keyRequired: false, status: 'not_needed' };
  let envVar;
  try { envVar = envKeyName(provider); } catch { return { envVar: null, keyRequired: false, status: 'unknown_provider' }; }
  if (isKeyOptional(provider)) return { envVar, keyRequired: false, status: 'not_needed' };
  return { envVar, keyRequired: true, status: keyFor(provider) ? 'ok' : 'missing_key' };
}

const sum = rows => rows.reduce((t, r) => ({ input: t.input + r.input, output: t.output + r.output, usd: t.usd + r.usd }), { input: 0, output: 0, usd: 0 });

/**
 * `config` is the chain as the run would see it (after --rounds and single-vendor resolution).
 * `taskChars` is the task file's length, or null when no --task was given. `history` is
 * forecastCost()'s answer for this chain on this machine, or null.
 */
export function dryRunReport(config, { fromRun = false, taskChars = null, history = null, defaultCapUsd = null, now = Date.now(), callReading = 'per_round', typedReads = null } = {}) {
  const rows = estimateChainRows(config, { fromRun, typedReads });
  const worst = sum(rows);
  // 0.8.2 item 8c: the same planned calls at their whole output allowance (see estimateChainRows `maximum`). `worst` is what this report has always called worstCaseUsd: it prices the TYPICAL review output.
  const maxRows = estimateChainRows(config, { fromRun, maximum: true, typedReads });
  const maximum = sum(maxRows);
  const maxByLabel = new Map(maxRows.map(r => [r.label, r])); // audit fix cnc-money F2: the two passes are joined by label, never by position
  // The cheapest way a planning run can end: the first review round finishes it. Everything before the
  // rounds (criteria, alternatives, proposals, debate, build) is paid either way.
  const floorConfigOf = cfg => (roundLimitsOf(cfg).overseer !== null ? { ...cfg, maxOverseerRounds: 1 } : { ...cfg, maxRounds: 1 });
  const floor = sum(estimateChainRows(floorConfigOf(config), { fromRun }));   // the floor never takes `typedReads`: it is the cheapest end, ONE top-layer read (floorConfigOf sets maxRounds 1), whatever number a person typed as the run's bound

  const assumedPromptTokens = config.estimate?.promptTokens ?? DEFAULT_ESTIMATE.promptTokens;
  const taskTokens = taskChars === null ? null : Math.ceil(taskChars / 4);
  const taskConfig = taskTokens !== null && taskTokens > assumedPromptTokens
    ? { ...config, estimate: { ...(config.estimate || DEFAULT_ESTIMATE), promptTokens: assumedPromptTokens + taskTokens } }
    : null;
  const withTask = taskConfig ? sum(estimateChainRows(taskConfig, { fromRun, typedReads })).usd : null;
  const maximumWithTask = taskConfig ? sum(estimateChainRows(taskConfig, { fromRun, maximum: true, typedReads })).usd : null;
  // bundle unit (19 Okt 2026): the cheapest end with the task's size too, so a tree's grant check (the child's cheapest end) is priced for the input it will really carry
  const floorWithTask = taskConfig ? sum(estimateChainRows(floorConfigOf(taskConfig), { fromRun })).usd : null;

  const seats = everySeatSlotsOf(config).map(({ role, seat }) => ({
    role, provider: seat.provider, model: seat.model, lab: labOf(seat), ...seatKeyStatus(seat.provider),
  }));
  const missingKeys = [];
  for (const s of seats) {
    if (s.status !== 'missing_key') continue;
    let entry = missingKeys.find(m => m.envVar === s.envVar);
    if (!entry) missingKeys.push(entry = { envVar: s.envVar, provider: s.provider, seats: [] });
    entry.seats.push(s.role);
  }

  const unpriced = [...new Set(rows.filter(r => !r.priced && !r.seat.startsWith('mock/') && !r.seat.startsWith('external/')).map(r => r.seat))];
  const table = priceTableAge();
  const callCeiling = callCeilingOf(config, { reading: callReading });

  return {
    schemaVersion: DRY_RUN_SCHEMA_VERSION,
    kind: 'dry-run',
    chain: config.name ?? null,
    description: config.description ?? null,
    ...(typeof config.summary === 'string' ? { summary: config.summary } : {}),
    maxRounds: roundLimitsOf(config).overseer !== null ? null : roundLimitsOf(config).passes,   // CR-4B-007: the EFFECTIVE pass cap (a chain that leaves maxRounds out runs with the default of 2, as the dry run's figures and its "Rounds:" line say)
    // round semantics (2a): present only for a chain with overseer rounds; maxRounds is then null (the ceiling is derived, never a second key)
    ...(roundLimitsOf(config).overseer !== null ? { maxOverseerRounds: roundLimitsOf(config).overseer, passCeiling: roundLimitsOf(config).passes } : {}),
    // 0.8.4 (commit 7; additive; schemaVersion stays 1): present only for a LADDER chain: the basis of the two figures, in top-layer reads (src/cost.js previewOfLadder). `upperIsAssumption`: the upper number of reads is the preview's assumption, not a number the person typed.
    ...(roundLimitsOf(config).ladder ? { previewReads: { expected: previewOfLadder(roundLimitsOf(config), false, typedReads).reads, upper: previewOfLadder(roundLimitsOf(config), true, typedReads).reads, upperIsAssumption: previewOfLadder(roundLimitsOf(config), true, typedReads).assumed, expectedClimb: previewOfLadder(roundLimitsOf(config), false, typedReads).climb, upperClimb: previewOfLadder(roundLimitsOf(config), true, typedReads).climb } } : {}),
    signoff: config.signoff || 'first',
    // 0.8.4 S11 (additive; schemaVersion stays 1): present only for a layered unanimous chain with overseer rounds and three layers (src/call-ceiling.js): the most Council CALLS its rules allow, in calls and never in money, `words` = the sentences the human dry run prints.
    ...(callCeiling ? { callCeiling } : {}),
    estimate: {
      // Every figure prices the chain's own assumed token sizes (config.estimate) at pricing.json's
      // list prices. They are estimates, not bounds: the per-run cap is the bound.
      basis: 'chain token assumptions, list prices',
      floorUsd: floor.usd,
      floorWithTaskUsd: floorWithTask,
      // worstCaseUsd keeps its name and value (readers depend on it) but is the EXPECTED figure: the chain's own assumed sizes with the typical output of a review. expectedUsd is the same number under an honest
      // name; maximumUsd is every planned call at its whole output allowance (an Anthropic seat's one retry included), the figure the spend cap can be compared with.
      worstCaseUsd: worst.usd,
      worstCaseWithTaskUsd: withTask,
      expectedUsd: worst.usd,
      expectedWithTaskUsd: withTask,
      maximumUsd: maximum.usd,
      maximumWithTaskUsd: maximumWithTask,
      inputTokens: worst.input,
      outputTokens: worst.output,
      history: history && history.runsUsed ? { runs: history.runsUsed, days: history.days, lowUsd: history.low, highUsd: history.high, meanUsd: history.mean, ...(history.partial ? { partial: true } : {}) } : null,
    },
    task: taskTokens === null ? null : { tokens: taskTokens, assumedPromptTokens, largerThanAssumed: taskTokens > assumedPromptTokens },
    // Finite numbers only (FX-3): a NaN or null worst case must never read as "under the cap".
    cap: {
      defaultUsd: defaultCapUsd,
      worstCaseAboveDefault: defaultCapUsd !== null && (Number.isFinite(withTask) ? withTask : worst.usd) > defaultCapUsd,
      maximumAboveDefault: defaultCapUsd !== null && (Number.isFinite(maximumWithTask) ? maximumWithTask : maximum.usd) > defaultCapUsd,
      // 0.8.2 item 8a: under a cap, a run on a chain with an unpriced seat is refused at its start (exit 5); `unpriced` lists the seats. --max-usd none is the way out besides adding a price row.
      unpricedSeatsRefused: defaultCapUsd !== null && unpricedSeats(config).length > 0, // every seat slot, not only the planned rows: an unpriced seat of a stage that is switched off is refused too
    },
    rows: rows.map(r => ({ label: r.label, seat: r.seat, inputTokens: r.input, outputTokens: r.output, usd: r.usd, priced: r.priced, maximumOutputTokens: maxByLabel.get(r.label)?.output ?? null, maximumUsd: maxByLabel.get(r.label)?.usd ?? null, ...(r.times ? { times: r.times, maximumTimes: maxByLabel.get(r.label)?.times ?? null } : {}) })),
    seats,
    missingKeys,
    canRun: missingKeys.length === 0,
    unpriced,
    // expired (0.8.1 M7, additive): price rows past their `expires` date or with an unreadable one; the text dry run warns on each.
    priceTable: { asOf: table.asOf, ageDays: table.days, stale: table.stale, expired: expiredPriceRows(now) },
  };
}
