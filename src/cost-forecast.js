// v5 §1 candidate 7: a realistic-case cost estimate before picking a chain,
// extending the project's existing "price before you run" discipline from
// `estimateChainRows`'s worst-case (the chain's own declared token
// assumptions, no history) to what this chain has actually cost on this
// machine. DERIVED, same convention as spend.js/verdict-stats.js: no
// ledger, read back from runs/*/report.json, repriced at CURRENT
// pricing.json rather than trusting a historical run's own possibly-stale
// `usd` field (a model's price can change between the run and today).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { ordinaryHistory, runFolderKind } from './run-files.js';
import { join } from 'node:path';
import { runIdToDate } from './spend.js';
import { costOf, isHarnessRecord } from './cost.js';

const readJson = p => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };

/**
 * A cost range for `chainName`, built from every historical run of that
 * exact chain in `runsDir` within the last `days`. The range is the
 * observed min/max of what those runs actually cost, repriced at today's
 * pricing.json - a real spread from real runs, not a fabricated tolerance
 * formula. A single historical run gives a zero-width range (low === high)
 * rather than inventing variance that was never observed.
 * Never throws - a missing runs/ dir or no matching history is a note, not
 * an error.
 */
export function forecastCost(chainName, runsDir, { days = 90, now = Date.now() } = {}) {
  const cutoff = now - days * 24 * 3600 * 1000;

  let ids = [];
  try {
    ids = existsSync(runsDir) ? readdirSync(runsDir) : [];
  } catch {
    return { chain: chainName, days, runsUsed: 0, symbolicLinksNotCounted: 0, low: null, high: null, mean: null, note: 'runs directory could not be read' };
  }

  let symbolicLinksNotCounted = 0;
  const perRunUsd = [];
  const unpriced = new Set();
  for (const id of ids) {
    if (!runIdToDate(id)) continue;
    // a symbolic link in runs/ is never a run (the harness never makes one): asked FIRST (before the date and the window, so a dangling link and a link outside the window are counted too), counted apart, never read as a second run (src/run-files.js runFolderKind, the one predicate every reader of runs/ asks)
    const kind = runFolderKind(join(runsDir, id));
    if (kind === 'link') { symbolicLinksNotCounted += 1; continue; }
    if (kind !== 'folder' || !ordinaryHistory(join(runsDir, id))) continue;
    if (runIdToDate(id).getTime() < cutoff) continue;
    const report = readJson(join(runsDir, id, 'report.json'));
    if (!report || report.chain !== chainName) continue;

    let total = 0;
    for (const s of report.stages || []) {
      if (!s.usage || isHarnessRecord(s)) continue; // a zero-cost harness record (handoff-notes) is not a priced call
      // A marked call whose response carried no cache counts (usage.cacheCounts 'unknown', src/chain.js invoke) was charged as a full write of its WHOLE prompt; repricing its recorded input alone would count only the
      // tail (Anthropic's input_tokens excludes the cached part), so its recorded figure stands.
      const c = s.usage.cacheCounts === 'unknown' && Number.isFinite(s.usd) && s.usd >= 0 ? { usd: s.usd, priced: true } : costOf(s.provider, s.model, s.usage);
      total += c.usd;
      if (!c.priced) unpriced.add(`${s.provider}/${s.model}`);
    }
    perRunUsd.push(total);
  }

  if (!perRunUsd.length) {
    return { chain: chainName, days, runsUsed: 0, symbolicLinksNotCounted, low: null, high: null, mean: null, note: 'no historical runs of this chain in the window' };
  }

  const low = Math.min(...perRunUsd);
  const high = Math.max(...perRunUsd);
  const mean = perRunUsd.reduce((a, b) => a + b, 0) / perRunUsd.length;

  // A stage whose provider/model isn't in pricing.json prices as $0 - not
  // "free", just unpriced. Flagging this rather than letting it silently
  // understate the range, same discipline summarise() (cost.js) already
  // applies to a single run's own total.
  return {
    chain: chainName, days, runsUsed: perRunUsd.length, symbolicLinksNotCounted, low, high, mean,
    ...(unpriced.size ? { partial: true, unpriced: [...unpriced], note: `${unpriced.size} model(s) in this history have no entry in pricing.json and were counted as $0: ${[...unpriced].join(', ')}` } : {}),
  };
}
