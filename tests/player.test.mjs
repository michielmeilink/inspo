// Speler: in/uit-punten, lus en snelheid met een zelfgemaakte video van 4 seconden.
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot } from './sync.test.mjs';

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  try {
    console.log('app.js — in/uit-lus en snelheid');
    const { page, errors } = await boot(browser, base);
    await page.evaluate(async () => {
      async function record(width, height, ms) {
        const c = document.createElement('canvas'); c.width = width; c.height = height;
        const g = c.getContext('2d');
        const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm' });
        const chunks = []; rec.ondataavailable = (e) => chunks.push(e.data);
        let stop = false; const t0 = performance.now();
        (function draw() { g.fillStyle = `hsl(${(performance.now() - t0) / 10},70%,50%)`; g.fillRect(0, 0, width, height); if (!stop) requestAnimationFrame(draw); })();
        rec.start(); await new Promise(r => setTimeout(r, ms)); stop = true; rec.stop(); await new Promise(r => { rec.onstop = r; });
        rec.stream.getTracks().forEach(t => t.stop());
        return URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
      }
      [window.__vid, window.__wide] = await Promise.all([record(90, 160, 4200), record(160, 90, 800)]);
      state.db.posts.LOOP = { code: 'LOOP', type: 'reel', owner: 'x', caption: '', savedAt: 1, collections: [], tags: [] };
      render();
      openPost(state.list.findIndex(p => p.code === 'LOOP'));
      destroyPlayer();
      mountPlayer($('#sCrop'), state.db.posts.LOOP, { items: [{ video: window.__vid, w: 90, h: 160, dur: 4 }] }, 0);
      player.v.muted = true;
      await new Promise(r => setTimeout(r, 500));
    });
    const key = (k, shift = false) => page.evaluate(([k, shift]) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true })), [k, shift]);
    const seek = (t) => page.evaluate(async (t) => { player.v.pause(); player.v.currentTime = t; await new Promise(r => setTimeout(r, 200)); }, t);

    await test('i en o zetten punten, lus blijft ertussen', async () => {
      await seek(1); await key('i');
      await seek(2); await key('o');
      const r = await page.evaluate(async () => {
        await player.v.play();
        const s = [];
        for (let n = 0; n < 15; n++) { await new Promise(r => setTimeout(r, 200)); s.push(player.v.currentTime); }
        return { io: { ...player.io.state }, min: Math.min(...s), max: Math.max(...s), wrapped: s.some((t, i) => i && t < s[i - 1]),
          ui: $('.vp-loop').textContent, inHidden: $('.vp-in').hidden };
      });
      eq([r.io.i, r.io.o, r.io.on], [1, 2, true]);
      ok(r.min >= 0.95 && r.max <= 2.1, `bereik ${r.min}–${r.max}`);
      ok(r.wrapped, 'sprong terug naar het inpunt');
      eq(r.ui, 'lus aan'); eq(r.inHidden, false);
    });

    await test('p zet de lus uit, shift+i springt naar het inpunt, x wist', async () => {
      await key('p');
      const off = await page.evaluate(() => [player.io.state.on, $('.vp-loop').textContent]);
      eq(off, [false, 'lus']);
      await seek(3); await key('i', true);
      eq(await page.evaluate(() => Math.round(player.v.currentTime * 10) / 10), 1);
      await key('x');
      eq(await page.evaluate(() => [player.io.state.i, player.io.state.o, $('.vp-loop').hidden, $('.vp-range').hidden]), [null, null, true, true]);
    });

    await test('uitpunt vóór het inpunt: het oude inpunt vervalt', async () => {
      await seek(2.5); await key('i');
      await seek(1.5); await key('o');
      eq(await page.evaluate(() => [player.io.state.i, player.io.state.o]), [null, 1.5]);
      await key('x');
    });

    await test('- en = schakelen 0,25 / 0,5 / 1 / 2', async () => {
      await key('-'); await key('-'); await key('-');
      eq(await page.evaluate(() => [player.v.playbackRate, $('[data-act=rate]').textContent]), [0.25, '0,25×']);
      await key('='); await key('='); await key('='); await key('=');
      eq(await page.evaluate(() => player.v.playbackRate), 2);
    });

    await test('3 en 4 stappen een frame terug en vooruit', async () => {
      await seek(2);
      await key('4');
      const a = await page.evaluate(async () => { await new Promise(r => setTimeout(r, 150)); return [player.v.paused, player.v.currentTime]; });
      await key('3'); await key('3');
      const b = await page.evaluate(async () => { await new Promise(r => setTimeout(r, 150)); return player.v.currentTime; });
      eq(a[0], true);
      ok(Math.abs(a[1] - (2 + 1 / 30)) < 0.005, 'vooruit ' + a[1]);
      ok(Math.abs(b - (2 - 1 / 30)) < 0.005, 'terug ' + b);
    });

    await test('1 en 2 springen tien frames terug en vooruit', async () => {
      await seek(2);
      await key('2');
      const a = await page.evaluate(async () => { await new Promise(r => setTimeout(r, 150)); return player.v.currentTime; });
      await key('1'); await key('1');
      const b = await page.evaluate(async () => { await new Promise(r => setTimeout(r, 150)); return player.v.currentTime; });
      ok(Math.abs(a - (2 + 10 / 30)) < 0.005, 'vooruit ' + a);
      ok(Math.abs(b - (2 - 10 / 30)) < 0.005, 'terug ' + b);
    });

    await test('l speelt af, nog eens l = 2×, 4×, 8×; k pauzeert en speelt daarna 1×', async () => {
      await page.evaluate(() => { player.io.clear(); player.setRate(1); });
      await seek(0.2);
      const rates = [];
      for (let n = 0; n < 4; n++) { await key('l'); rates.push(await page.evaluate(() => [player.v.paused, player.v.playbackRate])); }
      eq(rates, [[false, 1], [false, 2], [false, 4], [false, 8]]);
      await key('l');
      eq(await page.evaluate(() => player.v.playbackRate), 8, 'niet boven 8×');
      await key('k');
      eq(await page.evaluate(() => player.v.paused), true);
      await key('k');
      eq(await page.evaluate(() => [player.v.paused, player.v.playbackRate]), [false, 1]);
    });

    await test('j speelt achteruit, nog eens j = sneller, l stopt het en speelt vooruit', async () => {
      await seek(3.5);
      await key('j');
      const a = await page.evaluate(async () => {
        const t0 = player.v.currentTime;
        await new Promise(r => setTimeout(r, 800));
        return { paused: player.v.paused, rev: player.reversing(), d: t0 - player.v.currentTime, btn: $('[data-act=rate]').textContent };
      });
      ok(a.paused && a.rev, 'achteruit, video zelf gepauzeerd');
      ok(a.d > 0.4 && a.d < 1.2, 'ongeveer 1× terug: ' + a.d);
      eq(a.btn, '◀ 1×');
      await key('j');
      const b = await page.evaluate(async () => {
        const t0 = player.v.currentTime;
        await new Promise(r => setTimeout(r, 500));
        return { d: t0 - player.v.currentTime, btn: $('[data-act=rate]').textContent };
      });
      ok(b.d > 0.6, '2× terug: ' + b.d);
      eq(b.btn, '◀ 2×');
      await key('l');
      eq(await page.evaluate(() => [player.reversing(), player.v.paused, player.v.playbackRate, $('[data-act=rate]').textContent]), [false, false, 1, '1×']);
      await page.evaluate(() => player.v.pause());
    });

    await test('achteruit tot het begin stopt; met lus springt hij naar het uitpunt', async () => {
      await seek(0.3);
      await key('j');
      eq(await page.evaluate(async () => { await new Promise(r => setTimeout(r, 900)); return [player.reversing(), player.v.currentTime]; }), [false, 0]);
      await seek(1); await key('i');
      await seek(1.6); await key('o');
      await seek(1.2);
      await key('j');
      const r = await page.evaluate(async () => {
        const s = [];
        for (let n = 0; n < 10; n++) { await new Promise(r => setTimeout(r, 120)); s.push(player.v.currentTime); }
        player.stopRev();
        return { min: Math.min(...s), max: Math.max(...s), wrapped: s.some((t, i) => i && t > s[i - 1]) };
      });
      ok(r.wrapped, 'naar het uitpunt gesprongen');
      ok(r.min >= 0.95 && r.max <= 1.65, `bereik ${r.min}–${r.max}`);
      await key('x');
    });

    await test('punten blijven bewaard bij opnieuw openen', async () => {
      await seek(1); await key('i');
      const r = await page.evaluate(async () => {
        destroyPlayer();
        mountPlayer($('#sCrop'), state.db.posts.LOOP, { items: [{ video: window.__vid, w: 90, h: 160, dur: 4 }] }, 0);
        return [player.io.state.i, player.v.playbackRate];
      });
      eq(r, [1, 1]);
    });

    await test('online met extensie volgt de speler het videobestand, ook bij een verkeerde cover', async () => {
      eq(await page.evaluate(() => [preview, ghOk(), $('.mark').textContent]), [false, true, 'inspo · 1.1']);
      await page.evaluate(() => {
        window.__mock.media = async ({ code }) => ({
          media: { ...S.ig(code), items: [{ video: code === 'WIDE' ? __wide : __vid, w: 4, h: 5 }] },
        });
        for (const code of ['WIDE', 'TALL']) state.db.posts[code] = { ...state.db.posts.LOOP, code };
        render();
      });
      for (const [code, ratio] of [['WIDE', 16 / 9], ['TALL', 9 / 16]]) {
        await page.evaluate(code => openPost(state.list.findIndex(p => p.code === code)), code);
        await page.waitForFunction(() => player?.v?.videoWidth > 0, null, { timeout: 5000 });
        eq(await page.locator('#sCrop iframe').count(), 0);
        const box = await page.locator('#sCrop').boundingBox();
        ok(Math.abs(box.width - box.height * ratio) < 1, code + ' volgt de videomaten');
        eq(await page.evaluate(() => player.gif.route), 'file');
        await page.waitForFunction(() => !player.v.paused && player.v.currentTime > 0, null, { timeout: 5000 });
      }
    });

    await test('als de extensie alleen een cover geeft, probeert inspo de openbare videolink', async () => {
      await page.route('https://reels.invalid/', route => route.fulfill({
        json: { video: 'https://v.cdninstagram.com/movie' }, headers: { 'Access-Control-Allow-Origin': '*' },
      }));
      const bytes = await page.evaluate(async () => Array.from(new Uint8Array(await (await fetch(__wide)).arrayBuffer())));
      await page.route('https://v.cdninstagram.com/movie', route => route.fulfill({ contentType: 'video/webm', body: Buffer.from(bytes) }));
      await page.evaluate(() => {
        $('meta[name="inspo-reels"]').content = 'https://reels.invalid/';
        window.__mock.media = async ({ code }) => ({ media: { ...S.ig(code), items: [{ image: 'cover.jpg' }] } });
        state.db.posts.COVER = { ...state.db.posts.LOOP, code: 'COVER' };
        render();
        openPost(state.list.findIndex(p => p.code === 'COVER'));
      });
      await page.waitForFunction(() => player?.v?.currentTime > 0, null, { timeout: 5000 });
      eq(await page.evaluate(() => [player.gif.it.publicReel, mediaCache.has('COVER')]), [true, false]);
    });

    await test('bij geweigerd geluid start de actieve video gedempt, na pauze blijft hij stil', async () => {
      const result = await page.evaluate(async () => {
        const original = HTMLMediaElement.prototype.play, attempts = [];
        HTMLMediaElement.prototype.play = function () {
          attempts.push(this.muted);
          if (!this.muted) return Promise.reject(new DOMException('Geluid geweigerd', 'NotAllowedError'));
          return original.call(this);
        };
        try {
          mountPlayer($('#sCrop'), currentPost(), { items: [{ video: __wide }] }, 0);
          const v = player.v;
          await new Promise(resolve => v.addEventListener('playing', resolve, { once: true }));
          v.pause();
          await new Promise(resolve => setTimeout(resolve, 200));
          return [attempts, v.muted, v.paused, v.playsInline];
        } finally { HTMLMediaElement.prototype.play = original; }
      });
      eq(result, [[false, true], true, true, true]);
    });

    await test('mobiel zonder extensie speelt een openbare reel stil af en houdt de embed aantikbaar', async () => {
      const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const video = await page.evaluate(async () => Array.from(new Uint8Array(await (await fetch(__wide)).arrayBuffer())));
      const origin = 'https://inspo.michielmeilink.com', calls = [];
      mobile.setDefaultTimeout(5000);
      try {
        await mobile.route('**/*', async route => {
          const req = route.request(), url = new URL(req.url());
          if (url.origin === origin && ['/index.html', '/style.css', '/app.js'].includes(url.pathname))
            return route.fulfill({ response: await mobile.request.get(base + url.pathname) });
          if (url.hostname === 'reels.invalid') {
            calls.push([req.method(), req.postData(), req.headers().referer || '']);
            return route.fulfill({ headers: { 'Access-Control-Allow-Origin': origin },
              json: { video: req.postData() === 'MOVIE' ? 'https://v.cdninstagram.com/movie' : 'https://other.invalid/bad' } });
          }
          if (url.hostname === 'v.cdninstagram.com') return route.fulfill({ contentType: 'video/webm', body: Buffer.from(video) });
          return route.fulfill({ status: 404, body: '' });
        });
        await mobile.goto(origin + '/index.html');
        await mobile.waitForSelector('#pw2:visible');
        await mobile.evaluate(async () => {
          $('meta[name="inspo-reels"]').content = 'https://reels.invalid/';
          await unlock('testtest123', false);
          for (const code of ['MOVIE', 'NEXT']) state.db.posts[code] = {
            code, type: 'reel', collections: [], tags: [], savedAt: code === 'MOVIE' ? 2 : 1,
          };
          render();
        });
        eq(calls, []);
        await mobile.locator('#wall .tile').first().tap();
        await mobile.waitForFunction(() => player?.v?.currentTime > 0);
        eq(await mobile.evaluate(() => [ext.ready, player.v.muted, player.v.playsInline, player.v.videoWidth]), [false, true, true, 160]);
        eq(calls, [['POST', 'MOVIE', '']]);
        await mobile.evaluate(() => openPost(1));
        await mobile.locator('#sCrop iframe').waitFor({ state: 'attached' });
        eq(await mobile.locator('#sCrop iframe').evaluate(f => {
          const b = f.parentElement.getBoundingClientRect();
          return [f.allow.includes('autoplay'), document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === f];
        }), [true, true]);
      } finally { await mobile.close(); }
    });

    await test('lokale preview speelt de reel in de eigen verhouding af en valt bij een fout terug op de embed', async () => {
      const local = await browser.newPage();
      local.setDefaultTimeout(5000);
      const video = await page.evaluate(async () => Array.from(new Uint8Array(await (await fetch(window.__vid)).arrayBuffer())));
      try {
        await local.route('**/*', async route => {
          const url = new URL(route.request().url());
          if (url.origin !== 'http://localhost:8766') return route.abort();
          if (url.pathname === '/__inspo/reel/TEST') {
            return route.fulfill({ contentType: 'video/webm', body: Buffer.from(video) });
          }
          return route.fulfill({ response: await local.request.get(base + url.pathname) });
        });
        await local.goto('http://localhost:8766/index.html');
        await local.waitForSelector('#pw[hidden]', { state: 'attached' });
        await local.evaluate(async () => {
          state.blob = null;
          await unlock('testtest123', false);
          for (const code of ['TEST', 'MISSING']) {
            state.db.posts[code] = {
              code, type: 'reel', w: 900, h: 720, collections: [], tags: [],
              savedAt: code === 'TEST' ? 2 : 1,
            };
          }
          render();
        });
        await local.locator('#wall .tile').first().click();
        await local.waitForFunction(() => player?.v?.videoWidth > 0, null, { timeout: 5000 });
        eq(await local.locator('#sCrop iframe').count(), 0);
        const box = await local.locator('#sCrop').boundingBox();
        ok(Math.abs(box.width - box.height * 9 / 16) < 1, 'volg de videomaten, ook bij afwijkende postgegevens');
        eq(await local.locator('#sCrop video').evaluate(v => getComputedStyle(v).objectFit), 'contain');
        await local.keyboard.press('ArrowRight');
        await local.locator('#sCrop iframe').waitFor({ state: 'attached', timeout: 5000 });
        eq(await local.locator('#sCrop video').count(), 0);
        ok(await local.isHidden('#sKeys'));
      } finally { await local.close(); }
    });
    eq(errors, []);
    await page.close();
  } finally {
    await browser.close();
    srv.close();
  }
}
