// Private Standard diagnostic. Pure planning precedes independent approval.
// Run one member in its own process with isolated state, even on recovery.
import { randomBytes, randomInt } from 'node:crypto';
import { join, resolve } from 'node:path';
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { isDeepStrictEqual as same } from 'node:util';
import { CANDIDATE_RUN } from './run-revision.js';
import { digest, requireRoute as need, readRoute } from './route-store.js';
import { checkRoute, checkPin, pinRoute } from './route-decision.js';
import { acquireRunLock, ownsRunLock } from './run-lock.js';
import { routeQuote, units } from './route-cost.js';
import { pilotRights, permission, checkEnrolled, checkHistory } from './pilot-control.js';
import { sessionChoice } from './handling.js';
import { measureReading } from './pilot-prompt.js';
import { PILOT, pilotSeat, pilotPrice, pilotWork, SESSION_LAYOUT } from './pilot-terms.js';
import { FLASH, flashCommon } from './flash-method.js';
import { prepareFrame, sizeOfPost } from './pilot-transport.js';
import { verifyAllowance } from './flash-allowance.js';
import { planCreative, proposalIdentity } from './creative-program.js';
import { SOLO, soloPlan, rehearseSolo } from './flash-solo.js';
import { runChain } from './chain.js';
import { setEnvelopeInForce, setEnvelopeStore, fileEnvelopeStore } from './verdict-envelope.js';
import { reportJsonShape } from './report-shape.js';

const labs = ['amber','birch','cedar','delta','ember','flint'];

export function newPilot(parent, solo = false) {
  need(typeof solo === 'boolean', 'Control decision required');
  const pair = 'v2-' + randomBytes(16).toString('hex');
  const root = resolve(parent, pair);
  const order = randomInt(2) ? ['a','b'] : ['b','a'];
  if (solo) order.push('solo');
  mkdirSync(root, { mode: 0o700 });
  for (const id of order) mkdirSync(join(root, pair + '-flash-' + id), { mode: 0o700 });
  return { pair, root, order };
}

function engineering(criteria) {
  const base = JSON.parse(readFileSync(new URL('../chains/plan-high-council.json', import.meta.url), 'utf8'));
  const critics = labs.map((lab, i) => ({ ...pilotSeat(lab), layer: 1 + Math.floor(i / 2) }));
  const proposers = [1,3,4].map(i => pilotSeat(labs[i]));
  const keys = ['builder','skeleton','criteria','reviser','handoff','decider'];
  const slots = Object.fromEntries(keys.map(k => [k, pilotSeat('editor')]));
  const config = { ...base, name: 'private-standard', criteria, seats: { ...slots, critics, proposers } };
  for (const key of ['summary','canary','seat_personas','prompt_cache']) delete config[key];
  config.debate_hygiene.shuffle = false;
  return config;
}

function funding(routes, from, until, margin) {
  const limits = [];
  const versions = [];
  const members = routes.map(r => r.run);
  for (const { run, grant, decisions } of routes) for (const d of decisions) {
    const { cost, bound, actor, purpose } = d.choices[0];
    const { provider } = cost.seat;
    versions.push([run, cost]);
    if (sessionChoice(d.choices[0])) continue;
    for (const [kind, key] of [['parent', grant], ['run',run], ['provider',provider],
      ['run-provider',run + '/' + provider], ['purpose',purpose], ['recipient',actor]]) {
      let row = limits.find(r => r.kind === kind && r.key === key);
      if (!row) {
        row = { kind, key, cap: 0, calls: 0, opening: 0, concurrent: 1 };
        limits.push(row);
      }
      row.calls++;
      row.cap += bound;
    }
  }
  const credit = limits.find(l => l.kind === 'provider' && l.key === 'openai').cap;
  need([from, until, margin].every(units) && margin > 0 && until > from + margin, 'Invalid pilot term');
  return { members, from, until, depth: 1, limits, trial: {
    credit, cash: 0, versions: digest(versions), margin, time: until - from - margin } };
}

function construct(entry) {
  return entry.config ? planCreative(entry.config, entry.brief, entry.spec) : soloPlan(entry.brief, entry.spec);
}

// All terms are explicit inputs. No consult, grant, clock extension,
// external model invocation or price lookup follows from preparing a plan.
export function preparePilot(input) {
  const { root, pair, order, from, until, margin, terms, build, display, words, brief: initial } = structuredClone(input);
  need(/^v2-[0-9a-f]{32}$/.test(pair) && root === resolve(root) && root.endsWith('/' + pair)
    && [2,3].includes(order.length) && order.slice(0,2).sort().join() === 'a,b'
    && (order.length === 2 || order[2] === 'solo'), 'Unmatched member folders');
  need(digest(words.handling) === SESSION_LAYOUT, 'Changed MCP instructions');
  const entries = order.map(arm => {
    const brief = structuredClone(initial);
    const run = pair + '-flash-' + arm;
    const base = { run, seed: pair, runRevision: CANDIDATE_RUN, grant: 'pilot-' + pair, rehearsal: PILOT,
      funding: () => null };
    const common = { arm, dir: join(root, run), brief };
    if (arm === 'solo') return { ...common, spec: { ...base, pair, method: SOLO, words: words.solo,
      price: phase => pilotPrice('ember', 'solo', terms.ember, phase) } };
    const windows = { ...Object.fromEntries(labs.map(k => [k,terms[k].context])), editor: terms.session?.context };
    return { ...common, config: engineering(brief.criteria), layout: structuredClone(words.handling), spec: { ...base, origin: 'owner', words: structuredClone(words.council),
      method: FLASH[arm], requested: 'standard', approved: 'standard', windows, engineeringAllowance: 2,
      flash: { pair, protected: 'b' }, price: ({ actor, kind }) => pilotWork(actor,kind,terms) } };
  });
  const allowance = funding(entries.map(construct), from, until, margin);
  for (const entry of entries) {
    entry.spec.funding = () => structuredClone(allowance);
    const route = entry.route = checkRoute(construct(entry));
    const authority = pilotRights(route);
    const controller = new AbortController();
    entry.context = { runRevision: CANDIDATE_RUN, supported: route.method, authority, refresh: () => authority,
      signal: controller.signal, abort: () => controller.abort() };
    if (entry.config) entry.context.currentProgram = () =>
      proposalIdentity(entry.config, entry.brief, entry.spec, entry.context);
    entry.quote = routeQuote(route);
  }
  const scope = permission(root, entries.map(x => x.route), build, terms, display);
  return { root, entries, scope, dispatchAuthorized: false };
}

// Conservative planning envelope for the version-one JSON passages.
// Validated again on the actual serialized request, including every escape.
// Later engineering exchanges also check the actual body before reservation.
export function planFrames(entry) {
  const { route, spec, brief } = entry;
  const rows = [];
  for (const { id, choices: [choice] } of route.decisions) {
    const { frame, stage: label, cost } = choice;
    if (!route.solo && !frame.prepared) continue;
    const system = spec.words[route.solo ? id : frame.role];
    const user = JSON.stringify({ brief: flashCommon(brief), passages: [] });
    const raw = sizeOfPost(prepareFrame({ label, system, user }, choice), cost).bound;
    const base = sessionChoice(choice) ? Math.max(raw,
      measureReading(route.run,entry.layout,choice,{system,user,askedFor:null,textRequests:[]}).bound) : raw;
    // A JSON string in a participant's bounded object can double on
    // the outer encoding. Plain solo text can become a six-character
    // control escape and gain one more backslash in the transport.
    const sources = route.solo ? route.decisions.find(d=>d.id===id).after : frame.read;
    const allowance = sources.reduce((n, ref) => {
      const earlier = route.decisions.find(d=>d.id===ref).choices[0];
      return n + 192 + earlier.cost.output * (route.solo ? 7 : 2);
    },0);
    need(base + allowance <= cost.input, 'Pilot context exhausted');
    rows.push({ label, base, allowance, ceiling: cost.input, output: cost.output });
  }
  return rows;
}

const groupFile = '.council-grant.lock';
export function startPilot(plan) {
  const { entries, root } = plan;
  const unlock = acquireRunLock(root, { file: groupFile });
  try {
    const records = entries.map(({ route, context, dir, ...rest }) => {
      need(same(route, construct(rest)) && dir === join(root, route.run) && !readdirSync(dir).length,
        'Fresh member required');
      checkEnrolled(route, checkPin(route, context), dir);
      planFrames({ route, ...rest });
      return { route, steps: [] };
    });
    const first = entries[0];
    verifyAllowance(records, first.context, Date.now(), null, first.dir);
    for (const x of entries) {
      need(ownsRunLock(root, unlock, groupFile), 'Lost parent lock');
      pinRoute(x.dir, x.context, x.route);
    }
  } finally { unlock(); }
}

let busy = false;
export async function runPilotMember(entry) {
  const { dir, context, config, brief, spec } = entry;
  const record = readRoute(dir);
  need(!busy && record && same(record.route, construct(entry)) && same(record.route, entry.route),
    'Changed member or overlapping context');
  checkEnrolled(entry.route, checkPin(entry.route, context), dir);
  checkHistory([record]);
  busy = true;
  try {
    if (!config) return await rehearseSolo(dir, context, brief, spec);
    setEnvelopeInForce(true);
    setEnvelopeStore(fileEnvelopeStore(dir));
    const result = await runChain({ runId: spec.run, request: brief.task, draft: brief.draft, config, log: () => {},
      runRevision: CANDIDATE_RUN, creative: { dir, context, spec, brief } });
    const report = reportJsonShape({ runId: spec.run, chain: config.name, task: 'example.md',
      taskText: brief.task, config, result });
    return { result, report };
  } finally {
    setEnvelopeStore(null);
    setEnvelopeInForce(false);
    busy = false;
  }
}
