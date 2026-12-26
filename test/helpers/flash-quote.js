// Arithmetic exercise ONLY. Rates intentionally do not name a model,
// account or endpoint. All values in millionths of a US dollar.
import { quotation } from '../../src/route-cost.js';
import { terms } from './route-fixture.js';

const limits = {
  creative: [32768,16384,3000,3000],
  engineering: [65536,16384,12000,6000],
  solo: [65536,32768,24000,8000],
};
export function illustration(kind, routed) {
  const [input,output,i,o] = limits[kind];
  const rate = routed ? 500000 : 1000000;
  return terms(1000, { input, output, typical: { input: i, output: o }, kind, protected: true,
    tariff: { ...terms(1000).tariff, version: 'example-only',
      tiers: [{ from: 0, input: rate, write: rate, output: rate*4 }] } });
}

export function preview({ councils = 2, solo = false, version = 1 } = {}) {
  const rows = [];
  if (![1,2].includes(version) || ![0,1,2].includes(councils) || typeof solo !== 'boolean') throw Error('Unsupported trial');
  const append = (branch, kind, direct, routed, clean) => {
    for (const [n,count] of [direct,routed].entries()) for (let i=0;i<count;i++) {
      const rate = illustration(kind,n===1);
      const { expected, bound } = quotation(rate);
      rows.push({ branch, kind, routed: n===1, clean, expected, bound });
    }
  };
  for (let i=0;i<councils;i++) {
    append('opening through peer','creative',6,6,true);
    append('first panel','engineering',3,3,true);
    append('second panel','engineering',3,3,false);
    const exchange = version===2 ? 20 : 12;
    append('exchange','engineering',exchange,exchange,false);
    append('return','engineering',3,6,false);
    append('final read','engineering',1,1,false);
  }
  if (solo) append('solo','solo',3,0,true);
  const sum = (field, take=()=>true) => rows.reduce((a,r)=>a+(take(r) ? r[field] : 0),0);
  const parts = [false,true].map(route => {
    const matches = r => r.routed === route;
    return { calls: rows.filter(matches).length, typical: sum('expected',r=>matches(r)&&r.clean),
      normal: sum('bound',r=>matches(r)&&r.clean), maximum: sum('bound',matches) };
  });
  return { direct: parts[0], routed: parts[1], turns: rows.length, clean: rows.filter(r=>r.clean).length,
    typical: sum('expected',r=>r.clean), maximum: sum('bound'), returns: sum('bound',r=>r.branch==='return'),
    next: rows[0]?.bound, handler: { clean: councils*6, ceiling: councils*9, price: null }, live: false };
}
