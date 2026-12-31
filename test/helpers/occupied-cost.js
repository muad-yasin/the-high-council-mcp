// Preload only in a disposable post-run test. A known file at this name
// now stops the call before reservation. Restore the original late EEXIST
// condition at the first attempt to create the directory after the reply.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join, relative, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';

if (['digest', 'handoff', 'contract'].includes(process.argv[2]) && basename(process.argv[1]) === 'cli.js') {
  const within = (dir, root) => {
    const rel = relative(root, dir);
    return rel && !rel.startsWith('..') && !isAbsolute(rel);
  };
  const make = fs.mkdirSync;
  fs.mkdirSync = function (path, ...args) {
    if (typeof path === 'string' && basename(path) === 'superseded'
        && within(process.cwd(), fs.realpathSync(tmpdir())) && within(path, process.cwd())
        && fs.existsSync(join(dirname(path), 'report.json'))) {
      fs.mkdirSync = make;
      syncBuiltinESMExports();
      fs.writeFileSync(path, 'in the way', { flag: 'wx' });
    }
    return make.call(this, path, ...args);
  };
  syncBuiltinESMExports();
}
