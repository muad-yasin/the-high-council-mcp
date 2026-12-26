import test from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../src/route-store.js';
import { studyChanges } from './helpers/flash-interactions.js';
import { reviewed,film } from './helpers/choices-fixture.js';
import { selectedWork } from '../src/selected-work.js';

const unit=(id,reads=[])=>({id,version:'v1',reads,checks:['exercise '+id],behaviour:'local',
  cost:'one copy',permissions:'family only',interfaces:'v1'});
const from={core:'c1',authority:'local-only',body:'p1',
  units:[unit('capture'),unit('recovery'),unit('timing',['recovery']),unit('export',['timing','recovery'])]};
const propose=()=>({...structuredClone(from),body:'p2'});
const evidence=next=>({priorSigned:'p1',independentMap:true,exactBoundary:true,
  mapping:digest([from,next]),holds:[],unresolved:[],coverage:Object.fromEntries(from.units.map(u=>[u.id,
    {independent:true,method:'read exact tests in an isolated review',reviewed:true,body:'p1',unit:digest(u)}]))});

test('each changed interaction reaches dependent work, including removal and versions',()=>{
  for (const field of ['behaviour','cost','permissions','interfaces','checks','reads','version']) {
    const next=propose();
    next.units[1][field]=field==='reads'?['capture']:field==='checks'?['another check']:'different';
    assert.deepEqual(studyChanges(from,next,evidence(next)),{scope:'examine',
      reusable:['capture'],review:['export','recovery','timing'],permission:false});
  }
  const next=propose();
  next.units.splice(2,1);
  next.units.at(-1).reads=['recovery'];
  assert.deepEqual(studyChanges(from,next,evidence(next)).review,['export','timing']);
  const e=evidence(next);
  e.coverage.recovery.independent=false;
  assert.ok(!studyChanges(from,next,e).reusable.includes('recovery'));
  e.coverage.capture.body='other';
  assert.equal(studyChanges(from,next,e).scope,'whole');
});

test('a disputed boundary, changed authority, incomplete inventory or hold needs wider review',()=>{
  for (const change of [(n,e)=>{e.exactBoundary=false;},(n,e)=>{e.independentMap=false;},
    (n,e)=>{e.holds=['original'];},(n,e)=>{e.unresolved=['agency'];},(n,e)=>{e.mapping='prior';},
    n=>{n.authority='remote';},n=>{n.units[0].cost='';},n=>{n.core='another requirement';}]) {
    const next=propose(), proof=evidence(next);
    change(next,proof);
    assert.deepEqual(studyChanges(from,next,proof),{scope:'whole',reusable:[],permission:false});
  }
  const x=reviewed(film());
  assert.throws(()=>x.pick('short',{change:{use:['movie','restore','timer','fixed']}}));
  assert.equal(selectedWork(x.dir,x.ctx).construction,false);
});
