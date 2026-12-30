// Synthetic reviewer notes. Transcribed separately from the known scripts.
// No path index, proposed handoff or proposed obligations enter this function.
export function reviewNotes(report, body) {
  const cases = [], paths = [];
  const path = (id, defaults = {}, kind = 'build') => paths.push({ id, kind, defaults });
  const required = (id, criterion, part, line, applies, option = null) =>
    cases.push({ id, criterion, line, on: applies.map(path => ({ path, part, option, cited: true })) });
  if (body.includes('Take 48 photographs =>')) {
    path('plain');
    path('short', { recovery: true });
    path('long', { recovery: true, timing: false });
    const all = ['plain', 'short', 'long'], recover = ['short', 'long'], fixed = ['short'];
    if (body.includes('Shared work only.')) {
      path('common', {}, 'subset');
      all.push('common');
    }
    required('capture', 'C1', 'movie', 'Take 48 photographs => The project holds 48 images', all);
    required('edit', 'C2', 'movie', 'Move image 12 between 15 and 16 => Only its position changes', all);
    required('preview', 'C3', 'movie', 'Play from the start => The preview follows the edited order', all);
    required('export', 'C4', 'movie', 'Export a fresh 48-photo scene => The file plays 48 intervals in order', all);
    required('insert', 'C2', 'restore', 'Commit once between 12 and 13 => The new image is 13 of 49', recover, 'recovery');
    required('suspend', 'C4', 'restore', 'Export while suspended, then discard => Both copies contain exactly 48 images',
      recover, 'recovery');
    required('resume', 'C4', 'fixed', 'Commit and export again => The movie has 49 images and 49 intervals', fixed);
    required('stretch', 'C4', 'timer', 'Hold one new shot for three intervals => One edit updates all 51 intervals at playback and export',
      ['long'], 'timing');
  } else if (body.includes('Remove a specimen from the drawer =>')) {
    path('holder');
    path('outline', {}, 'advice');
    required('gap', 'C1', null, 'Remove a specimen from the drawer => The exposed outline is visible', ['outline']);
    required('holder', 'C1', 'box', 'Lift a sample => The empty holder is visible', ['holder']);
  } else if (body.includes('Keep returning failures =>')) {
    path('local');
    required('retry', 'C1', 'worker', 'Keep returning failures => Stop after the second retry', ['local']);
  } else throw Error('New script requires separate reviewer notes');
  return { version: 1, run: report.runId, signed: report.signed_text.sha256, criteria: report.thin_contract.criteria_sha256, paths, cases };
}
