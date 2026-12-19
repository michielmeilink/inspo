// Kleine testhelpers: headless Chromium uit de Playwright-cache, en een minimale assert-runner.
import { chromium } from 'playwright';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';

export function exe() {
  const base = `${homedir()}/Library/Caches/ms-playwright`;
  const dir = readdirSync(base).filter(d => d.startsWith('chromium_headless_shell-')).sort().pop();
  return `${base}/${dir}/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
}
export const launch = () => chromium.launch({ executablePath: process.env.INSPO_BROWSER || exe() });

const results = [];
export async function test(name, fn) {
  try { await fn(); results.push([true, name]); console.log('  ok   ' + name); }
  catch (e) { results.push([false, name]); console.log('  FAIL ' + name + '\n       ' + (e && e.message)); }
}
export function eq(a, b, msg = '') {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A !== B) throw new Error(`${msg} verwacht ${B}, kreeg ${A}`);
}
export function ok(v, msg = 'verwacht waar') { if (!v) throw new Error(msg); }
export function summary() {
  const bad = results.filter(r => !r[0]).length;
  console.log(`\n${results.length - bad}/${results.length} geslaagd`);
  return bad;
}
