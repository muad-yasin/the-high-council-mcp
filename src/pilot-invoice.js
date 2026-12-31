// Private trial only. Keep the provider's JSON numeral, independent account
// debit and tariff distinct. A matching ceiling cannot prove agreement.
import { ceilingUnits, exactCharge, attemptTotals, units } from './route-cost.js';

const scale = 12;
const dollar = 10n ** BigInt(scale);
const display = n => String(n / dollar) + '.' + String(n % dollar).padStart(scale, '0');

// The tariff denominators are millionths per million tokens. A higher
// precision can still increase the hold, but never qualifies as a match.
function decimal(source, upward) {
  if (typeof source !== 'string' || source.length > 160) return null;
  const match = /^(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d{1,3}))?$/.exec(source);
  if (!match) return null;
  const [, whole, fraction = '', exponent = '0'] = match;
  const shift = scale + Number(exponent) - fraction.length;
  const digits = BigInt(whole + fraction);
  if (digits === 0n) return 0n;
  if (shift > 22) return null;
  const factor = 10n ** BigInt(Math.abs(shift));
  const extra = shift < 0 && digits % factor !== 0n;
  if (extra && !upward) return null;
  const n = shift < 0 ? digits / factor + (extra ? 1n : 0n) : digits * factor;
  return units(ceilingUnits(n)) ? n : null;
}

export const invoiceAmount = source => decimal(source, false);

export function invoiceStatus(cost, details) {
  const { facts, rawUsd } = details;
  const billed = invoiceAmount(facts.chargeUsd);
  const priced = exactCharge(cost, facts.usage);
  const routed = cost.seat.provider === 'openrouter';
  const consistent = billed !== null && ceilingUnits(billed) === facts.units
    && facts.model === cost.seat.model
    && (priced === null || billed === priced)
    && facts.reportedUsd === rawUsd
    && (rawUsd === null ? !routed || facts.usable === false : invoiceAmount(rawUsd) === billed);
  const observed = [facts.chargeUsd, ...[rawUsd, facts.reportedUsd].filter(v => v !== null)]
    .map(v => decimal(v, true));
  const unknown = observed.includes(null);
  const upper = Math.max(facts.units, ...[...observed, priced].filter(n => n !== null).map(ceilingUnits));
  return { consistent, expectedUsd: priced === null ? null : display(priced), upper, unknown };
}

// Both readers require the same exact charge and provider observations.
// A reply containing only an error can still carry a real charge.
export function verifiedCharge(cost, details) {
  const { facts, rawUsd, replyName } = details;
  const { consistent, expectedUsd } = invoiceStatus(cost, details);
  return consistent && expectedUsd !== null && facts.replyName === replyName
    && facts.host === cost.seat.host && facts.model === cost.seat.model
    && (cost.seat.provider === 'openrouter'
      ? rawUsd !== null && replyName === cost.replyName
      : replyName === null || replyName === cost.seat.host);
}

// For the private operator. No attribution, text or synthetic invoice
// for work performed by the invoking session. Alternative bills are
// contingent exposure until independently reconciled.
export function pilotAccounts(attempts) {
  const account = {};
  for (const provider of ['openai', 'openrouter']) {
    const rows = attempts.filter(a => a.provider === provider);
    const { spent: ceiling, held, overflow } = attemptTotals(rows);
    let gross = 0n, disputed = 0, unknown = 0;
    for (const a of rows) {
      if (a.dispute) disputed++;
      if (!a.settlement) { unknown++; continue; }
      const amount = invoiceAmount(a.settlement.details?.facts?.chargeUsd);
      if (amount === null || a.dispute?.unknown) unknown++;
      if (amount !== null) gross += amount;
    }
    account[provider] = { grossUsd: display(gross), scale, ceiling, disputed, unknown, held,
      ...(overflow && { exactHeld: overflow.held, exactCeiling: overflow.spent }) };
  }
  return account;
}
