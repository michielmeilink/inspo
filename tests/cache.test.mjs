// Lokale caches: thumbnails (Cache API) en data.enc (localStorage met blob-sha), en het geluid van de TikTok-speler.
// Testdatabase en nagebootste GitHub; Michiels data.enc en thumbs/ worden nooit geserveerd.
import { createHash } from 'node:crypto';
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot, syncNow } from './sync.test.mjs';

const gitSha = (t) => createHash('sha1').update(`blob ${Buffer.byteLength(t)}\0${t}`).digest('hex');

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
        r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sha: gitSha('blob-' + sha) }) });
      });
      const get = () => page.evaluate(async () => (await ghGet()).text);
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
    await test('mobiel: horizontaal vegen over de wall wisselt collectie; verticaal en kort vegen niet', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      await page.setViewportSize({ width: 375, height: 812 });
      await page.evaluate(() => setView('all'));
      const swipe = (dx, dy = 0, steps = 6) => page.evaluate(async ([dx, dy, steps]) => {
        const el = document.querySelector('#wall .tile') || document.querySelector('#wall');
        const o = { pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true, clientX: 300, clientY: 400 };
        el.dispatchEvent(new PointerEvent('pointerdown', o));
        for (let i = 1; i <= steps; i++) { el.dispatchEvent(new PointerEvent('pointermove', { ...o, clientX: 300 + dx * i / steps, clientY: 400 + dy * i / steps })); await new Promise(r => setTimeout(r, 30)); }
        el.dispatchEvent(new PointerEvent('pointerup', { ...o, clientX: 300 + dx, clientY: 400 + dy }));
        el.click();   // de klik na het loslaten mag geen post openen
        await new Promise(r => setTimeout(r, 450));
        return { view: state.view, open: !document.querySelector('#screen').hidden };
      }, [dx, dy, steps]);
      const order = await page.evaluate(() => [...document.querySelectorAll('#colls [data-view]')].map(b => b.dataset.view));
      let r = await swipe(-200);
      eq(r, { view: order[1], open: false }, 'naar links = volgende');
      r = await swipe(200);
      eq(r.view, order[0], 'naar rechts = vorige');
      r = await swipe(200);
      eq(r.view, order[0], 'begin van de strook: blijft');
      r = await swipe(-40, 0, 6);
      eq(r.view, order[0], 'korte trage veeg: blijft');
      r = await swipe(-60, -300);
      eq(r.view, order[0], 'verticaal: blijft');
      ok(await page.evaluate(() => !document.querySelector('#wall').style.transform), 'wall terug op zijn plek');
      await page.close();
    });
    await test("mobiel: geluid-aan geldt voor volgende video's in de sessie; geblokkeerd = terug naar gedempt", async () => {
      const { page } = await boot(browser, base);
      await page.setViewportSize({ width: 375, height: 812 });
      const r = await page.evaluate(async () => {
        const out = [mobileSound];
        rememberSound(false); out.push(mobileSound, store.get('muted', null));   // geluid aan op mobiel: niet in localStorage
        const host = document.createElement('div'); document.body.append(host);
        const v = new FrameMedia('yt', 'x', host); v._cmd = () => {};
        v.addEventListener('automuted', () => { if (isMobile()) mobileSound = false; });
        v.muted = false; v.src = 'x'; v.play(); v._onReady();
        await new Promise(res => setTimeout(res, 1700));   // YouTube-vangnet na 1,5 s: speelt niet → gedempt
        out.push(v.muted, mobileSound); v.load();
        return out;
      });
      eq(r, [false, true, null, true, false]);
      await page.close();
    });
  } finally {
    await browser.close();
    srv.close();
  }
}
