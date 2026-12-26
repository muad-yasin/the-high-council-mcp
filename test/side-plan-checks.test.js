import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bodyOfDelivered } from '../src/tree-split.js';
import { planChecksOf } from '../src/plan-checks.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (cwd, ...args) => {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: cwd }, timeout: 90000,
  });
  assert.equal(r.status, 0, r.error?.message ?? r.stdout + r.stderr);
};
const read = path => readFileSync(path, 'utf8');
const sandbox = () => mkdtempSync(join(tmpdir(), 'side-plan-'));
const check = (dir, task) => {
  const report = JSON.parse(read(join(dir, 'report.json')));
  const plan = bodyOfDelivered(read(join(dir, 'deliverable.md')), report.delivered_text).body;
  assert.ok(plan.length > 0);
  assert.deepEqual(report.plan_checks, planChecksOf({ plan, task }));
  return report;
};

test('init records the checks of its own plan', () => {
  const root = sandbox();
  run(root, 'init', '--yes');
  const dir = join(root, 'runs', readdirSync(join(root, 'runs'))[0]);
  const report = JSON.parse(read(join(dir, 'report.json')));
  check(dir, read(join(root, report.task)));
});

for (const kind of ['rematch', 'replay']) {
  test(kind + ' recomputes findings from the actual plan without copying an earlier verdict', () => {
    const root = sandbox();
    mkdirSync(join(root, 'tasks'));
    const task = 'Plan a small cache.\n\n```js\n// test/count.test.js\nimport { widgetCount } from "widgets";\nwidgetCount();\n```\n';
    writeFileSync(join(root, 'tasks', 'x.md'), task);
    run(root, '--chain', 'mock', '--task', 'tasks/x.md');
    const id = readdirSync(join(root, 'runs'))[0];
    const dir = join(root, 'runs', id);
    const original = check(dir, task);
    assert.ok(original.plan_checks.test_identifiers.findings.some(f => f.message.includes('widgetCount')));
    original.plan_checks.test_identifiers = { ran: true, findings: [] };
    const meta = JSON.stringify(original);
    writeFileSync(join(dir, 'report.json'), meta);
    const suffix = kind === 'rematch' ? '4' : '2026-09-24';
    run(root, '--' + kind, join('runs', id), kind === 'rematch' ? '--rematch-seed' : '--replay-date', suffix);
    const sibling = dir + '.' + kind + '-' + suffix;
    const next = check(sibling, task);
    assert.ok(next.plan_checks.test_identifiers.findings.some(f => f.message.includes('widgetCount')));
    assert.match(read(join(sibling, 'WARNINGS.md')), /test_identifier_unmentioned: .*widgetCount/);
    assert.equal(read(join(dir, 'report.json')), meta);
  });
}

import { chmodSync, statSync, symlinkSync } from 'node:fs';
import { recordPlanChecks } from '../src/record-plan-checks.js';
const identifierExample = {
  task: 'Check the widget.\n\n```js\n// test/a.test.js\nimport { widgetCount } from "widgets";\nwidgetCount();\n```\n',
  plan: 'Plan an unrelated cache.',
};

test('repeating a handoff keeps earlier warnings and adds each new finding only once', () => {
  const dir = sandbox();
  const file = join(dir, 'WARNINGS.md');
  writeFileSync(file, 'older warning');
  recordPlanChecks(dir, identifierExample);
  const updated = read(file);
  assert.match(updated, /^older warning\n- test_identifier_unmentioned: .*widgetCount/);
  const ino = statSync(file).ino;
  recordPlanChecks(dir, identifierExample);
  assert.equal(read(file), updated);
  assert.equal(statSync(file).ino, ino);
});

test('a refused warning file produces the existing log line and no write through the link', { skip: process.platform === 'win32' }, () => {
  const dir = sandbox();
  const outside = join(sandbox(), 'private');
  writeFileSync(outside, 'untouched');
  symlinkSync(outside, join(dir, 'WARNINGS.md'));
  const logs = [];
  recordPlanChecks(dir, { ...identifierExample, log: line => logs.push(line) });
  assert.deepEqual(logs, ['  plan_checks: not recorded (refused: WARNINGS.md is a symbolic link)']);
  assert.equal(read(outside), 'untouched');
});

test('a fresh warning never widens the permissions of an existing private file', { skip: process.platform === 'win32' }, () => {
  const dir = sandbox();
  const file = join(dir, 'WARNINGS.md');
  writeFileSync(file, 'older warning');
  chmodSync(file, 0o600);
  const mod = new URL('../src/record-plan-checks.js', import.meta.url).href;
  const code = `import { recordPlanChecks } from ${JSON.stringify(mod)};
    process.umask(0o022);
    recordPlanChecks(process.cwd(), ${JSON.stringify(identifierExample)});`;
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', code], {
    cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir }, timeout: 10000,
  });
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.match(read(file), /test_identifier_unmentioned: .*widgetCount/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});
