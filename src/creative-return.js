// Private answer formats. A participant can contribute ordinary prose or
// explicitly pass. Silence and a partial object never count as a pass.
import { hasDuplicateKeys } from './json-keys.js';
import { isDeepStrictEqual as same } from 'node:util';
import { decisionNumbersOf, decisionEntryOf } from './decision-entry.js';
import { validateDeliverable } from './partial-deliverable.js';

const prose = s => typeof s === 'string' && s.trim().length > 0;
const only = (item, keys) => Object.keys(item).every(k => keys.includes(k));
export const isPass = row => row?.pass === true && only(row, ['pass']);

function outline(row, criteria) {
  return ['B', 'C'].includes(row.presentation) && prose(row.recommendation) && prose(row.alternative)
    && row.recommendation !== row.alternative && Array.isArray(row.results)
    && row.results.length === criteria.length && row.results.every((r, i) =>
      r?.criterion === criteria[i] && ['work', 'authority', 'assumptions', 'dependencies', 'check'].every(k => prose(r[k])));
}

export function acceptsCreative(rule, text) {
  if (!prose(text) || Buffer.byteLength(text) > rule.bytes) return false;
  if (rule.role === 'writer') {
    const ids = decisionNumbersOf(text);
    return validateDeliverable('build', text).ok && ids.length > 0 && ids.every(i => decisionEntryOf(text, i).choice);
  }
  let row;
  try { row = JSON.parse(text); } catch { return false; }
  if (!row || typeof row !== 'object' || Array.isArray(row) || hasDuplicateKeys(text)) return false;
  switch (rule.role) {
    case 'collaboration': return isPass(row) || (only(row, ['text','settled']) && prose(row.text)
      && (row.settled === undefined || typeof row.settled === 'boolean'));
    case 'peer': {
      if (row.withdrawal !== undefined) {
        const w = row.withdrawal;
        return only(row, ['text', 'withdrawal']) && prose(row.text) && w && typeof w === 'object'
          && only(w, ['id', 'quote', 'reason']) && [w.id, w.quote, w.reason].every(prose);
      }
      if (!row.situation && row.situation !== undefined) return false;
      if (row.situation !== undefined) return only(row, ['text', 'situation']) && prose(row.text)
        && prose(row.situation) && row.text.startsWith(row.situation) && prose(row.text.slice(row.situation.length));
      return isPass(row) || (only(row, ['text']) && prose(row.text));
    }
    case 'core':
      return only(row, ['criteria']) && Array.isArray(row.criteria) && row.criteria.length > 0
        && (rule.fixed.length ? same(rule.fixed, row.criteria) : row.criteria.every(prose));
    case 'outline': return outline(row, rule.criteria) && (!rule.snapshot ||
      ['cost', 'risks', 'dissent', 'choices'].every(k => prose(row[k])));
    default: return isPass(row) || (only(row, ['text']) && prose(row.text));
  }
}
