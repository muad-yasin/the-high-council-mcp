// Read-only views shared by pause detection, handoff, the viewer and MCP.
// undefined means an ordinary file. A missing managed response is NOT a
// request to look at the mutable inbox.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRoute, ROUTE_DIR } from './route-store.js';
import { candidateEnabled } from './run-revision.js';
import { usableAnswer } from './route-readiness.js';

function pauses(record) {
  return record?.steps.filter(s => s.execution.prompt) ?? [];
}

export function projectedFile(record, name) {
  if (!record) return undefined;
  // No generic filename is sufficient authority to read a sealed sitting.
  if (!candidateEnabled() || record.route.creative) return { missing: true };
  if (name === ROUTE_DIR) return { missing: true };
  for (const { request: { choice: { stage } }, execution: e, decision } of pauses(record)) {
    if (e.frame && (name.startsWith(stage + '.') || name === 'NEEDS-' + stage + '.md')) return { missing: true };
    if (name === `${stage}.md`) return usableAnswer(record, e) ? { text: e.answer.text } : { missing: true };
    if (name === `${stage}.usage.json`) {
      const usage = e.answer?.usage ?? e.repair?.usage;
      return usage ? { text: JSON.stringify(usage) } : { missing: true };
    }
    if (name === `${stage}.prompt.json`) {
      return { text: JSON.stringify({ provider: e.repair?.usage.provider ?? 'external',
        promptHash: decision.packet.hash.slice(0, 16), inputsFingerprint: decision.packet.fingerprint,
        ...(e.prompt.textRequests.length ? { text_requests: e.prompt.textRequests } : {}) }) };
    }
    if (name === `NEEDS-${stage}.md` || name.startsWith(`${stage}.late.`)
      || name === `${stage}.repair.json` || name.startsWith(`${stage}.md.`)
      || (name.startsWith(`${stage}.`) && /\.reply(?:\.partial)?$/.test(name))) return { missing: true };
  }
  // No loose deliverable or report can close a controlled funding exercise.
  if (record.route.funding) return { missing: true };
  for (const { choices } of record.route.decisions) {
    if (choices.some(({ stage }) => [`${stage}.md`, `${stage}.usage.json`, `${stage}.prompt.json`].includes(name))) {
      return { missing: true };
    }
  }
}

export function projectedNames(dir, names) {
  const record = readRoute(dir);
  if (!record) return names;
  if (!candidateEnabled() || record.route.creative) return [];
  const result = new Set(names.filter(n => !projectedFile(record, n)?.missing));
  for (const { request: { choice: { stage } }, execution } of pauses(record)) {
    if (execution.frame) continue;
    if (usableAnswer(record, execution)) result.add(`${stage}.md`);
    if (execution.answer || execution.repair) result.add(`${stage}.usage.json`);
    result.add(`${stage}.prompt.json`);
  }
  return [...result];
}

export function pendingLabels(dir, ordinary) {
  const record = readRoute(dir);
  if (!record) return ordinary;
  if (!candidateEnabled() || record.route.creative) return [];
  const labels = new Set(ordinary);
  for (const { request: { choice: { stage } }, execution } of pauses(record)) {
    if (record.cancelled || execution.answer || execution.conflict) labels.delete(stage);
    else labels.add(stage);
  }
  return [...labels];
}

// A committed external answer or its paid repair is independent of the
// mutable inbox. Keep unrelated usage (including a payment awaiting repair)
// visible. An unreadable route must never be treated as an empty balance.
export function stageUsageFiles(dir, { optional = false, unknown } = {}) {
  const record = readRoute(dir);
  const files = new Map();
  try {
    for (const name of readdirSync(dir)) if (name.endsWith('.usage.json')) files.set(name, undefined);
  } catch (e) {
    if (!optional || record) throw e;
    if (e.code !== 'ENOENT') unknown?.add('.');
    return files;
  }
  for (const { request: { choice: { stage } }, execution } of pauses(record)) {
    const name = stage + '.usage.json';
    // A funded reply is the usage mirror for its own attempt. Its
    // settlement already appears once in reservationLinesOf. An earlier
    // separately paid repair, if present, still has its own cost.
    const priced = record.route.funding && execution.attempts.length > 0;
    const usage = priced ? execution.repair?.usage : execution.answer?.usage ?? execution.repair?.usage;
    if (usage) files.set(name, usage);
    else files.delete(name);
  }
  for (const [name, data] of files) if (data === undefined) {
    try { files.set(name, JSON.parse(readFileSync(join(dir, name), 'utf8'))); }
    catch { files.set(name, null); }
  }
  return files;
}
