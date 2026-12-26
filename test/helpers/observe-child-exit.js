// In the observing MCP parent only, expose the exit before any startup
// poll can observe a fresh timestamp. Do not change the child, stop or ledger.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';

if (process.argv.includes('--mcp')) {
  const stat = fs.statSync;
  fs.statSync = (...args) => {
    const info = stat(...args);
    if (info && typeof args[0] === 'string' && basename(args[0]) === 'state.json') info.mtimeMs = 0;
    return info;
  };
  syncBuiltinESMExports();
}
