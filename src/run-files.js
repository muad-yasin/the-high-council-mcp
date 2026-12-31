// The one place the MCP server reads or writes a file inside a run folder (0.8.2 item 2; ChatGPT review 1, intake 2026-10-06, F1b/F1c; owner: all of it in 0.8.2).
//
// The threat: a cloned repository can ship runs/<id>/<file> or tasks/<name>.md as a symbolic link, and the MCP tools (read_run_file, run_status, external_prompt, plan_outline,
// list_runs, prepare_stage_prompt, submit_stage, write_task ...) then read or overwrite a file outside the folder the person meant. The harness itself NEVER creates a symbolic
// link in a run folder (grep symlinkSync src: nothing), so the rule is stricter than "stay inside the working directory" (jailRefusal in src/mcp/server.js, which would still let a
// link to .env's neighbour or to another run through, and whose gitignore check refuses every real run file because runs/ is gitignored):
//
//   1. runs/<id> must be a real directory (lstat, not a link) whose real path sits inside the real path of runs/ (runs/ itself may be a link: people move it to another disk).
//   2. Nothing inside it, to a depth of four, may be a symbolic link (a flat run folder plus gates/ and superseded/). One link refuses the whole run for every MCP tool, so the
//      modules the tools call (run-status.js, resume-brief.js, peer-claim.js ...) never see one.
//   3. Every file the server returns or writes is opened with O_NOFOLLOW where the platform has it (Linux, macOS), so a link planted after step 2 fails with ELOOP; on a
//      platform without it (Windows) the lstat in step 2 and in writeRunFile is the check.
//
// Reads return { text } | { missing: true } | { refusal }, never a throw; a refusal carries the words a person reads.
import { committedCopy, decoded } from './submission-record.js';
import { fragment } from './return-path.js';
import { hasRoute, readRoute } from './route-store.js';
import { projectedFile, projectedNames } from './stage-view.js';
import { publicRunFile, publishOnce } from './atomic-publication.js';
import { lstatSync, realpathSync, readdirSync, openSync, closeSync, fstatSync, readFileSync, writeFileSync, renameSync, unlinkSync, constants } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { createHash } from 'node:crypto';

// The run id generator: the ONE copy (0.8.3 M6; it had three identical ones, in src/api.js, src/mcp/server.js and src/tree-start.js). Run ids stay plain ISO timestamps with ":" and "." turned into "-"
// (YYYY-MM-DDTHH-MM-SS-mmmZ; spend.js and the secret scanner key off that exact shape). Uniqueness within a process comes from never handing out the same millisecond twice; ONE module-level counter is now shared by
// every caller in the process (the intended improvement: the three entry points can no longer hand out the same id), and a clash with a run started elsewhere is refused by the CLI (a new run never reuses a folder).
let lastRunMs = 0;
export function nextRunId() {
  lastRunMs = Math.max(Date.now(), lastRunMs + 1);
  return new Date(lastRunMs).toISOString().replace(/[:.]/g, '-');
}

const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
// O_NONBLOCK: opening a FIFO for reading blocks until a writer appears (and for writing until a reader does), which would hang the server; with it the open returns at once and the
// regular-file check below refuses it. On a regular file it changes nothing. (Git cannot ship a FIFO, so this is a local-hardening case; the review found it.)
const NONBLOCK = constants.O_NONBLOCK ?? 0;
const SAFE_NAME = /^[A-Za-z0-9._-]+$/;
const MAX_DEPTH = 4;
const strictlyInside = (root, p) => { const r = relative(root, p); return r !== '' && r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r); };

/** The first symbolic link under `dir` (relative path), looking MAX_DEPTH levels down; null when there is none. */
export function firstSymlink(dir, depth = 0) {
  let names;
  // Fails closed (item 2 review): a folder that cannot be listed is reported as if it held a link, so the run is refused rather than trusted unseen.
  try { names = readdirSync(dir); } catch { return '(unreadable folder)'; }
  for (const n of names) {
    let st;
    try { st = lstatSync(join(dir, n)); } catch { continue; }
    if (st.isSymbolicLink()) return n;
    if (st.isDirectory() && depth < MAX_DEPTH - 1) { const inner = firstSymlink(join(dir, n), depth + 1); if (inner) return join(n, inner); }
  }
  return null;
}

/**
 * What `dir` is, by lstat (a link is NEVER followed): 'folder' (a real directory), 'link' (a symbolic link, dangling or not), 'other' (a file...), 'missing'. THE one run-folder check: trustedRunDir below and every reader
 * that walks runs/ (spendReport, costToday, metricsReport, verdictStats, forecastCost) ask it, so a link is never read as a second run (found 11 Oct 2026; the spend report had followed links since 11 Sep).
 */
export function runFolderKind(dir) {
  let st;
  try { st = lstatSync(dir); } catch { return 'missing'; }
  return st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'folder' : 'other';
}

// An inaccessible or private run is not an ordinary sample. Monetary
// readers must still account for its claims or report unverified spend.
export function ordinaryHistory(dir) {
  try { return !hasRoute(dir); } catch { return false; }
}

/** { dir } for a run folder the server may touch, or { refusal } saying why not ("no such run" when there is none). `dir` is runsDir/run, as callers already build it. */
export function trustedRunDir(runsDir, run) {
  const dir = join(runsDir, run);
  // 0.8.4 F3: the MCP tools pass a checked run id; the tree code passes ids read from a tree record (any string), which are written as fragments unless they are plainly a folder name
  const shownRun = SAFE_NAME.test(String(run)) && !String(run).includes('..') ? run : fragment(run);
  const kind = runFolderKind(dir);
  if (kind === 'link') return { refusal: `refused: runs/${shownRun} is a symbolic link, and the harness never creates one` };
  if (kind !== 'folder') return { refusal: 'no such run' };
  try {
    if (!strictlyInside(realpathSync(runsDir), realpathSync(dir))) return { refusal: `refused: runs/${shownRun} is outside runs/` };
  } catch { return { refusal: 'no such run' }; }
  const link = firstSymlink(dir);
  // 0.8.4 F3: `link` is a name read from the run folder: inside a tool call it is written as a fragment (between the markers of src/return-path.js), anywhere else it is the name itself (the CLI's lines are unchanged)
  if (link) return { refusal: `refused: runs/${shownRun}/${fragment(link)} is a symbolic link, and the harness never creates one in a run folder (remove it, or look at the folder yourself)` };
  return { dir };
}

/** Text of runs/<id>/<name> (a plain file name, no path). */
export function readRunFile(dir, name) {
  if (!publicRunFile(name)) return { missing: true };
  if (typeof name === 'string' && SAFE_NAME.test(name)) {
    try {
      const sealed = projectedFile(readRoute(dir), name);
      if (sealed) return sealed;
    } catch { return { refusal: 'Incomplete route record' }; }
  }
  const file = readLocalFile(dir, name);
  if (!file.refusal && name.endsWith('.md')) {
    const refusal = submissionProblem(dir, name.slice(0, -3), { text: file.text });
    if (refusal) return { refusal };
  }
  return file;
}

export function readLocalFile(dir, name) {
  if (typeof name !== 'string' || !SAFE_NAME.test(name) || name === '.' || name === '..') return { refusal: 'bad file name' };
  // The lstat is the check where the platform has no O_NOFOLLOW (Windows); elsewhere O_NOFOLLOW closes the gap between this line and the open.
  try { if (lstatSync(join(dir, name)).isSymbolicLink()) return { refusal: `refused: ${name} is a symbolic link` }; } catch { /* absent: the open below says so */ }
  let fd;
  try { fd = openSync(join(dir, name), constants.O_RDONLY | NOFOLLOW | NONBLOCK); } catch (e) {
    if (e.code === 'ENOENT') return { missing: true };
    return { refusal: e.code === 'ELOOP' || e.code === 'EMLINK' ? `refused: ${name} is a symbolic link` : `unreadable: ${name} (${e.code})` };
  }
  try {
    if (!fstatSync(fd).isFile()) return { refusal: `refused: ${name} is not a regular file` };
    return { text: readFileSync(fd, 'utf8') };
  } catch (e) { return { refusal: `unreadable: ${name} (${e.code || e.message})` }; } finally { closeSync(fd); }
}

/** Parsed JSON of a run-folder file, or null when it is missing, refused or not JSON (the old readJson contract). */
export function readRunJson(dir, name) {
  const r = readRunFile(dir, name);
  if (r.text === undefined) return null;
  try { return JSON.parse(r.text); } catch { return null; }
}

// An ordinary external answer is still a .md file. Check the first
// committed submission before using it. Never replay a replacement under
// the previous writer's name, or select a winner for an old ambiguous run.
// The private copy is recovery evidence. It does not authorize a retry.
function localJson(dir, name) {
  const part = readLocalFile(dir, name);
  if (part.missing) return null;
  return decoded(part.text);
}

export function submissionProblem(dir, label, observed = {}) {
  const record = localJson(dir, label + '.submission.json');
  const usage = localJson(dir, label + '.usage.json');
  const name = label + '.md';
  const answer = () => Object.hasOwn(observed, 'text') ? observed.text : readLocalFile(dir, name).text;
  if (record === null && !Object.hasOwn(usage ?? {}, 'submissionVersion')) {
    const marker = localJson(dir, label + '.repair.json');
    if (marker && Object.hasOwn(marker, 'submissionSha256')) {
      return `Saved decision for ${name} is incomplete. Repeat only the original repair_reply decision.`;
    }
    // A previous release recorded only a word count and (after use) a
    // short text stamp. They can contradict a file but cannot prove it
    // was the first one. Do not invent a receipt for a historical folder.
    if (usage?.provider !== 'external' || usage.model !== 'session' || usage.usd !== 0
        || usage.usage?.input !== 0 || !Number.isSafeInteger(usage.usage.output)
        || readLocalFile(dir, 'NEEDS-' + name).text === undefined) return null;
    const body = answer();
    const stamp = usage.writtenBy?.text;
    if (typeof body !== 'string' || (body.match(/\S+/g) || []).length !== usage.usage.output
        || (stamp != null && createHash('sha256').update(body).digest('hex').slice(0, 12) !== stamp)) {
      // A-DRAFT
      return `The saved answer for ${name} does not match the earlier submission. Check the original files before continuing.`;
    }
    return null;
  }
  // A-DRAFT. Do not copy any of the competing answers into the error.
  const conflict = `The saved answer for ${name} is incomplete or inconsistent. Keep the files. Try resume_run or --resume on the unchanged run. If it still stops, compare ${label}.submission.json, the original request and the usage with a verified backup.`;
  if (!record && usage?.submissionVersion === 2) {
    return `The answer to ${name} has a usage commitment only. Repeat submit_stage with the exact original content and attribution or restore a verified backup.`;
  }
  if (record?.version === 2) {
    if (record.stage !== label || !committedCopy(record, usage, dir, readLocalFile)) return conflict;
  } else if (record?.version !== 1 || record.stage !== label || typeof record.text !== 'string'
      || (!record.repair && (record.usage?.submissionVersion !== 1 || record.usage.provider !== 'external'))) return conflict;
  if (answer() !== record.text) return conflict;
  if (record.usage === null && record.repair === true) return usage === null ? null : conflict;
  if (!record.usage || typeof record.usage !== 'object' || !usage || typeof usage !== 'object') return conflict;
  // The first cache read adds prompt and sitting stamps. The original
  // declarations, quantities, provider and excerpts still have to match.
  for (const [field, value] of Object.entries(record.usage)) {
    if (!same(value, usage[field]) || (observed.usage && !same(value, observed.usage[field]))) return conflict;
  }
  const added = ['promptHash', 'inputsFingerprint', 'writtenBy', 'persona', 'persona_name',
    'persona_set_sha256', 'model_source', 'persona_set_source'];
  if (record.version === 2 && !record.repair) {
    added.push('submissionSha256');
    if (observed.usage && observed.usage.submissionSha256 !== usage.submissionSha256) return conflict;
  }
  for (const field of Object.keys(usage)) {
    if (!Object.hasOwn(record.usage, field) && !added.includes(field)) return conflict;
  }
  // The cache joins a prior prompt record to the stage's usage. A prompt
  // is never a second source of answer text, declarations or charges.
  for (const field of Object.keys(observed.usage ?? {})) {
    if (!Object.hasOwn(usage, field) && !['provider', 'promptHash', 'inputsFingerprint',
      'writtenBy', 'text_requests', 'persona_note'].includes(field)) return conflict;
  }
  return null;
}

function submissionFiles(dir) {
  try { return projectedNames(dir, readdirSync(dir)); } catch { return []; }
}

export function firstSubmissionProblem(dir, inspect) {
  const labels = new Set();
  for (const name of submissionFiles(dir)) {
    const m = /^([a-z0-9._-]+)\.(?:submission|usage|repair)\.json$/i.exec(name);
    if (m) labels.add(m[1]);
  }
  for (const label of labels) {
    const issue = submissionProblem(dir, label);
    if (issue && !inspect?.(label)) return issue;
  }
  return null;
}

/** Names in the run folder (never a path through a link: the caller has already passed trustedRunDir). */
export function listRunFiles(dir) {
  try { return projectedNames(dir, readdirSync(dir).filter(publicRunFile)); } catch { return []; }
}

/** Writes runs/<id>/<name>, replacing a regular file, never following a link. Returns {} or { refusal }. */
export function writeRunFile(dir, name, content) {
  if (!ordinaryHistory(dir)) return { refusal: 'Unsupported run revision' };
  if (typeof name !== 'string' || !SAFE_NAME.test(name) || name === '.' || name === '..') return { refusal: 'bad file name' };
  const p = join(dir, name);
  try { if (lstatSync(p).isSymbolicLink()) return { refusal: `refused: ${name} is a symbolic link, and nothing was written` }; } catch { /* absent: created below */ }
  let fd;
  try { fd = openSync(p, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NOFOLLOW | NONBLOCK, 0o666); } catch (e) {
    return { refusal: e.code === 'ELOOP' || e.code === 'EMLINK' ? `refused: ${name} is a symbolic link, and nothing was written` : `could not write ${name} (${e.code})` };
  }
  try { writeFileSync(fd, content); return {}; } catch (e) { return { refusal: `could not write ${name} (${e.code || e.message})` }; } finally { closeSync(fd); }
}

let atomicSeq = 0;
/**
 * Like writeRunFile, but ATOMIC: the text goes to a temp file in the same folder (`<name>.tmp-<pid>-<n>`, created exclusively, never through a link) and is renamed over `<name>`, so a reader sees the old file or the whole
 * new one, never a truncated one; a failed write removes the temp file and leaves `<name>` as it was. A symbolic link at `<name>` is refused and nothing is written (as writeRunFile). Returns {} or { refusal }; every refusal names `name`.
 */
export function writeRunFileAtomic(dir, name, content, { ownerOnly = false, createOnly = false } = {}) {
  if (!ordinaryHistory(dir)) return { refusal: 'Unsupported run revision' };
  if (typeof name !== 'string' || !SAFE_NAME.test(name) || name === '.' || name === '..') return { refusal: 'bad file name' };
  const p = join(dir, name);
  try { if (lstatSync(p).isSymbolicLink()) return { refusal: `refused: ${name} is a symbolic link, and nothing was written` }; } catch { /* absent: created below */ }
  if (createOnly) {
    try { publishOnce(dir, name, content, { ownerOnly }); return {}; }
    catch (e) { return { refusal: `could not write ${name} (${e.code || e.message})` }; }
  }
  const tmp = `${p}.tmp-${process.pid}-${atomicSeq++}`;
  let fd;
  try { fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW | NONBLOCK, ownerOnly ? 0o600 : 0o666); } catch (e) {
    return { refusal: `could not write ${name} (${e.code})` };
  }
  try {
    try { writeFileSync(fd, content); } finally { closeSync(fd); }
    renameSync(tmp, p);
    return {};
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* already gone */ }
    return { refusal: `could not write ${name} (${e.code || e.message})` };
  }
}

/**
 * The context files a run.json names, for a reader that must not trust the run folder (MCP; R16): every entry (a comma list, as `--context`) is resolved against `workDir`, must resolve by its real path to a regular file
 * (or, for a folder, to the *.md files in it other than README.md) INSIDE `workDir`, and must not be on the secret denylist (`isDenied`). -> [{ path, title }]: `path` is the REAL path that was checked (what is read is what was
 * checked: a link swapped afterwards is not followed), `title` the name the file was NAMED with (the heading `contextBundleText` gives its section, so the text matches what the run was sealed with, links included).
 * Throws an Error with a plain message for anything else. A context file that is gone throws from realpathSync: deliberate, the caller reads any throw as "not readable from here".
 */
export function contextFilesInside(entries, workDir, isDenied) {
  const root = realpathSync(workDir);
  const out = [];
  const take = (title, real) => {
    if (!strictlyInside(root, real)) throw new Error('a context path in run.json is outside the working folder');
    if (isDenied(relative(root, real)) || isDenied(real)) throw new Error('a context path in run.json matches the secret denylist');
    if (!lstatSync(real).isFile()) throw new Error('a context path in run.json is not a regular file');
    out.push({ path: real, title });
  };
  for (const entry of String(entries).split(',').map(x => x.trim()).filter(Boolean)) {
    const path = resolve(workDir, entry);
    const real = realpathSync(path);
    if (!strictlyInside(root, real)) throw new Error('a context path in run.json is outside the working folder');
    if (lstatSync(real).isDirectory()) { for (const f of readdirSync(real).sort()) if (f.endsWith('.md') && f !== 'README.md') take(f, realpathSync(join(real, f))); }
    else take(path.split('/').pop(), real);
  }
  return out;
}

/**
 * The text of the task file a run.json names, or a refusal. The path comes from run-folder DATA, so it is read only when it is a regular file inside `workDir`, the SERVER's own
 * working folder (never a folder the run.json names: run.json is as untrusted as the path inside it; the review of item 2 showed a hostile `cwd` widened the root to anywhere), by its
 * real path (a link out is refused), and not on the secret denylist (`isDenied`, src/tools.js). A task the person gave from elsewhere is simply not shown.
 */
export function readRecordedTask(taskPath, workDir, isDenied = () => false) {
  if (typeof taskPath !== 'string' || typeof workDir !== 'string' || !taskPath || !workDir) return { refusal: 'no recorded task path or working folder' };
  try {
    const root = realpathSync(workDir);
    const real = realpathSync(resolve(workDir, taskPath));
    if (!strictlyInside(root, real)) return { refusal: `refused: the task path in run.json is outside the working folder` };
    if (isDenied(relative(root, real)) || isDenied(real)) return { refusal: 'refused: the task path in run.json matches the secret denylist' };
    if (!lstatSync(real).isFile()) return { refusal: 'refused: the task path in run.json is not a regular file' };
    return { text: readFileSync(real, 'utf8') };
  } catch (e) { return e.code === 'ENOENT' ? { missing: true } : { refusal: `unreadable: the task path in run.json (${e.code || e.message})` }; }
}
