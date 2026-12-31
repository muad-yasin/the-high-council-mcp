// Familiar-case diagnostic aid only. The operator keeps this object.
// The first reader gets only the copies returned by present().
import { randomInt } from 'node:crypto';
import { checkLock } from '../../src/criteria-lock.js';
import { digest, requireRoute as need } from '../../src/route-store.js';

export const dimensions=Object.freeze(['surviving discovery','correctness','feasibility','intent',
  'simplicity','retained agency','actionable evidence']);
const labels=['River','Garden','Lantern'];
const magnitudes=['equivalent','modest','significant','substantial','extraordinary','transformative','unknown'];
const text=x=>typeof x==='string' && !!x.trim();
function permute(a,draw) {
  const b=[...a];
  for (let i=b.length-1;i>0;i--) {
    const j=draw(i+1);
    need(Number.isInteger(j)&&j>=0&&j<=i,'Invalid random draw');
    [b[i],b[j]]=[b[j],b[i]];
  }
  return b;
}
function clean(s,work=false) {
  need(text(s),'Missing result');
  // Copy only. Suppress exact generated metadata and the instruction to
  // verify the original file. Keep every acceptance criterion and check.
  let body=s;
  if (work && s.includes('<!-- derived ')) {
    need(/^Status: (?:ready_for_build|partial)\n\n<!-- derived [a-f0-9]{64} [a-f0-9]{64} -->\n/.test(s),
      'Verify the original handoff header');
    need(checkLock(s).ok,'Invalid original handoff');
    // Do not transplant construction status onto an unsigned reading
    // copy. Preserve the material qualification for a partial selection.
    body=s.replace(/^Status: (ready_for_build|partial)\n\n<!-- derived [a-f0-9]{64} [a-f0-9]{64} -->\n\n/,
      (_, status) => status === 'partial' ? 'Partial selection only.\n\n' : '')
      .replace(/^These \d+ acceptance criteria are the ones this run used\. The harness wrote this block, not a model\.\nFingerprint [a-f0-9]{12}\. To check that a copy of this file still carries them: `council check-lock <this file>`\.\n/m,'')
      .replace(/\n<!-- the-high-council:criteria-lock sha256=[a-f0-9]{64} count=\d+ run=[a-zA-Z0-9._-]+ -->\n<!-- the-high-council:criteria-checks sha256=[a-f0-9]{64} count=\d+ -->\n?$/,'\n');
  }
  need(!/<!--|\b(flash-[ab]|flash-solo|amber|birch|cedar|delta|ember|flint|parzival|overseers?|openai|openrouter|gpt|astra|terra|luna|mistral|glm|deepseek)\b|\b(method|arm) [ab]\b|planning cost|review_id|draft_id|per million|provider charge|\b[0-9a-f]{48,}\b/i.test(body),
    'Review identifying cue before showing');
  return body;
}
function copy(row,label) {
  need(row && typeof row.finished === 'boolean', 'Missing completion status');
  if (!row.finished) return {label,finished:false,reason:clean(row.reason)};
  const instructions = clean(row.instructions, true);
  need(!/^Status: (ready_for_build|partial)/m.test(instructions), 'Verify the original handoff header');
  return { label, finished: true, plan: clean(row.plan),
    instructions: 'Comparison copy only. No permission to build.\n\n' + instructions };
}

export function comparison({solo=false,draw=randomInt}={}) {
  const arms=solo?['a','b','solo']:['a','b'];
  const order=permute(arms.slice(0,2),draw);
  if (solo) order.push('solo');
  const deck=permute(arms,draw);
  const key=Object.fromEntries(deck.map((arm,i)=>[labels[i],arm]));
  let copies, locked, eligibility, resources, informed;
  const assess=(choice,reason,magnitude,uncertainty)=>{
    need([...Object.keys(key),'tie','neither','inconclusive'].includes(choice) && text(reason) &&
      magnitudes.includes(magnitude) && text(uncertainty),'Missing preference');
  };
  return {
    order:[...order], commitment:digest([order,key]),
    present(rows) {
      need(!copies && Object.keys(rows).length===arms.length && arms.every(k=>rows[k]),'Assignment changed');
      copies=deck.map((arm,i)=>copy(rows[arm],labels[i]));
      return structuredClone(copies);
    },
    lock(judgment) {
      need(copies && !locked,'Missing or locked presentation');
      const {choice,reason,magnitude,uncertainty,change,guesses,scores}=judgment;
      assess(choice,reason,magnitude,uncertainty);
      need(text(change) && text(guesses), 'Missing decision detail');
      need(!copies.some(c => c.label === choice && !c.finished)
        && (choice !== 'tie' || copies.filter(c => c.finished).length >= 2), 'Incomplete preference');
      for (const c of copies) {
        const card=scores[c.label];
        need(card && text(card.next) && text(card.simpler) && text(card.counterexample),'Missing reader action');
        for (const axis of dimensions) {
          const item=card[axis];
          const scale = c.finished ? [0, 1, 2, null] : [null];
          need(item && scale.includes(item.rating) && text(item.evidence), 'Unsubstantiated rating');
        }
      }
      locked=structuredClone(judgment);
      return digest([copies,locked]);
    },
    qualify(checks,costs) {
      need(locked && !eligibility,'Lock blind judgment first');
      const e={}, facts={};
      for (const {label,finished} of copies) {
        const gate=checks[label];
        const flags=['hardConstraints','authority','review','feasibility','independence'].map(k=>gate?.[k]);
        need(text(gate?.evidence)&&flags.every(v=>[true,false,null].includes(v)),'Missing technical check');
        e[label]=!finished?'incomplete':flags.includes(false)?'failed':flags.includes(null)?'unknown':'eligible';
        const c=costs[key[label]];
        need(c && ['charges','tokens','attempts','latency','manual','outstanding'].every(k=>text(c[k])),
          'Missing burden');
        facts[label]=Object.fromEntries(['charges','tokens','attempts','latency','manual','outstanding'].map(k=>[k,clean(c[k])]));
      }
      resources=facts;
      eligibility={gates:structuredClone(checks),status:e};
      return structuredClone({status:e,resources});
    },
    inform(choice,reason,magnitude,uncertainty) {
      need(eligibility && !informed,'Missing independent checks or locked choice');
      assess(choice,reason,magnitude,uncertainty);
      // Preserve an initial wish even if the gate later fails. An
      // informed recommendation requires a demonstrably eligible ending.
      const eligible = Object.values(eligibility.status).filter(x => x === 'eligible').length;
      need((!Object.hasOwn(key, choice) || eligibility.status[choice] === 'eligible')
        && (choice !== 'tie' || eligible >= 2), 'Unavailable result');
      informed={choice,reason,magnitude,uncertainty};
    },
    audit() {
      need(informed,'Lock both judgments before attribution');
      const judged=Object.values(eligibility.status).every(v=>v==='eligible');
      return structuredClone({order,key,copies,locked,eligibility,resources,informed,
        comparison:judged?'record preference only':'inconclusive'});
    },
  };
}
