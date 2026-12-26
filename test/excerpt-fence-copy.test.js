import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fenceFor } from '../src/fence.js';
import { excerptsBlock } from '../src/roles.js';
import { excerptsBlock as held } from './held-prompts/held-084-a.js';

// Item 179. The release copy avoids the fence.js -> held-roles.js cycle.
// Exercise what the caller sees. A change to either delimiter must be reviewed.
test('recorded excerpt delimiters track the shared fence rule at both ends', () => {
  for (const n of [0, 1, 2, 3, 4, 5, 6, 8, 63, 512, 4096]) {
    const ticks = '`'.repeat(n);
    for (const text of [ticks, ticks + '\nxx\n``\n' + ticks, '👋' + ticks + 'x\r\n', '   ']) {
      const row = { id: 'check-1', path: 'example.md', source_kind: 'task_input', requested_by: 'seat', text };
      const arg = { entries: [row] };
      const actual = excerptsBlock(arg);
      assert.equal(actual, held(arg));
      const fence = fenceFor(text);
      assert.equal(fence, '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(m => m[0].length + 1))));
      assert.ok(actual.endsWith('\n\n' + fence + '\n' + text + '\n' + fence
        + (text.trim() ? '' : '\nThese lines hold no text.')));
    }
  }
});
