import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const reader=fileURLToPath(new URL('./flash-artifact-read.js',import.meta.url));
export function readAction(plan,work) {
  const child=spawnSync(process.execPath,[reader,'--fixture-read'],{
    encoding:'utf8',timeout:15000,input:JSON.stringify({plan,work}),env:{PATH:process.env.PATH}});
  assert.equal(child.status,0,child.stderr);
  return JSON.parse(child.stdout);
}
