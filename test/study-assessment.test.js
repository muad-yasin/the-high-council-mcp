import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sealLabels, arrange } from '../src/study-reading.js';
import { screen } from '../src/study-screen.js';
import { axes, studyLog } from '../src/study-assessment.js';
import { digest } from '../src/route-store.js';

// No judgments. A lock with an unknown result is still a lock.
const unavailable='Independent evidence pending.';
function practice(incomplete=false) {
  const dir=mkdtempSync(join(tmpdir(),'clerk-'));
  const pair='v2-'+'f'.repeat(32);
  const order=['b','a'];
  const { secret, display }=sealLabels(pair,order);
  const scope={ display, members:order.map(k=>({run:pair+'-flash-'+k})) };
  const entry={ plan:'Keep the family photos local.',instructions:'Check playback offline.',ending:'advice' };
  const originals={a:entry,b:incomplete==='partial'?{...entry,ending:'partial'}:incomplete ? {ending:'incomplete',reason:'No finished result.'} : entry};
  const proof=arrange(secret,scope,originals,['Play the movie.']);
  const payloads={
    inspection:{screen:screen(proof.deck),independent:null,evidence:'Desk exercise only.'},
    initial:{choice:'inconclusive',reason:'No person judged the plans.',uncertainty:unavailable,
      comparison:'Requested pair.',magnitude:'unknown',change:unavailable,surprise:unavailable,
      retain:unavailable,guesses:unavailable,priorExposure:'Familiar exercise',scores:{}},
    checks:{},
    informed:{choice:'inconclusive',reason:unavailable,uncertainty:unavailable,comparison:'Same pair.',magnitude:'unknown'},
  };
  for (const {label} of proof.deck.cards) {
    payloads.initial.scores[label]={
      next:unavailable,passage:unavailable,decline:unavailable,retained:unavailable,undo:unavailable,
      simpler:unavailable,counterexample:unavailable,verify:unavailable,
      ratings:Object.fromEntries(axes.map(k=>[k,{rating:null,evidence:unavailable}])) };
    payloads.checks[label]={ checks:{hardConstraints:null,authority:null,review:null,feasibility:null,independence:null,
      evidence:unavailable},resources:Object.fromEntries(
      'gross credit cash routed handler total outstanding tokens attempts latency manual context'.split(' ').map(k=>[k,unavailable])) };
  }
  const first=digest(proof);
  let current=first;
  const put=(step,override,head=current)=>{
    const event=step ? {step,payload:override??payloads[step]} : undefined;
    const value=studyLog(dir,{proof,secret,scope,originals},head,event);
    current=value.head;
    return value;
  };
  return {dir,put,first,payloads,secret,proof};
}

test('reopen in order, lock the practice non-result before costs and again before attribution',()=>{
  const {put,first,payloads,secret}=practice();
  assert.throws(()=>put('checks'));
  assert.throws(()=>put('initial'));
  assert.throws(()=>put('inspection',{...payloads.inspection,independent:false}));
  assert.equal(put('inspection').next,'initial');
  assert.throws(()=>put('initial',{...payloads.initial,choice:'tie',between:['River','Garden']}));
  const blind=put('initial');
  assert.deepEqual(Object.keys(blind),['head','next']);
  assert.throws(()=>put('initial'));
  assert.throws(()=>put('informed'));
  assert.throws(()=>put('checks',null,first));
  const leaked=structuredClone(payloads.checks);
  leaked.River.resources.gross='OpenAI';
  assert.throws(()=>put('checks',leaked));
  const evidence=put('checks');
  assert.equal(evidence.status.Garden,'unknown');
  assert.ok(!evidence.attribution && !JSON.stringify(evidence).includes(secret.salt));
  assert.throws(()=>put('informed',{...payloads.informed,choice:'Garden'}));
  const recorded=put('informed');
  assert.equal(recorded.comparable,false);
  assert.deepEqual(recorded.attribution,secret);
  recorded.initial.scores.River.next='new';
  assert.deepEqual(put().initial,payloads.initial);
  assert.throws(()=>put('informed'));
});

test('record incomplete results and refuse unsubstantiated ratings, altered copies or a changed lock',()=>{
  const {put,payloads,proof,dir,secret}=practice(true);
  assert.equal(payloads.inspection.screen.status,'incomplete');
  const label=Object.keys(secret.key).find(k=>secret.key[k]==='b');
  put('inspection');
  const wrong=structuredClone(payloads.initial);
  wrong.scores[label].ratings.discovery.rating=0;
  assert.throws(()=>put('initial',wrong));
  assert.throws(()=>put('initial',{...payloads.initial,choice:label}));
  assert.throws(()=>put('initial',{...payloads.initial,choice:'tie',between:['River','Garden']}));
  put('initial');
  assert.equal(put('checks').status[label],'incomplete');
  const file=join(dir,'initial.json');
  writeFileSync(file,readFileSync(file,'utf8').replace('No person','One person'));
  assert.throws(()=>put('informed'));
  proof.deck.cards[0].label='X';
  assert.throws(()=>put(),/Changed reading material/);
});

test('a partial instruction set remains visible and cannot become eligible',()=>{
  const {put,proof,payloads}=practice('partial');
  const label=proof.deck.cards.find(c=>c.ending==='partial').label;
  assert.ok(proof.deck.cards.find(c=>c.label===label).items.length>0);
  put('inspection');
  put('initial');
  // Force the technical flags high. Even then the unfinished material
  // cannot qualify. No owner preference is entered in this exercise.
  const checks=payloads.checks[label].checks;
  for(const key of Object.keys(checks)) if(key!=='evidence') checks[key]=true;
  assert.equal(put('checks').status[label],'incomplete');
  assert.equal(put('informed').comparable,false);
  assert.equal(payloads.inspection.screen.status,'incomplete');
});

test('screen the entire reading copy for boilerplate, hidden markers and unusable actions',()=>{
  const {proof}=practice();
  for(const place of ['plan','work','criterion']){
    for(const cue of ['## Final checklist','- check: C1 | Keep local','### M2 - Result']){
      const d=structuredClone(proof.deck);
      if(place==='plan') d.cards[0].plan+='\n'+cue;
      if(place==='work') d.cards[0].items[0][1]+='\n'+cue;
      if(place==='criterion') d.criteria[0]+='\n'+cue;
      assert.equal(screen(d).status,'format',place);
    }
  }
  for(const cue of ['a\u034fstra','a\uFE0Fstra','a\u200Bstra','ＡＳＴＲＡ']){
    const d=structuredClone(proof.deck);
    d.cards[0].plan+='\n'+cue;
    assert.equal(screen(d).status,'cue');
  }
  const d=structuredClone(proof.deck);
  d.cards[0].items.push(['work',' ']);
  assert.equal(screen(d).status,'fields');
});
