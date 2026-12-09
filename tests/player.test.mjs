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
      const c = document.createElement('canvas'); c.width = 90; c.height = 160;
      const g = c.getContext('2d');
      const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm' });
      const chunks = []; rec.ondataavailable = (e) => chunks.push(e.data);
      let stop = false; const t0 = performance.now();
      (function draw() { g.fillStyle = `hsl(${(performance.now() - t0) / 10},70%,50%)`; g.fillRect(0, 0, 90, 160); if (!stop) requestAnimationFrame(draw); })();
      rec.start(); await new Promise(r => setTimeout(r, 4200)); stop = true; rec.stop(); await new Promise(r => { rec.onstop = r; });
      window.__vid = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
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

    await test('punten blijven bewaard bij opnieuw openen', async () => {
      await seek(1); await key('i');
      const r = await page.evaluate(async () => {
        destroyPlayer();
        mountPlayer($('#sCrop'), state.db.posts.LOOP, { items: [{ video: window.__vid, w: 90, h: 160, dur: 4 }] }, 0);
        return [player.io.state.i, player.v.playbackRate];
      });
      eq(r, [1, 1]);
    });

    eq(errors, []);
    await page.close();
  } finally {
    await browser.close();
    srv.close();
  }
}
