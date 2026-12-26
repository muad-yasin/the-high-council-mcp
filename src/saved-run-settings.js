// Traversal and expression belong to the sitting that chose them. A side
// run reads today's roster, never the original answers or further approvals.
import { chainFileFormOf, decidePersonaForm } from './persona-form.js';
import { PERSONA_FORMS } from './judge-persona.js';
import { ladderOf } from './ladder.js';
import { isOverseerChain, roundLimitsOf } from './overseer-rounds.js';

const own = (o, k) => o != null && Object.hasOwn(o, k);

export function personaForRun(config, meta, typed) {
  const saved = ['persona_form', 'persona_form_default'].filter(key => own(meta, key));
  const form = meta?.[saved[0]];
  if (saved.length) {
    if (saved.length !== 1 || !PERSONA_FORMS.includes(form)) {
      return { refusal: 'The saved seat persona form is missing or inconsistent. Check run.json before continuing.' };
    }
    const check = decidePersonaForm(config, { typed: form, saved: form, resumed: true });
    if (check.refusal || !PERSONA_FORMS.includes(chainFileFormOf(config))) {
      return { refusal: `This run uses the ${form} form. Restore the chain's seat_personas settings and named seats before continuing.` };
    }
    if (form === 'voice' && Array.isArray(config.seats?.proposers)
        && config.seats.proposers.some(p => typeof p?.role?.persona === 'string')) {
      return { refusal: 'This run uses the voice form. A proposer in the current chain has role.persona. Restore a compatible chain before continuing.' };
    }
  }
  // Old runs without either field retain the previous file-based behavior.
  return decidePersonaForm(config, { typed, saved: form, resumed: Boolean(meta) });
}

export function personaRecord(decision) {
  if (decision.record) return { persona_form: decision.form };
  const form = chainFileFormOf(decision.config);
  return PERSONA_FORMS.includes(form) ? { persona_form_default: form } : {};
}

export function ladderEstimateConfig(config, chosen) {
  if (!chosen || chosen.credit || chosen.exchange) return config;
  const { block, visits } = chosen;
  if (config.ladder?.block === block && config.ladder.visits === visits) return config;
  // Do not change the config used by the original run or its cache.
  const { maxOverseerRounds, layerRevisions, ...rest } = config;
  return { ...rest, ladder: { block, visits } };
}

// The gate keeps the original chain-file hash. Bind any effective ladder and
// persona separately, including a changed CLI bound on a pending resume.
export function settingsForScope(config, typedReads, selected = config?.ladder) {
  const form = chainFileFormOf(config);
  const ladder = ladderOf(selected);
  if (!form && !ladder) return null;
  return { form, ladder, reads: ladder ? typedReads ?? null : null };
}

export function sideSettings(raw, meta) {
  const decision = personaForRun(raw, meta);
  if (decision.refusal) throw new Error(decision.refusal);
  const { config } = decision;
  const record = {};
  for (const key of ['persona_form', 'persona_form_default']) {
    if (own(meta, key)) record[key] = meta[key];
  }
  const typedReads = own(meta, 'ladderRounds') ? meta.ladderRounds : null;
  if (!own(meta, 'ladder') && !own(meta, 'ladderRounds')) {
    return { config, record, typedReads };
  }
  const saved = meta.ladder;
  const ladder = ladderOf(saved);
  if (!ladder || !Number.isSafeInteger(saved.block) || !Number.isSafeInteger(saved.visits)
      || (own(meta, 'ladderRounds') && !(Number.isSafeInteger(typedReads) && typedReads > 0))
      || !isOverseerChain(roundLimitsOf(config))
      || !Array.isArray(config.seats?.critics)
      || new Set(config.seats.critics.map(c => c.layer)).size !== 3
      || config.seats.critics.some(c => ![1, 2, 3].includes(c.layer))) {
    throw new Error('The saved ladder settings do not fit this chain. Check run.json and the three review layers.');
  }
  if (ladder.credit || ladder.exchange) {
    throw new Error('A fresh side run cannot reuse credited passes or the former ladder exchange setting. No side run was started.');
  }
  // A fresh run keeps the typed bound. Extensions, gates and individual
  // next-pass choices belong only to the original run.
  record.ladder = ladder;
  if (typedReads !== null) record.ladderRounds = typedReads;
  return { config: ladderEstimateConfig(config, ladder), record, typedReads };
}
