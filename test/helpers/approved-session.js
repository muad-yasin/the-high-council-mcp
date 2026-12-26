// This process runs isolated fixtures only. Replace just the build gate,
// not any controller, access check, receipt, pilot grant or live sender.
import { registerHooks } from 'node:module';
const source = new URL('../../src/run-revision.js', import.meta.url).href;
registerHooks({
  resolve(name, context, next) {
    if (context.parentURL === source && name === './inactive-boundary.js') {
      return { shortCircuit: true, url: new URL('./approved-build.js', import.meta.url).href };
    }
    return next(name, context);
  },
});
