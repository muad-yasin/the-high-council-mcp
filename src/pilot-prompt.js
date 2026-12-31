// Private control. Measure the text the invoking client receives, including
// the directions, integrity footer, quoted data notice and JSON escaping.
// Provider requests still use their own wire and input limits.
import { digest, requireRoute as need } from './route-store.js';
import { renderStagePage } from './stage-instructions.js';
import { wrapResult } from './mcp/untrusted.js';
import { SESSION_LAYOUT } from './pilot-terms.js';
import { sessionChoice } from './handling.js';

export function measureReading(run, layout, choice, prompt, {maxChars, part=1}={}) {
  need(digest(layout) === SESSION_LAYOUT && sessionChoice(choice), 'Invalid session frame');
  // The actual ticket never enters the client view. The approved directions
  // are static for this protocol and do not depend on the ticket.
  const request = { ...prompt, stage:choice.stage, channel:'mcp', packetOnly:true, answerWith:{ tool:'submit_stage' } };
  const { ticket, ...whole } = renderStagePage(request, () => layout.directions);
  const chars = Array.from(whole.prompt);
  const width = maxChars ?? chars.length;
  need(Number.isSafeInteger(width) && width > 0 && (maxChars == null || width >= 500), 'Invalid page');
  const parts = Math.ceil(chars.length / width);
  need(Number.isSafeInteger(part) && part > 0 && part <= parts, 'Invalid page');
  const { cost } = choice;
  let bytes = 0, page;
  // Check a complete reading at this width before returning even the first
  // page. Repeated notices and the per-page overhead count every time.
  for (let i=1; i<=parts; i++) {
    const value = { run, ...whole, part:i, parts,
      prompt:chars.slice((i-1)*width, i*width).join('') };
    const result = wrapResult('external_prompt', { content:[{ type:'text', text:JSON.stringify(value) }] });
    const text = result.content[0].text;
    const shown = JSON.parse(text);
    need(shown.prompt === value.prompt && !shown.hidden_removed
      && shown.untrusted_fields?.includes('prompt'), 'Changed session rendering');
    bytes += Buffer.byteLength(text);
    if (i === part) page = value;
  }
  const bound = bytes + parts * cost.overhead;
  need(Number.isSafeInteger(bound) && bound <= cost.input, 'Pilot context exhausted');
  return { page, bytes, bound, parts, output:cost.output };
}
