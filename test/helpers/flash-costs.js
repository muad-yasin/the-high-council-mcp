// Private calculation aid only. Quantities come from the actual schedule.
// A missing rate leaves the affected subtotal unknown. No account lookup,
// grant creation, dispatch, tokenization or inference of live eligibility.
import { quotation, units } from '../../src/route-cost.js';
import { requireRoute as need } from '../../src/route-store.js';

const add=(a,b)=>{
  if (a===null || b===null) return null;
  need(units(a+b),'Unrepresentable total');
  return a+b;
};
const blank=()=>({calls:0,clean:0,cleanInput:0,cleanOutput:0,boundInput:0,boundOutput:0,
  expectedClean:0,maximumClean:0,maximum:0});
function fold(rows) {
  const sums=blank();
  for (const row of rows) for (const key of Object.keys(sums)) sums[key]=add(sums[key],row[key]);
  return sums;
}
function group(rows) {
  const by=key=>fold(rows.filter(r=>r.provider===key));
  return {direct:by('openai'),routed:by('openrouter'),handler:by('external'),all:fold(rows)};
}

// Accepted rates use the route ledger's fixed fees and tier units. They
// are illustrative even when every field is present. For this diagnostic
// each seat has one fixed tariff across its calls, including the control.
export function quantities(routes, example={}) {
  const arms={}, known=new Set();
  for (const route of routes) {
    const name=route.method.id;
    need(!Object.hasOwn(arms,name) && route.method.version==='1'
      && (name==='flash-solo' ? route.solo?.rehearsal==='local-only-1'
        : ['flash-a','flash-b'].includes(name) && route.creative?.engineeringAllowance===2
          && route.creative.approved==='standard'), 'Wrong pilot schedule');
    const seats={};
    for (const {id,choices} of route.decisions) {
      const {cost,actor,frame}=choices[0];
      const {provider}=cost.seat;
      need(choices.length===1 && cost.protected && cost.attempts===1,'Uncovered attempt');
      known.add(actor);
      const clean=Number(cost.kind==='solo' || frame.prepared || id.startsWith('panel-1-')
        || id==='build-check-1' || id==='handoff');
      const rate=Object.hasOwn(example,actor)?example[actor]:null;
      const q=rate && quotation({...cost,tariff:rate});
      const row={calls:1,clean,cleanInput:clean*cost.typical.input,cleanOutput:clean*cost.typical.output,
        boundInput:cost.input,boundOutput:cost.output,expectedClean:clean?(q?.expected??null):0,
        maximumClean:clean?(q?.bound??null):0,maximum:q?.maximum??null};
      const prev=seats[actor];
      need(!prev || prev.provider===provider,'Changed provider');
      seats[actor]={provider,...fold(prev?[prev,row]:[row])};
    }
    const rows=Object.values(seats);
    arms[name]={seats,...group(rows)};
  }
  need(Object.keys(example).every(k=>known.has(k)), 'Unknown seat');
  const combine=names=>group(names.flatMap(k=>Object.values(arms[k].seats)));
  const pair=['flash-a','flash-b'];
  need(pair.every(k=>Object.hasOwn(arms,k)),'Both plans required');
  return {live:false,unit:'millionths of USD',arms,pair:combine(pair),
    ...(arms['flash-solo'] && {withSolo:combine([...pair,'flash-solo'])})};
}
