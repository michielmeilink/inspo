// Lokale caches: thumbnails (Cache API) en data.enc (localStorage met blob-sha), en het geluid van de TikTok-speler.
// Testdatabase en nagebootste GitHub; Michiels data.enc en thumbs/ worden nooit geserveerd.
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot, syncNow } from './sync.test.mjs';

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  try {
    console.log('app.js — lokale caches en TikTok-geluid');

    await test('thumbnail uit de sync staat in de Cache API en laadt na herladen zonder GitHub', async () => {
      const { page, errors } = await boot(browser, base);
      eq((await syncNow(page)).err, '');
      const name = await page.evaluate(() => state.db.posts['tt:222'].thumb);
      // raw.githubusercontent geeft in deze test 404: lukt het toch, dan kwam hij uit de lokale cache.
      const okLoad = await page.evaluate(async (n) => { thumbMem.clear(); try { return !!(await thumbUrl(n)); } catch (e) { return e.message; } }, name);
      eq(okLoad, true);
      eq(errors, []);
      await page.close();
    });

    await test('thumbnail van GitHub: eerste keer ophalen, daarna uit de cache', async () => {
      const { page } = await boot(browser, base);
      const { name, enc } = await page.evaluate(async () => {
        const n = await thumbName('XYZ');
        const c = new OffscreenCanvas(9, 16); c.getContext('2d').fillRect(0, 0, 9, 16);
        const jpg = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg' })).arrayBuffer());
        return { name: n, enc: [...await encThumb(jpg)] };
      });
      let hits = 0;
      await page.route(/raw\.githubusercontent\.com/, (r) => { hits++; r.fulfill({ status: 200, body: Buffer.from(enc) }); });
      await page.evaluate(async (n) => { thumbMem.clear(); await thumbUrl(n); }, name);
      await page.evaluate(async (n) => { thumbMem.clear(); await thumbUrl(n); }, name);
      eq(hits, 1, 'aantal downloads');
      // Kapotte cache-inhoud (bijv. andere database): weggooien en opnieuw ophalen.
      await page.evaluate(async (n) => { await thumbCachePut(n, new Uint8Array([1, 2, 3])); thumbMem.clear(); await thumbUrl(n); }, name);
      eq(hits, 2, 'na kapotte cache');
      await page.close();
    });

    await test('data.enc: zelfde sha = lokale kopie, nieuwe sha = downloaden', async () => {
      const { page } = await boot(browser, base);
      let sha = 'aaa', raws = 0;
      await page.route(/api\.github\.com\/.*\/contents\/data\.enc/, (r) => {
        if (r.request().method() !== 'GET') return r.fallback();
        if (/raw/.test(r.request().headers().accept || '')) { raws++; return r.fulfill({ status: 200, body: 'blob-' + sha }); }
        r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sha }) });
      });
      const get = () => page.evaluate(() => ghGet());
      eq(await get(), 'blob-aaa');
      eq(await get(), 'blob-aaa');
      eq(raws, 1, 'tweede keer geen download');
      sha = 'bbb';
      eq(await get(), 'blob-bbb');
      eq(raws, 2, 'nieuwe sha downloadt');
      // Lukt bewaren in localStorage niet (te vol), dan mag de sha niet blijven staan.
      const left = await page.evaluate(() => {
        const orig = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) { if (k === 'insp.cache') throw new Error('quota'); return orig.call(this, k, v); };
        setCache('nieuw', 'ccc');
        Storage.prototype.setItem = orig;
        return store.get('cacheSha', null);
      });
      eq(left, null, 'cacheSha na mislukte opslag');
      await page.close();
    });

    await test('TikTok-speler: geluid-aan-keuze blijft, ook als TikTok gedempt start of traag laadt', async () => {
      const { page } = await boot(browser, base);
      const r = await page.evaluate(async () => {
        const host = document.createElement('div'); document.body.append(host);
        const v = new FrameMedia('tt', '1', host);
        const cmds = []; v._cmd = (w) => cmds.push(w);
        v.muted = false;           // keuze uit insp.muted
        v.src = 'x';
        v.play();
        v._onReady();
        await new Promise(res => setTimeout(res, 2000));   // oude vangnet dempte na 1,5 s
        const mutedAfterWait = v.muted;
        v._muted = true;           // TikTok meldt onMute: true bij het starten
        v._setState(1);
        v.load();
        return { mutedAfterWait, cmds };
      });
      eq(r.mutedAfterWait, false, 'niet gedempt na 2 s laden');
      ok(r.cmds.filter(c => c === 'unmute').length >= 2, 'unmute na start: ' + r.cmds.join(','));
      const r2 = await page.evaluate(() => {
        const v = new FrameMedia('tt', '1', document.body);
        const cmds = []; v._cmd = (w) => cmds.push(w);
        v.muted = true; v._onReady(); v._setState(1); v.load();
        return cmds;
      });
      ok(!r2.includes('unmute'), 'gedempt gekozen blijft gedempt: ' + r2.join(','));
      await page.close();
    });
  } finally {
    await browser.close();
    srv.close();
  }
}
