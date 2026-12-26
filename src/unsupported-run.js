// These keys select no public option. Do not silently drop a request
// for a different program and spend its budget on the ordinary route.
const names = ['creative', 'creativity', 'creativeMethod', 'creative_method',
  'creativeMode', 'creative_mode', 'runRevision', 'run_revision', 'flash', 'pilot'];

export const unsupported = 'Unsupported run revision';

export function unsupportedRun(input) {
  return !!input && names.some(key => {
    if (!Object.hasOwn(input, key)) return false;
    const value = input[key];
    return value != null && value !== false && value !== 'off';
  });
}

export function requireOrdinaryOptions(input) {
  if (unsupportedRun(input)) throw new TypeError(unsupported);
}
