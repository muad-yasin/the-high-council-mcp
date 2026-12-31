// Private, single-clerk append-only protocol. No vote can authorize work.
// Keep each returned digest with an independent custodian before proceeding.
// A file checksum alone cannot witness time, independence, identity or consent.
import { closeSync, openSync, fsyncSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { digest, requireRoute as need, readRegular } from './route-store.js';
import { verifyDeck } from './study-reading.js';
import { screen, identified } from './study-screen.js';

export const axes = Object.freeze(['discovery','correctness','feasibility','intent','simplicity','agency','action']);
const sequence = ['inspection','initial','checks','informed'];
const measures = ['equivalent','modest','significant','substantial','extraordinary','transformative','unknown'];
const gates = ['hardConstraints','authority','review','feasibility','independence'];
const burden = ['gross','credit','cash','routed','handler','total','outstanding','tokens','attempts','latency','manual','context'];
const match = (row, fields) => !!row && same(Object.keys(row).sort(),[...fields].sort());
const noted = t => typeof t === 'string' && !!t.trim();
const notes = (r,fields) => fields.every(k=>noted(r?.[k]));

// Keep an unfinished handoff in the record. Technical flags cannot finish it.
const finished = ending => ending === 'selected' || ending === 'advice';

function checkChoice(r, cards, eligibility) {
  const ok = cards.filter(c=>eligibility ? eligibility[c.label] === 'eligible' : finished(c.ending))
    .map(c=>c.label);
  need(notes(r,['reason','uncertainty','comparison']) && measures.includes(r.magnitude)
    && (['neither','inconclusive'].includes(r.choice) || ok.includes(r.choice)
      || (r.choice === 'tie' && Array.isArray(r.between) && r.between.length >= 2 &&
        new Set(r.between).size === r.between.length && r.between.every(k=>ok.includes(k)))), 'Unavailable preference');
  if (eligibility) return;
  need(notes(r,['change','surprise','retain','guesses','priorExposure'])
    && match(r.scores,cards.map(c=>c.label)), 'Missing first reading');
  for (const {label,ending} of cards) {
    const row = r.scores[label];
    need(notes(row,['next','passage','decline','retained','undo','simpler','counterexample','verify'])
      && match(row.ratings,axes), 'Missing reading evidence');
    for (const a of axes) {
      const item = row.ratings[a];
      need(noted(item?.evidence) && (!finished(ending) ? item.rating === null :
        [null,0,1,2].includes(item.rating)), 'Unsubstantiated rating');
    }
  }
}

function qualify(r,cards) {
  need(match(r,cards.map(c=>c.label)), 'Unmatched independent evidence');
  const status = {};
  for (const {label,ending} of cards) {
    const data = r[label];
    const flags = gates.map(k=>data?.checks?.[k]);
    need(match(data,['checks','resources']) && match(data.checks,[...gates,'evidence'])
      && flags.every(x=>[null,true,false].includes(x)) && noted(data.checks.evidence)
      && match(data.resources,burden) && notes(data.resources,burden)
      && ![data.checks.evidence,...Object.values(data.resources)].some(identified), 'Unusable independent evidence');
    status[label] = !finished(ending) ? 'incomplete' : flags.includes(false) ? 'failed'
      : flags.includes(null) ? 'unknown' : 'eligible';
  }
  return status;
}

function apply(state,proof,step,payload) {
  const { deck } = proof;
  if (step === 'inspection') {
    const audit = screen(deck);
    need(same(payload.screen,audit) && ['inspect','incomplete'].includes(audit.status)
      && noted(payload.evidence) && (payload.independent === true || payload.independent === null),
    'Presentation held');
    state.practice = payload.independent === null;
  } else if (step === 'checks') state.status = qualify(payload,deck.cards);
  else {
    checkChoice(payload,deck.cards,step === 'informed' ? state.status : null);
    if (state.practice) need(payload.choice === 'inconclusive','Practice has no owner vote');
  }
  state[step] = structuredClone(payload);
}

// Use one new private directory per sealed comparison, outside run roots.
// The custodian supplies the latest receipt on every transition and reopen.
// A torn write or a mismatch is a hold for independent inspection.
export function studyLog(directory, enrollment, expected, event) {
  const { proof, secret, scope, originals } = enrollment;
  verifyDeck(proof,secret,scope,originals);
  const stat=statSync(directory);
  need(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077)
    && realpathSync(directory)===directory, 'Unsafe clerk folder');
  let head=digest(proof), at=0, index=0;
  const state={};
  const file=step=>join(directory,step+'.json');
  for (const step of sequence) {
    const raw=readRegular(file(step));
    if (raw===null) continue;
    const row=JSON.parse(raw);
    need(step===sequence[index] && row.step===step && row.previous===head && Number.isSafeInteger(row.at)
      && row.at>=at && raw===JSON.stringify(row), 'Invalid study history');
    apply(state,proof,step,row.payload);
    head=digest(row);
    at=row.at;
    index++;
  }
  need(expected === head,'Stale clerk receipt');
  if (event) {
    const {step,payload}=event;
    const now=Date.now();
    need(index<sequence.length && step===sequence[index] && now>=at, 'Out of order');
    const row={ step, at:now, previous:head, payload:structuredClone(payload) };
    const raw=JSON.stringify(row);
    need(same(JSON.parse(raw),row),'Invalid fields');
    apply(state,proof,step,row.payload);
    const fd=openSync(file(step),'wx',0o600);
    try { writeFileSync(fd,raw); fsyncSync(fd); } finally { closeSync(fd); }
    const parent=openSync(directory,'r');
    try { fsyncSync(parent); } finally { closeSync(parent); }
    head=digest(row);
    index++;
  }
  if (index < sequence.length) return {head, next:sequence[index],
    ...(state.checks && {status:state.status,evidence:state.checks})};
  const comparable=!state.practice && Object.values(state.status).every(v=>v==='eligible');
  return {head, next:null, ...state, comparable, attribution:structuredClone(secret)};
}
