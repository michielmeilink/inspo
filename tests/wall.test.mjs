// De wall tijdens een lopende sync: nieuwe posts meteen bovenaan, zonder de kijker te storen.
import { launch, test, eq } from './lib.mjs';
import { serve, boot } from './sync.test.mjs';

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  // Sync die blijft hangen bij het ophalen van carousel-slides, nadat de opgeslagen posts al gelezen zijn.
  const start = async (before = '') => {
    const { page, errors } = await boot(browser, base);
    await page.evaluate(async (before) => {
      const mk = (code, savedAt) => { state.db.posts[code] = { code, type: 'reel', mt: 2, owner: 'x', caption: '', savedAt, collections: [], tags: [], cv: 9, thumb: 'oud' }; };
      for (let i = 0; i < 60; i++) mk('OUD' + i, 1000 + i);
      render();
      const car = { ...S.ig('CAR'), mt: 8, items: [1, 2].map(k => ({ w: 9, h: 16, image: 'https://x.cdninstagram.com/c' + k + '.jpg' })) };
      __mock.savedPage = async () => ({ items: [S.ig('NIEUW'), car], next: null });
      // Alleen de carousel uit de sync blijft hangen; de geopende post krijgt gewoon antwoord.
      __mock.media = ({ code }) => code === 'CAR' ? new Promise(r => { window.__go = () => r({ media: car }); }) : Promise.resolve({ media: S.ig(code) });
      state.db.syncedAt = state.db.deepAt = Date.now();
      if (before === 'open') openPost(3);
      if (before === 'scroll') { scrollTo(0, 900); await new Promise(r => setTimeout(r, 100)); }
      window.__y = scrollY;
      window.__sync = runSync({ only: 'ig' });
    }, before);
    await page.waitForFunction(() => !!window.__go, null, { timeout: 20000 });
    return { page, errors };
  };
  const top = (page) => page.evaluate(() => [...document.querySelectorAll('#wall .tile')].slice(0, 2).map(t => state.list[+t.dataset.i].code));
  const finish = (page) => page.evaluate(async () => { __go(); await __sync; });
  try {
    console.log('app.js — wall tijdens de sync');
    await test('nieuwe posts staan bovenaan terwijl de sync nog loopt', async () => {
      const { page, errors } = await start();
      eq(await page.evaluate(() => sync.running), true);
      eq(await top(page), ['NIEUW', 'CAR']);
      await finish(page); eq(await top(page), ['NIEUW', 'CAR']); eq(errors, []);
      await page.close();
    });
    await test('speler open: de lijst verspringt niet; na sluiten staan de nieuwe posts er', async () => {
      const { page } = await start('open');
      const at = () => page.evaluate(() => [state.openIdx, state.list[state.openIdx].code, $('#sCrop').dataset.code]);
      eq(await at(), [3, 'OUD56', 'OUD56']);
      await finish(page); eq(await at(), [3, 'OUD56', 'OUD56'], 'ook na afloop');
      await page.evaluate(async () => { closeScreen(); await new Promise(r => setTimeout(r, 200)); });
      eq(await top(page), ['NIEUW', 'CAR']);
      await page.close();
    });
    await test('naar beneden gescrold: de wall blijft staan tot de sync klaar is', async () => {
      const { page } = await start('scroll');
      eq(await page.evaluate(() => [window.__y > 400, scrollY === window.__y, state.list[0].code]), [true, true, 'OUD59']);
      await finish(page); eq(await top(page), ['NIEUW', 'CAR']);
      await page.close();
    });
  } finally { await browser.close(); srv.close(); }
}
