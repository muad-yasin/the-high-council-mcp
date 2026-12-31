// A keyless check. Takes no source, order, invoices or ratings. A clean
// screen is a request for independent inspection, never evidence of blindness.
import { createHash } from 'node:crypto';
import { hasFormatCode, IGNORABLE_CLASS_SOURCE } from './hidden-chars.js';
const ignorable = new RegExp(IGNORABLE_CLASS_SOURCE, 'u');
const keys = (value,list) => value && Object.keys(value).sort().join() === list;
const valid = t => typeof t === 'string' && !!t.trim();
const cue = /<!--|flash-|the-high-council|council check-lock|fingerprint|draft_id|review_id|ready_for_build|provider charge|amount paid|planning cost|per million|(?:author|issuer):|\b(?:solo|amber|birch|cedar|delta|ember|flint|parzival|overseers?|openai|openrouter|gpt|astra|terra|luna|mistral|glm|deepseek|(?:arm|method) [ab])\b|\b[0-9a-f]{48,}\b|[\u0000-\u0008\u000b-\u001f]/iu;
const marks = [/^#+\s*(?:Locked|Milestones|Final checklist)\b/im,/^(?:- )?check: C\d+/im,
  /^- \[ \]/m,/^\w+ = (?:true|false)$/im,/^### M\d+\s+-/im];
export const identified = s => {
  const view = s.normalize('NFKC');
  return hasFormatCode(view) || ignorable.test(view) || cue.test(view);
};
export function screen(deck) {
  const result = status => ({status, shown:createHash('sha256').update(JSON.stringify(deck)).digest('hex')});
  if (!keys(deck,'cards,criteria') || !Array.isArray(deck.criteria) || !deck.criteria.length
    || !deck.criteria.every(valid) || !Array.isArray(deck.cards) || ![2,3].includes(deck.cards.length)) return result('fields');
  const strings = [...deck.criteria];
  let incomplete = false;
  for (const [i,c] of deck.cards.entries()) {
    if (c?.label !== ['River','Garden','Lantern'][i]) return result('identity');
    if (c.ending === 'incomplete') {
      if (!keys(c,'ending,label,reason') || !valid(c.reason)) return result('fields');
      incomplete = true;
      strings.push(c.reason);
      continue;
    }
    if (!keys(c,'ending,items,label,plan') || !['selected','advice','partial'].includes(c.ending)
      || !valid(c.plan) || !Array.isArray(c.items) || !c.items.length) return result('fields');
    if (c.ending === 'partial') incomplete = true;
    const content = [];
    for (const row of c.items) {
      if (!Array.isArray(row)) return result('fields');
      const [k,v,n] = row;
      const shape = k === 'setting' ? row.length === 3 && typeof n === 'boolean'
        : k === 'check' ? row.length === 2 || row.length === 3 && Number.isInteger(n) && n > 0 && n <= deck.criteria.length
        : ['work','verify','step','start'].includes(k) && row.length === 2;
      if (!shape || !valid(v)) return result('fields');
      content.push(v);
    }
    strings.push(c.plan,...content);
  }
  if (strings.some(identified)) return result('cue');
  // A template can identify a plan even when the instructions have been
  // normalized. Check all fields without altering the original reading copy.
  for (const s of strings) {
    const view = s.normalize('NFKC').replace(/^[ \t]+/gm, '');
    if (marks.some(pattern => pattern.test(view))) return result('format');
  }
  return result(incomplete ? 'incomplete' : 'inspect');
}
