// Approved language for newly started reviews. Keep the underlying
// templates available for a pending review written in the earlier format.
export const criterionWords = Object.freeze({
  panel: '- Use each listed ID exactly once in "criteria". List item 1 is C1, item 2 is C2, and so on. Write the ID alone in "criterion". Keep the evidence in "evidence".',
  table: '<bare ID, e.g. C1>',
  failure: '<same bare ID for each defect on that item, or the exact unlisted requirement>',
  post: '<bare ID, e.g. C1 for list item 1, or the exact unlisted requirement>',
  reminder: 'Use each listed ID once in "criteria", with evidence. Link each listed failure by that same bare ID. State an unlisted requirement in words.',
});

// Only the authored system is passed in here, before laying out or
// quoting any user content. A drifted template cannot change the question.
export function withCriterionWords(system, kind, ids = criterionWords) {
  const rule = '- Never answer "could this be better?"';
  const fields = kind === 'panel' ? [
    [rule, ids.panel + '\n' + rule],
    ['<the criterion, verbatim>', ids.table],
    ['"criterion": "<verbatim>"', '"criterion": "' + ids.failure + '"'],
  ] : kind === 'debate' ? [['<the criterion it breaks>', ids.post]] : [];
  for (const [from, to] of fields) {
    if (!ids.table || !to || system.split(from).length !== 2) throw new Error('Unknown criterion instructions');
    system = system.replace(from, () => to);
  }
  return system;
}
