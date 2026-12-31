import test from 'node:test';
import assert from 'node:assert/strict';
import { preview } from './helpers/flash-quote.js';

test('illustration separates service fees, billed output, return, reserves and unpriced handler', () => {
  const arm = preview({ councils:1 });
  assert.deepEqual(arm.direct,{calls:28,typical:207000,normal:992040,maximum:3501408});
  assert.deepEqual(arm.routed,{calls:31,typical:108000,normal:500520,maximum:1964312});
  assert.deepEqual([arm.next,arm.maximum-arm.next,arm.returns],[99304,5366416,795432]);
  assert.deepEqual(arm.handler,{clean:6,ceiling:9,price:null});
  const solo = preview({councils:0,solo:true});
  assert.deepEqual([solo.turns,solo.typical,solo.direct.maximum,solo.routed.maximum],[3,171000,592824,0]);
  const pair = preview(), all = preview({solo:true});
  assert.deepEqual([pair.clean,pair.turns,pair.typical,pair.maximum],[36,118,630000,10931440]);
  assert.deepEqual([all.clean,all.turns,all.typical,all.maximum],[39,121,801000,11524264]);
  assert.equal(pair.maximum,arm.maximum*2);
  assert.equal(pair.direct.maximum,7002816);
  assert.equal(all.direct.maximum,7595640);
  assert.equal(all.routed.maximum,3928624);
  assert.equal(all.maximum,pair.maximum+solo.maximum);
  assert.ok(!all.live);
  console.log(JSON.stringify({arm,pair,solo,all}));
});

test('protocol 2 prices all three L1 exchanges for the same two protected endings', () => {
  const arm = preview({ councils:1,version:2 });
  const pair = preview({version:2}), all = preview({version:2,solo:true});
  assert.deepEqual(arm.direct,{calls:36,typical:207000,normal:992040,maximum:4557984});
  assert.deepEqual(arm.routed,{calls:39,typical:108000,normal:500520,maximum:2496600});
  assert.deepEqual([arm.next,arm.maximum-arm.next,arm.returns],[99304,6955280,795432]);
  assert.deepEqual(arm.handler,{clean:6,ceiling:9,price:null});
  assert.deepEqual([pair.clean,pair.turns,pair.typical,pair.maximum],[36,150,630000,14109168]);
  assert.deepEqual([all.clean,all.turns,all.typical,all.maximum],[39,153,801000,14701992]);
  assert.equal(pair.maximum,arm.maximum*2);
  assert.equal(pair.direct.maximum,9115968);
  assert.equal(all.direct.maximum,9708792);
  assert.equal(all.routed.maximum,4993200);
  assert.throws(()=>preview({version:3}),/Unsupported/);
  console.log(JSON.stringify({version:2,arm,pair,all}));
});
