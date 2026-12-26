// Offline observations for a custodian. Extract only aggregate quantities.
// A missing receipt is an unknown, never an assumed zero or a successful call.
import { requireRoute as need } from '../../src/route-store.js';
import { units } from '../../src/route-cost.js';

export function observed(status) {
  const identities = new Set();
  const providers = {};
  let paid = 0, held = 0;
  for (const a of status.attempts) {
    const { provider, settlement } = a;
    need(['openai', 'openrouter', 'external'].includes(provider) && !identities.has(a.id), 'Duplicate or unknown attempt');
    identities.add(a.id);
    const row = providers[provider] ??= { attempts: 0, invalid: 0, unresolved: 0,
      inputBytes: 0, input: 0, billedOutput: 0, reasoning: 0, maxContext: 0, paid: 0, held: 0 };
    row.attempts++;
    row.inputBytes += a.inputBytes;
    if (settlement) {
      row.paid += settlement.units;
      paid += settlement.units;
      if (settlement.outcome !== 'answered') row.invalid++;
    } else {
      row.held += a.held;
      held += a.held;
      row.unresolved++;
    }
    const u = settlement?.details?.usage;
    if (!u) {
      row.input = row.billedOutput = row.reasoning = row.maxContext = null;
    } else if (row.input !== null) {
      need([u.input, u.cacheRead, u.output, u.thinking].every(units) && u.thinking <= u.output, 'Invalid usage');
      row.input += u.input + u.cacheRead;
      row.billedOutput += u.output;
      row.reasoning += u.thinking;
      row.maxContext = Math.max(row.maxContext, u.input + u.cacheRead + u.output);
    }
  }
  need(paid === status.spent && held === status.held && [paid, held].every(units), 'Unreconciled totals');
  return { providers, attempts: identities.size, paid, held, complete: status.complete, synthetic: true };
}

// The informed reader gets the burden, without attribution or a model ID.
export function burden(observation) {
  const values = Object.values(observation.providers);
  const sum = name => values.every(x => units(x[name])) ? values.reduce((n, x) => n + x[name], 0) : 'unknown';
  return { charges: observation.paid + ' simulated millionths of USD', outstanding: observation.held + ' held',
    attempts: String(observation.attempts), latency: 'Unmeasured', manual: 'Scripted decisions',
    tokens: sum('input') + ' input and ' + sum('billedOutput') + ' generated, including ' +
      sum('reasoning') + ' reasoning, simulated' };
}

// Audit only the inputs actually returned as delivered. A chance to see
// one's own idea does not show that it was promoted or even considered.
export function encounters(record) {
  const original = record.route.creative.answers;
  return record.steps.flatMap(({ request, execution }) => {
    const attempt = execution.attempts.at(-1);
    if (!['development', 'orientation', 'descent'].includes(execution.frame.role)
      || attempt?.exposure !== 'delivered' || attempt.settlement?.exposure !== 'delivered'
      || attempt.packet !== execution.promptHash) return [];
    const direct = execution.frame.sources.filter(s => Object.hasOwn(original, s.id));
    const own = direct.find(s => original[s.id] === request.choice.actor);
    return [{ turn: request.id, originals: direct.map(s => s.id),
      pass: direct.filter(s => s.pass).map(s => s.id), own: own && !own.pass ? own.id : null }];
  });
}
