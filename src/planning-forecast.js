// Display only. Never feed these rows to policy, admission, live calls or settlement.
// Three completed plans (two related). Rounded mean output of
// primary reviews by exact route, excluding 18 follow-ups from 128 panel calls.
// Five observations minimum per route. The pooled 27,748 rounds to 27,700.
// No private bills, host discounts, project names or local files are needed.
import { DEFAULT_ESTIMATE, estimateChainRows, previewOfLadder } from './cost.js';
import { roundLimitsOf } from './overseer-rounds.js';
import { unpricedSeats } from './unpriced.js';

const reviewTokens = new Map([
  ['anthropic/claude-haiku-5-5', 47100],
  ['anthropic/claude-opus-5-5', 12300],
  ['openrouter/deepseek/deepseek-v4.1-flash-1017', 39100],
  ['openrouter/z-ai/glm-5.3', 26600],
  ['openrouter/openai/gpt-6-luna', 16100],
  ['openrouter/openai/gpt-6.1-sol', 9900],
  ['openrouter/minimax/minimax-m3.1-flash', 25600],
  ['openrouter/mistralai/mistral-large-4-0', 24100],
]);

// Only the ordinary three-layer planning ladder matches the sample. This is a
// whole-run scenario, never an estimate of remaining work on a resume.
export function planningForecast(config, { taskChars = null, draftChars = 0, typedReads = null } = {}) {
  if (!config?.seats) return null;
  const limits = roundLimitsOf(config);
  const ladder = limits.ladder;
  const judges = config.seats?.critics;
  if (ladder?.block !== 3 || ladder.visits !== 3 || config.signoff !== 'unanimous'
      || !Array.isArray(judges) || ![1, 2, 3].every(l => judges.filter(s => s?.layer === l).length >= 2)
      || judges.some(s => ![1, 2, 3].includes(s?.layer) || ['mock', 'external', 'ollama'].includes(s.provider))
      || !config.proposals || !config.debate || (config.proposals.samples ?? 1) !== 1) return null;
  if (![taskChars ?? 0, draftChars].every(n => Number.isSafeInteger(n) && n >= 0)) return null;

  // A missing price can block even a dormant role. Check the same roster
  // as the spending controls, including opening seats skipped by a draft.
  if (unpricedSeats(config).length) return null;
  const review = draftChars > 0;
  const promptTokens = taskChars === null ? config.estimate?.promptTokens ?? DEFAULT_ESTIMATE.promptTokens : Math.ceil(taskChars / 4);
  const draftTokens = Math.max(review ? 42000 : 30000, Math.ceil(draftChars / 4), config.estimate?.draftTokens ?? 0);
  let fallbackSeats = 0;
  const critics = judges.map(s => {
    const measured = reviewTokens.get(s.provider + '/' + s.model);
    if (measured === undefined && s.estimate?.critiqueTokens == null) fallbackSeats++;
    const critiqueTokens = s.estimate?.critiqueTokens ?? Math.max(config.estimate?.critiqueTokens ?? 0, measured ?? 27700);
    return { ...s, estimate: { ...s.estimate, critiqueTokens } };
  });
  // Reuse ordinary per-call tiers, price pins, caps, cache charges, system text
  // and actual proposer seats. Only this local copy sees the size assumptions.
  const estimate = { proposalOutTokens: 5500, debateOutTokens: 8000, replyOutTokens: 4200,
    ...config.estimate, promptTokens, draftTokens };
  const rows = estimateChainRows({ ...config, estimate, seats: { ...config.seats, critics } },
    { fromRun: review, typedReads });
  const layerUsd = [0, 0, 0];
  let openingUsd = 0;
  let otherUsd = 0;
  for (const r of rows) {
    if (r.seat.startsWith('external/')) continue;
    if (!r.priced || !Number.isFinite(r.usd) || r.usd < 0) return null;
    const panel = /^panel-L([123])-/.exec(r.label);
    if (panel) layerUsd[Number(panel[1]) - 1] += r.usd / (r.times ?? 1);
    else if (/^(ldebate|lreply)-L[123]-/.test(r.label)) continue; // included once below
    else if (/^(propose|debate|reply)-/.test(r.label)) openingUsd += r.usd;
    else if (/^canary-reply-/.test(r.label)) otherUsd += r.usd;
    else if (r.usd > 0) return null; // unmodelled paid work, e.g. a paid reviser
  }
  if (layerUsd.some(n => !(n > 0))) return null;

  // Per judge across the WHOLE run. Approx. 8/3/2 primary reviews by layer.
  // Exchange and follow-up costs were 38% and 10% of primary review cost.
  // The short and long cases vary work, not the configured spending limit.
  const bound = previewOfLadder(limits, true, typedReads);
  const scenario = reads => {
    const top = bound.assumed ? reads : Math.min(reads, bound.reads);
    const passes = [4 * top, 1.5 * top, top];
    const panelUsd = layerUsd.reduce((sum, usd, i) => sum + usd * passes[i], 0);
    const exchangeUsd = panelUsd * 0.38;
    const followupUsd = panelUsd * 0.10;
    return { passes, panelUsd, exchangeUsd, followupUsd, totalUsd: openingUsd + otherUsd + panelUsd + exchangeUsd + followupUsd };
  };
  const short = scenario(1), typical = scenario(2), long = scenario(4);
  if (![short, typical, long].every(s => Number.isFinite(s.totalUsd))) return null;
  // A-DRAFT. The operator-facing forecast and manual are held for wording review.
  return { basis: 'Based on three plans, two related. Table rates and price pins. Actual cost can be higher. Your spending limit can stop the run.',
    scope: 'Ordinary planning only. Excludes subscriptions, extra context, optional final review and creative stages.',
    taskAssumed: taskChars === null, promptTokens, draftTokens, review, fallbackSeats, openingUsd, otherUsd, short, typical, long };
}

export function planningForecastLine(f) {
  const money = n => n > 0 && n < 0.01 ? 'under $0.01' : '$' + n.toFixed(2);
  const range = f.long.passes[2] === 1 ? ' (all scenarios limited to one top-layer read)'
    : ' (short ' + money(f.short.totalUsd) + ', long ' + money(f.long.totalUsd) + ')';
  const pooled = f.fallbackSeats === 1 ? ' Pooled output for one judge.'
    : f.fallbackSeats ? ' Pooled output for ' + f.fallbackSeats + ' judges.' : '';
  return 'Rough planning cost ' + money(f.typical.totalUsd) + ' typical' + range + '. ' + f.basis + ' ' + f.scope
    + (f.taskAssumed ? ' Assumed task size.' : '') + (f.review ? ' Supplied draft skips the opening.' : '') + pooled;
}
