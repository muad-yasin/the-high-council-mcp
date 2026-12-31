// Pre-release audit 2026-09-23 (FenceToolsRedaction #1-#4, HIGH): one shared secret-pattern
// module (src/secret-patterns.js) behind all three consumers - the task/artifact scanner
// (key-redaction.scanText, `council doctor --scan-artifacts`), the PII gate (`--pii-gate`) and
// tool/fence redaction (tools.redactSecrets). Every provider format below goes through all three.
//
// Fixtures are assembled at runtime from a repeating filler, so no string in this file looks like
// a real key, and no real key appears anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scanText } from '../src/key-redaction.js';
import { scanForPii } from '../src/pii-gate.js';
import { redactSecrets } from '../src/tools.js';

const fill = (n, set = 'aZ3kQ9xB') => Array.from({ length: n }, (_, i) => set[i % set.length]).join('');
const hex = n => fill(n, '0a1b2c3d4e5f6789');
const j = (...parts) => parts.join('');

test('A hidden formatting character must not suppress a finding or leave part of the match in the text', async () => {
  const { findSecrets, redactText, REDACTED } = await import('../src/secret-patterns.js');
  const { assertOutboundClean, SecretShapedPrompt } = await import('../src/outbound-scan.js');
  const fixture = FORMATS.find(([name]) => name === 'GitHub classic')[1];
  const before = 'Safe 🎨\n';
  const after = '\nSafe ending.';
  for (const space of ['\u200B', '\u200D', '\uFEFF', '\u{E0001}']) {
    const value = fixture.slice(0, 3) + space + fixture.slice(3, 10) + space + fixture.slice(10);
    const text = before + value + after;
    const matches = findSecrets(text);
    assert.deepEqual(matches.map(({ start, end }) => [start, end]), [[before.length, before.length + value.length]]);
    assert.equal(redactText(text).text, before + REDACTED + after);
    assert.throws(() => assertOutboundClean('writer', { user: text }), err => err instanceof SecretShapedPrompt && err.findings[0].line === 2);
    assert.ok(scanText(text).length > 0);
    assert.ok(!redactSecrets(text).text.includes(fill(8)));
  }
  const ordinary = 'Two safe emoji 👩‍💻 and a name with a joining character.\n';
  assert.deepEqual(redactText(ordinary), { text: ordinary, redacted: 0 });
});

// [name, text containing the credential, the part that must not survive redaction]
const FORMATS = [
  ['OpenRouter', j('OPENROUTER_API_KEY=', 'sk', '-or-v1-', hex(64)), j('-or-v1-', hex(64))],
  ['OpenRouter, bare', j('key: ', 'sk', '-or-v1-', hex(64)), hex(64)],
  ['OpenAI', j('sk', '-', fill(48)), fill(48)],
  ['OpenAI project', j('sk', '-proj-', fill(40)), fill(40)],
  ['Anthropic', j('sk', '-ant-api03-', fill(40)), fill(40)],
  ['Google AI', j('AI', 'za', fill(35)), fill(35)],
  ['Groq', j('gsk', '_', fill(40)), fill(40)],
  ['Hugging Face', j('hf', '_', fill(34)), fill(34)],
  ['Together', j('TOGETHER_API_KEY=', hex(64)), hex(64)],
  ['Z.ai', j('ZAI_API_KEY=', hex(32), '.', fill(16)), fill(16)],
  ['Mistral', j('MISTRAL_API_KEY=', fill(32)), fill(32)],
  ['GitHub classic', j('gh', 'p_', fill(36)), fill(36)],
  ['GitHub fine-grained', j('github', '_pat_', fill(60)), fill(60)],
  ['Stripe live secret', j('sk', '_live_', fill(24)), fill(24)],
  ['Stripe restricted', j('rk', '_live_', fill(24)), fill(24)],
  ['Bearer header', j('Authorization: Bearer ', fill(40)), fill(40)],
  ['Bearer Groq token', j('curl -H "Bearer ', 'gsk', '_', fill(40), '"'), fill(40)],
  ['PGP private key block', j('-----BEGIN PGP ', 'PRIVATE KEY BLOCK-----\n', fill(60), '\n-----END PGP ', 'PRIVATE KEY BLOCK-----'), fill(60)],
  ['PEM private key', j('-----BEGIN ', 'PRIVATE KEY-----\n', fill(60), '\n-----END ', 'PRIVATE KEY-----'), fill(60)],
  ['URL user:pass', j('postgres://deploy:', fill(20), '@db.internal/app'), fill(20)],
  ['URL empty user', j('redis://:', fill(20), '@cache:6379'), fill(20)],
  ['camelCase AccessToken', j('AccessToken = "', fill(30), '"'), fill(30)],
  ['camelCase openAiApiKey', j('openAiApiKey: "', fill(30), '"'), fill(30)],
];

for (const [name, text, secret] of FORMATS) {
  test(`scanner (key-redaction) flags ${name}, without echoing it`, () => {
    const hits = scanText(text, 'task.md');
    assert.ok(hits.length >= 1, `not flagged: ${name}`);
    assert.equal(JSON.stringify(hits).includes(secret), false);
  });
  test(`PII gate flags ${name} as a secret`, () => {
    const { findings } = scanForPii(text);
    assert.ok(findings.some(f => f.type === 'secret'), `PII gate missed: ${name}`);
  });
  // The two context-only shapes (Together, Mistral) are also caught by redaction through their
  // env-style name.
  test(`redactSecrets removes ${name}`, () => {
    const { text: out, redacted } = redactSecrets(text);
    assert.ok(redacted >= 1, `nothing redacted: ${name}`);
    assert.equal(out.includes(secret), false, `survived redaction: ${name}`);
  });
}

test('a URL password is removed without touching the user name, even when the user contains it', () => {
  const pw = fill(20);
  const { text } = redactSecrets(j('postgres://', pw.slice(0, 6), ':', pw, '@db/app'));
  assert.equal(text, j('postgres://', pw.slice(0, 6), ':[redacted: possible secret]@db/app'));
});

test('the whole Z.ai key goes, not just the part before the dot', () => {
  const { text } = redactSecrets(j('ZAI_API_KEY=', hex(32), '.', fill(16)));
  assert.equal(text, 'ZAI_API_KEY=[redacted: possible secret]');
});

test('ordinary content stays untouched by all three', () => {
  for (const ok of [
    'const apiKey = config.apiKey;',
    'CACHE_KEY=1',
    'Built on commit 405658f9c1a2b3d4e5f6a7b8c9d0e1f2a3b4c5d6.',
    'See runs/2026-09-13T18-01-29-810Z/report.json.',
    `sha256: ${hex(64)}`,
    `md5 ${hex(32)}`,
    'https://example.com/docs/page',
  ]) {
    assert.equal(redactSecrets(ok).redacted, 0, `redaction false positive: ${ok}`);
    assert.deepEqual(scanText(ok, 'notes.md'), [], `scanner false positive: ${ok}`);
  }
});

// German-language keywords (research brief 25, 2026-09-30): the generic named-assignment rules knew
// only English names, so `Passwort: <value>` and `DB_PASSWORT=<value>` passed the outbound scan. Bare
// "Schluessel" (key) is deliberately NOT a keyword, as bare "key" is not one in English: only the
// compounds api_schluessel and zugangsschluessel are.
test('German credential names are caught like the English ones, and a short value stays', () => {
  const v = fill(21);
  for (const line of [`Passwort = "${v}"`, `Passwort: ${v}`, `Kennwort: ${v}`, `DB_PASSWORT=${v}`, `Zugangsdaten: ${v}`, `api_schluessel=${v}`, `Zugangsschluessel: ${v}`]) {
    assert.equal(scanText(line).length, 1, line);
    assert.ok(!redactSecrets(line).text.includes(v), line);
  }
  assert.equal(scanText('Passwort: geheim').length, 0);
});

test('everyday German database and IT words are not credentials', () => {
  for (const line of ['Primärschlüssel: kunden_bestellungen_id_ref', 'Fremdschluessel = bestellung.kunden_nummer_intern', 'Schluesselwort: Datenschutz-Folgenabschaetzung']) {
    assert.equal(scanText(line).length, 0, line);
  }
});

test('context-only examples count as findings with their provider name or an explicit broad scan', async () => {
  const { findSecrets } = await import('../src/secret-patterns.js');
  for (const [provider, value] of [['Mistral', fill(32)], ['Together', hex(64)]]) {
    const named = hits => hits.some(h => h.name.startsWith(provider));
    assert.equal(named(findSecrets(value)), false);
    assert.ok(named(findSecrets(value, { everyContext: true })));
    assert.ok(named(findSecrets(value, { filename: provider.toLowerCase() + '.md' })));
    assert.ok(named(findSecrets(provider + '\n' + value)));
    assert.equal(named(findSecrets(value.slice(1), { everyContext: true })), false);
  }
});
