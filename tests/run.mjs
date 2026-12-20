// Alle tests: node tests/run.mjs (eenmalig: cd tests && npm install). Trage suite in delen: DEEL=1/4 node tests/run.mjs sync, enz.
import { summary } from './lib.mjs';
const suites = process.argv.slice(2).length ? process.argv.slice(2) : ['tiktok', 'background', 'sync', 'times', 'stuck', 'account', 'save', 'order', 'wall', 'data', 'cache', 'color', 'like', 'player', 'embed', 'gif'];
for (const s of suites) {
  try { await (await import(`./${s}.test.mjs`)).run(); }
  catch (e) { if (e.code === 'ERR_MODULE_NOT_FOUND' && !process.argv[2]) continue; console.log(`  FAIL suite ${s}: ${e.message}`); process.exitCode = 1; }
}
if (summary()) process.exitCode = 1;
