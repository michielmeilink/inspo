// Tijd per sync-stap: gemeten, lokaal bewaard (niet in de database) en zichtbaar bij instellingen.
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot, syncNow } from './sync.test.mjs';

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  const last = (page) => page.evaluate(() => store.get('syncTimes', [])[0]);
  try {
    console.log('app.js — tijd per sync-stap');
    await test('volledige sync: elke stap gemeten, samen de hele duur, met pauzes en opslaan apart', async () => {
      const { page, errors } = await boot(browser, base);
      await syncNow(page);
      const t = await last(page);
      const names = t.steps.map(s => s.n);
      for (const n of ['Instagram: opgeslagen posts', 'Instagram: lijst van collecties', 'Instagram: collecties', 'TikTok: lijst van collecties', 'TikTok: favorieten', 'TikTok: collecties']) ok(names.includes(n), n + ' ontbreekt: ' + names);
      ok(Math.abs(t.steps.reduce((a, s) => a + s.ms, 0) - t.ms) < 50, 'stappen samen = totaal');
      ok(t.steps.some(s => s.wait > 1000), 'pauzes'); ok(t.steps.some(s => s.save > 0), 'opslaan');
      ok(t.steps.every(s => s.wait + s.save <= s.ms + 50), 'delen passen in de stap'); eq(t.end, 'klaar');
      ok(await page.evaluate(() => !JSON.stringify(state.db).includes('syncTimes')), 'niet in de database'); eq(errors, []);
      await page.close();
    });
    await test('zichtbaar bij instellingen, langste stap eerst genoemd', async () => {
      const { page } = await boot(browser, base);
      const r = await page.evaluate(() => {
        store.set('syncTimes', [{ at: Date.now(), ms: 1330000, end: 'klaar', steps: [{ n: 'Instagram: <b>x', ms: 65000, wait: 30000, save: 5000, late: 0 }, { n: 'TikTok: collecties', ms: 1265000, wait: 60000, save: 0, late: 600000 }] }]);
        updateSyncUi(); return [$('#tStatus').innerText, $('#tStatus b') ? 1 : 0];
      });
      ok(/22 min/.test(r[0]), r[0]); ok(r[0].indexOf('TikTok: collecties') < r[0].indexOf('Instagram: <b>x'), 'volgorde');
      ok(/10 min.*achtergrond/.test(r[0]), 'vertraging door de browser: ' + r[0]); eq(r[1], 0, 'geen html uit namen');
      await page.close();
    });
    await test('browser rekt pauzes op: telt als vertraging, niet als gewone pauze', async () => {
      const { page } = await boot(browser, base);
      await page.evaluate(() => { const o = window.setTimeout; window.setTimeout = (f, ms, ...a) => o(f, ms === 60 ? 700 : ms, ...a); });
      await syncNow(page, { only: 'ig' });
      const t = await last(page); ok(t.steps.reduce((a, s) => a + s.late, 0) >= 600, JSON.stringify(t));
      await page.close();
    });
    await test('mislukte sync: tijden tot dan blijven, hooguit vijf syncs bewaard', async () => {
      const { page } = await boot(browser, base);
      await page.evaluate(() => { store.set('syncTimes', Array.from({ length: 5 }, (_, i) => ({ at: i, ms: 1, end: 'klaar', steps: [] }))); __mock.savedPage = async () => { throw new Error('stuk'); }; });
      await syncNow(page, { only: 'ig' });
      const [t, n] = await page.evaluate(() => [store.get('syncTimes')[0], store.get('syncTimes').length]);
      eq([t.end, t.steps[0].n, n], ['fout', 'Instagram: opgeslagen posts', 5]);
      await page.close();
    });
  } finally { await browser.close(); srv.close(); }
}
