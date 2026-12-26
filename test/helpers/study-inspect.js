// Isolate the deck inspector from clerk and scorer state.
import { readFileSync } from 'node:fs';
import { screen } from '../../src/study-screen.js';
if (process.argv[2] === '--inspect-deck') {
  process.stdout.write(JSON.stringify(screen(JSON.parse(readFileSync(0,'utf8')))));
}
