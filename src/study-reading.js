// Private clerk. Only an independently checked copy of deck goes to
// a reader. Originals, receipts, run order and the salted key stay here.
import { randomInt, randomBytes } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { checkLock, lockBlock } from './criteria-lock.js';
import { digest, requireRoute as need } from './route-store.js';

const labels = ['River','Garden','Lantern'];
const line = x => typeof x === 'string' && !!x.trim() && !/[\n\r]/.test(x);
const checklist = '\n\n## Final checklist\n\n';
const heading = '## Milestones';
const first = '## Verify First';

function unpack(body, criteria) {
  const [detail, list, extra] = body.split(checklist);
  need(list && extra === undefined, 'Incomplete selected work');
  const chunks = detail.split('\n\n');
  const n = chunks.indexOf(heading);
  need(n >= 0 && n < chunks.length - 1, 'Missing milestones');
  const items = [], checks = [];
  let fields = false;
  for (const [k,v] of chunks.slice(0,n).entries()) {
    if (!k && v === first) continue;
    need(line(v), 'Unrecognized instruction');
    const setting = /^([\w.-]+) = (true|false)$/.exec(v);
    if (setting) {
      fields = true;
      items.push(['setting', setting[1], setting[2] === 'true']);
    } else {
      need(!fields && chunks[0] === first, 'Unrecognized setting');
      items.push(['verify',v]);
    }
  }
  for (const [i,chunk] of chunks.slice(n+1).entries()) {
    const [step,start,work,end,...tests] = chunk.split('\n');
    const prefix = '### M' + (i+1) + ' - ';
    need(step.startsWith(prefix) && line(step.slice(prefix.length))
      && start?.startsWith('Entry: ') && line(start.slice(7))
      && work?.startsWith('Work: ') && line(work.slice(6))
      && end === 'Exit:' && tests.length, 'Incomplete milestone');
    items.push(['step',step.slice(prefix.length)],['start',start.slice(7)],['work',work.slice(6)]);
    for (const t of tests) {
      const match = /^- check: C([1-9]\d*) \| (.+ => .+)$/.exec(t);
      need(match && Number(match[1]) <= criteria.length && line(match[2]), 'Unknown check');
      items.push(['check',match[2],Number(match[1])]);
      checks.push('- [ ] ' + match[2]);
    }
  }
  // Suppress a second rendering only after proving one-for-one equality.
  need(checks.join('\n\n') === list, 'Different final checklist');
  return items;
}

function pack(items) {
  const parts = [], checks = [];
  let step = 0;
  for (const [kind,value,arg] of items) {
    if (kind === 'verify') {
      if (!parts.length) parts.push(first);
      parts.push(value);
    } else if (kind === 'setting') parts.push(value + ' = ' + arg);
    else if (kind === 'step') {
      if (!step) parts.push(heading);
      parts.push('### M' + (++step) + ' - ' + value);
    } else if (kind === 'start') parts[parts.length-1] += '\nEntry: ' + value;
    else if (kind === 'work') parts[parts.length-1] += '\nWork: ' + value + '\nExit:';
    else {
      need(kind === 'check','Unknown field');
      parts[parts.length-1] += '\n- check: C' + arg + ' | ' + value;
      checks.push('- [ ] ' + value);
    }
  }
  return parts.join('\n\n') + checklist + checks.join('\n\n');
}

// Use an explicit selection of verbatim spans from the original output.
// The clerk cannot invent a missing handoff or turn advice into permission.
function project(source, label, common) {
  const { plan, instructions, ending, run, checks } = source;
  if (ending === 'incomplete') {
    need(line(source.reason) && !plan && !instructions, 'Unclear incomplete result');
    return { label, ending, reason: source.reason };
  }
  need(['selected','partial','advice'].includes(ending) && typeof plan === 'string' && plan.trim()
    && typeof instructions === 'string' && instructions.trim(), 'Missing material');
  let items;
  if (run) {
    const header = /^Status: (partial|ready_for_build)\n\n<!-- derived [a-f0-9]{64} [a-f0-9]{64} -->\n\n/.exec(instructions);
    const tail = '\n' + lockBlock(common, { runId: run, checks });
    need(header && (header[1] === 'partial' ? 'partial' : 'selected') === ending
      && instructions.endsWith(tail) && checkLock(instructions, { expected: common }).ok,
    'Unverified handoff');
    items = unpack(instructions.slice(header[0].length, -tail.length), common);
    need(header[0] + pack(items) + tail === instructions, 'Lossy presentation');
  } else {
    need(!/^(?:Status:|## (?:Milestones|Locked criteria|Final checklist))|<!--/im.test(instructions),
      'Review unsupported handoff');
    items = instructions.split('\n').map(s => [s.includes(' => ') ? 'check' : 'work', s]);
    need(items.map(r=>r[1]).join('\n') === instructions, 'Lossy instructions');
  }
  return { label, ending, plan, items };
}

// A separate draw over the canonical roster. Never derive from the
// order of completion, a run name, or the choice of the first arm.
export function sealLabels(pair, order) {
  const ids = order.length === 2 ? ['a','b'] : ['a','b','solo'];
  need(/^v2-[0-9a-f]{32}$/.test(pair) && same([...order].sort(),ids), 'Unmatched set');
  for (let i=ids.length-1;i>0;i--) {
    const j=randomInt(i+1);
    [ids[i],ids[j]]=[ids[j],ids[i]];
  }
  const key = Object.fromEntries(ids.map((id,i)=>[labels[i],id]));
  const secret = { version:1, salt:randomBytes(32).toString('hex'), pair, key, order:[...order] };
  return { secret, display:digest(secret) };
}

export function arrange(secret, scope, originals, criteria) {
  const { order, key, pair } = secret;
  const ids = Object.values(key);
  need(digest(secret) === scope.display && same(order.map(id=>pair + '-flash-' + id),scope.members.map(m=>m.run))
    && same([...order].sort(),[...ids].sort()) && same(Object.keys(originals).sort(),[...ids].sort())
    && same(Object.keys(key),labels.slice(0,ids.length)) && criteria.length && criteria.every(line),
  'Unmatched set or commitment');
  const deck = { criteria:[...criteria], cards:ids.map((id,i)=>project(originals[id],labels[i],criteria)) };
  return { deck, source:digest(originals), shown:digest(deck), display:scope.display };
}

export function verifyDeck(proof, secret, scope, originals) {
  need(same(proof,arrange(secret,scope,originals,proof.deck.criteria)), 'Changed reading material');
}
