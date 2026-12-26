// Informational output only. The report always describes this result, never
// an earlier member of a replay or rematch family.
import { bodyOfDelivered } from './tree-split.js';
import { readRunFile, writeRunFileAtomic } from './run-files.js';
import { excerptIdSetsOf, liveExcerpts, readExcerpts } from './excerpt-record.js';
import { planChecksOf, planCheckLines } from './plan-checks.js';

// Without a matching body hash, even a plausible-looking suffix may be
// a harness note. A changed or legacy deliverable has no separable body.
export function gapPlanOf(text, delivered) {
  try { return bodyOfDelivered(text, delivered).body; } catch { return undefined; }
}

export function recordPlanChecks(dir, { result, task, plan, withExcerpts = false, disputePassRan, log = () => {} }) {
  try {
    const checks = planChecksOf({
      plan: result ? gapPlanOf(result.deliverable, result.deliveredText) : plan,
      task,
      excerpts: withExcerpts ? excerptIdSetsOf(liveExcerpts(readExcerpts(dir).entries)) : undefined,
      disputePassRan: (result ? result.dispute?.ran : disputePassRan) === true,
    });
    if (!checks) return;
    if (result) result.planChecks = checks;
    const lines = planCheckLines(checks);
    if (!lines.length) return;
    const name = 'WARNINGS.md';
    const old = readRunFile(dir, name);
    if (old.refusal) throw new Error(old.refusal);
    const previous = old.text ?? '# Warnings\n\n';
    const seen = new Set(previous.split('\n'));
    const additions = lines.filter(line => !seen.has(line.slice(0, -1)));
    if (!additions.length) return;
    const separator = previous.endsWith('\n') ? '' : '\n';
    const write = writeRunFileAtomic(dir, name, previous + separator + additions.join(''), { ownerOnly: true });
    if (write.refusal) throw new Error(write.refusal);
  } catch (e) {
    // A diagnostic must not turn a finished run into a lost report.
    log(`  plan_checks: not recorded (${e?.message || e})`);
  }
}
