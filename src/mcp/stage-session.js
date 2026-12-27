// A private participant gets only the operations needed for the issued
// ticket. Reuse existing names. No ordinary command is registered here.
import { z } from 'zod';
import { wrapResult } from './untrusted.js';

export function offerStageTools(server, client, text) {
  const base = { run: z.string(), stage: z.string() };
  const offer = (name, fields, act) => {
    server.registerTool(name, { description: client.layout[name], inputSchema: fields }, async args => {
      try {
        const value = await act(args);
        // In the invoking session both readers return the actual prompt.
        // Match the envelope measured before releasing the first page.
        return client.resumeRun && (name === 'prepare_stage_prompt' || name === 'external_prompt')
          ? wrapResult('external_prompt',text(value)) : text(value);
      }
      catch { return text({ error: 'Unavailable stage' }); }
    });
  };
  offer('run_status', { run: base.run, stage: base.stage.optional() }, a => client.status(a.run, a.stage));
  offer('external_prompt', { ...base, max_chars: z.number().int().min(500).optional(),
    part: z.number().int().positive().optional() }, a => {
    if (a.part && !a.max_chars) throw new Error('Invalid page');
    return client.view(a.run, a.stage, { maxChars: a.max_chars, part: a.part });
  });
  if (client.repair) {
    offer('repair_reply', { ...base, text: z.string().optional(), decline: z.boolean().optional(),
      restore_rows: z.array(z.number().int().positive()).max(200).optional(),
      ids: z.array(z.object({ from: z.string().max(64), to: z.string().max(64) })).max(200).optional() }, client.mend);
  } else {
    offer('prepare_stage_prompt', base, a => client.view(a.run, a.stage));
    offer('submit_stage', { ...base, content: z.string() }, client.submit);
    if (client.resumeRun) offer('resume_run', { run: base.run }, a => client.resumeRun(a.run));
  }
}
