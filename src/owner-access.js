// Process-local and scoped to one directory. A path, an environment
// variable, or data saved in a run cannot grant access to owner passages.
import { AsyncLocalStorage } from 'node:async_hooks';
import { basename, dirname, resolve } from 'node:path';
import { candidateRun } from './run-revision.js';
import { requireRoute as need } from './route-store.js';
import { trustedRunDir } from './run-files.js';
import { reopenDelivery, publishHandoff } from './owner-delivery.js';

const local = new AsyncLocalStorage();
export const currentReader = () => local.getStore();

export function withOwnerReader(dir, context, job) {
  need(candidateRun(context.runRevision), 'Unsupported run revision');
  return local.run({ dir: resolve(dir), context }, job);
}

export function ownerAt(dir, reader = currentReader()) {
  const full = resolve(dir);
  if (!reader || full !== reader.dir) return null;
  need(!trustedRunDir(dirname(full), basename(full)).refusal, 'Unsafe run directory');
  const { context } = reader;
  const { data, files } = reopenDelivery(full, context);
  return {
    data, files,
    summary: () => context.layout.summary(data, files['CHOICES.md']),
    compare(from, to) {
      need(typeof from === 'string' && typeof to === 'string', 'Two reviewed paths required');
      const current = reopenDelivery(full, context, { from, to });
      const ref = current.data.choice?.ref;
      need(ref && ref.review === data.choice?.ref.review && ref.selection === data.choice.ref.selection
        && current.data.id === data.id && current.files['CHOICES.md'], 'Changed choice or unavailable comparison');
      return current.files['CHOICES.md'];
    },
    regenerate() {
      const ref = data.choice?.ref;
      if (!ref || (!data.choice.construction && data.next !== 'recover_handoff')) {
        return { gap: data.choice?.gap ?? data.next };
      }
      need(context.mayRegenerate?.(ref) === true, 'No regeneration authority');
      return publishHandoff(full, context, ref, { regenerate: true });
    },
  };
}

export function ownerStatus(view) {
  return view.data.progress.cancelled ? 'stopped' :
    view.data.progress.complete ? 'done' : 'paused';
}
