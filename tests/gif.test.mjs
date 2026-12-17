// GIF-export: beide routes (videobestand en tabbladopname) met een zelfgemaakte video en een nagebootste opname.
import { readFileSync } from 'node:fs';
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot } from './sync.test.mjs';

const GIFENC_JS = readFileSync(new URL('./node_modules/gifenc/dist/gifenc.esm.js', import.meta.url), 'utf8');

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  try {
    console.log('app.js — gif-export');
    const { page, errors } = await boot(browser, base);
    // Na boot() registreren: latere routes gaan voor, dus gifenc komt lokaal en de rest van jsdelivr blijft 404.
    await page.route(/gifenc@1\.0\.3\/\+esm/, r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: GIFENC_JS }));
    await page.evaluate(async () => {
      // Video van 4 s, 90x160: links rood naar blauw, zodat begin en eind echt verschillen.
      const c = document.createElement('canvas'); c.width = 90; c.height = 160;
      const g = c.getContext('2d');
      const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm' });
      const chunks = []; rec.ondataavailable = (e) => chunks.push(e.data);
      let stop = false; const t0 = performance.now();
      (function draw() { const f = Math.min(1, (performance.now() - t0) / 4000); g.fillStyle = `rgb(${255 * (1 - f)},40,${255 * f})`; g.fillRect(0, 0, 90, 160); if (!stop) requestAnimationFrame(draw); })();
      rec.start(); await new Promise(r => setTimeout(r, 4200)); stop = true; rec.stop(); await new Promise(r => { rec.onstop = r; });
      window.__vid = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
      state.db.posts.GIF1 = { code: 'GIF1', type: 'reel', owner: 'maker', caption: '', savedAt: 1, collections: [], tags: [] };
      render();
      openPost(state.list.findIndex(p => p.code === 'GIF1'));
      window.__mount = () => {
        destroyPlayer();
        mountPlayer($('#sCrop'), state.db.posts.GIF1, { items: [{ video: window.__vid, w: 90, h: 160, dur: 4 }] }, 0);
        player.v.muted = true;
      };
      __mount();
      await new Promise(r => setTimeout(r, 500));
      // Downloads opvangen in plaats van ze echt te starten.
      window.__gifs = [];
      downloadBlob = (b, n) => window.__gifs.push({ b, n });
      // Een GIF lezen: aantal frames, totale duur (ms) en de kleur van het midden van eerste en laatste frame.
      window.__readGif = async (blob) => {
        const dec = new ImageDecoder({ data: await blob.arrayBuffer(), type: 'image/gif' });
        await dec.tracks.ready;
        const n = dec.tracks.selectedTrack.frameCount;
        let ms = 0; const mid = [];
        for (let k = 0; k < n; k++) {
          const { image } = await dec.decode({ frameIndex: k });
          ms += image.duration / 1000;
          if (k === 0 || k === n - 1) {
            const c = new OffscreenCanvas(image.displayWidth, image.displayHeight), g = c.getContext('2d');
            g.drawImage(image, 0, 0);
            mid.push([...g.getImageData(c.width >> 1, c.height >> 1, 1, 1).data.slice(0, 3)]);
          }
          if (k === 0) mid.size = [image.displayWidth, image.displayHeight];
          image.close();
        }
        return { n, ms: Math.round(ms), first: mid[0], last: mid[mid.length - 1], size: mid.size };
      };
    });
    const key = (k) => page.evaluate((k) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })), k);
    const seek = (t) => page.evaluate(async (t) => { player.v.pause(); player.v.currentTime = t; await new Promise(r => setTimeout(r, 200)); }, t);

    await test('knop en menu: fps en breedte worden bewaard, bereik volgt in- en uitpunt', async () => {
      await seek(1); await key('i');
      await seek(2.5); await key('o');
      const r = await page.evaluate(() => {
        const btn = $('[data-act=gif]');
        const shown = !btn.hidden;
        btn.click();
        const open = !$('.vp-gifmenu').hidden;
        $('.vp-gifmenu [data-gfps="24"]').click();
        $('.vp-gifmenu [data-gw="320"]').click();
        return { shown, open, opts: store.get('gif'), go: $('.vp-gifmenu .gm-go').textContent.trim() };
      });
      ok(r.shown && r.open, 'knop zichtbaar en menu open');
      eq(r.opts, { fps: 24, w: 320 });
      ok(/0:01:00 – 0:02:15/.test(r.go), 'bereik in de knop: ' + r.go);
      await page.evaluate(() => { store.del('gif'); player.gif.closeMenu(); });
    });

    await test('videobestand: frames, duur, maat en kleurverloop kloppen', async () => {
      const r = await page.evaluate(async () => {
        await exportGif({ fps: 10, w: 64 });
        const d = window.__gifs.at(-1);
        return { name: d.n, last: gifState.last, busy: gifState.busy, gif: await __readGif(d.b) };
      });
      eq(r.busy, false);
      ok(!r.last.error, 'fout: ' + r.last.error);
      eq(r.gif.n, 15, 'frames (1,5 s × 10 fps)');
      eq(r.gif.size, [64, 114]);
      ok(Math.abs(r.gif.ms - 1500) <= 20, 'duur ' + r.gif.ms);
      ok(r.gif.first[0] > r.gif.first[2] && r.gif.last[2] > r.gif.first[2], `kleur verschuift naar blauw: ${r.gif.first} → ${r.gif.last}`);
      eq(r.name, 'maker-gif1_0.01.00-0.02.15.gif');
    });

    await test('24 fps: de totale duur blijft kloppen ondanks afronding op honderdsten', async () => {
      const r = await page.evaluate(async () => { await exportGif({ fps: 24, w: 32 }); return __readGif(window.__gifs.at(-1).b); });
      eq(r.n, 36);
      ok(Math.abs(r.ms - 1500) <= 10, 'duur ' + r.ms);
    });

    await test('zonder punten en te lang: melding, geen gif; met één punt ingekort tot 20 s', async () => {
      const r = await page.evaluate(() => [
        gifRange({ span: () => [0, 30], io: { i: null, o: null } }),
        gifRange({ span: () => [5, 40], io: { i: 5, o: null } }),
        gifRange({ span: () => [0, 4], io: { i: null, o: null } }),
      ]);
      ok(/in- en uitpunt/.test(r[0].err), 'melding');
      eq(r[1], { lo: 5, hi: 25, cut: true });
      eq(r[2], { lo: 0, hi: 4 });
    });

    await test('tabbladopname: aanloop vóór het inpunt, zwarte balken (met kop en tellers) eraf, daarna alles terug', async () => {
      const r = await page.evaluate(async () => {
        __mount();
        await new Promise(r => setTimeout(r, 300));
        player.v.pause(); player.v.currentTime = 1; await new Promise(r => setTimeout(r, 150)); player.io.set('i');
        player.v.currentTime = 2; await new Promise(r => setTimeout(r, 150)); player.io.set('o');
        player.io.toggle();   // lus uit: moet na afloop weer uit zijn
        // Nagebootste opname van "dit tabblad": staand en zwart, met een groene liggende video in het midden en een witte
        // kop en tellers in de balken (zoals de TikTok-speler).
        const c = document.createElement('canvas'); c.width = 180; c.height = 320;
        const g = c.getContext('2d');
        let run = true; (function draw() {
          g.fillStyle = '#000'; g.fillRect(0, 0, 180, 320);
          g.fillStyle = '#20c040'; g.fillRect(0, 100, 180, 120);
          g.fillStyle = '#fff'; g.fillRect(8, 10, 60, 18); g.fillRect(150, 250, 20, 50);
          if (run) requestAnimationFrame(draw);
        })();
        const log = [];
        window.CropTarget = { fromElement: async (el) => { log.push('target:' + el.id); return {}; } };
        navigator.mediaDevices.getDisplayMedia = async (o) => {
          log.push('ask:' + o.preferCurrentTab);
          const s = c.captureStream(30);
          s.getVideoTracks()[0].cropTo = async () => { log.push('crop'); };
          return s;
        };
        player.gif.route = 'tab';
        const recClass = [];
        const obs = new MutationObserver(() => recClass.push(document.body.classList.contains('gif-rec')));
        obs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        const t0 = performance.now(), seen = [];
        const st = setInterval(() => { const s = $('#status').textContent; if (seen.at(-1) !== s) seen.push(s); }, 5);
        await exportGif({ fps: 10, w: 64 });
        clearInterval(st); obs.disconnect(); run = false;
        return { took: performance.now() - t0, seen, log, recClass, last: gifState.last, loopOn: player.io.state.on, rate: player.v.playbackRate,
          paused: player.v.paused, gif: await __readGif(window.__gifs.at(-1).b) };
      });
      ok(!r.last.error, 'fout: ' + r.last.error);
      eq(r.log, ['ask:true', 'target:sCrop', 'crop']);
      ok(r.recClass.includes(true) && r.recClass.at(-1) === false, 'gif-rec aan tijdens opnemen en daarna weer uit');
      ok(r.gif.n >= 7 && r.gif.n <= 11, 'frames ' + r.gif.n);
      ok(Math.abs(r.gif.ms - 1000) <= 150, 'duur ' + r.gif.ms);
      ok(r.gif.first[1] > 150 && r.gif.first[0] < 80, 'opgenomen beeld (groen): ' + r.gif.first);
      eq(r.gif.size[0], 64);
      ok(r.gif.size[1] >= 38 && r.gif.size[1] <= 46, 'balken eraf, hoogte ' + r.gif.size[1]);
      ok(r.seen.indexOf('gif: aanloop') >= 0 && r.seen.indexOf('gif: aanloop') < r.seen.indexOf('gif: opnemen'), 'aanloop vóór opnemen: ' + r.seen);
      ok(r.took > 2400, 'aanloop van 1 s (inpunt op 1 s) plus 1 s opnemen: ' + Math.round(r.took));
      eq([r.loopOn, r.rate, r.paused], [false, 1, true]);
    });

    await test('balken herkennen: alleen symmetrisch, vanuit het midden', async () => {
      const r = await page.evaluate(() => {
        const W = 48, H = 86;
        const frame = (paint) => { const d = new Uint8ClampedArray(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = paint(x, y); const i = (y * W + x) * 4; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; } return d; };
        const box = (fn) => gifContentBox([frame(fn), frame(fn)], W, H);
        return {
          tiktok: box((x, y) => (y >= 22 && y < 64) || (y >= 2 && y < 8 && x < 20) || (y >= 70 && y < 80 && x >= 40) ? 200 : 0),
          full: box(() => 150),
          darkBottom: box((x, y) => y < 60 ? 150 : 0),       // donkere onderkant, geen balk boven: niets afsnijden
          pillar: box((x) => x >= 6 && x < 42 ? 150 : 0),
        };
      });
      eq(r.tiktok, [0, 22, 48, 64]);
      eq(r.full, [0, 0, 48, 86]);
      eq(r.darkBottom, [0, 0, 48, 86]);
      eq(r.pillar, [6, 0, 42, 86]);
    });

    await test('opnemen geweigerd: nette melding, niets bezet', async () => {
      const r = await page.evaluate(async () => {
        navigator.mediaDevices.getDisplayMedia = async () => { throw new DOMException('nee', 'NotAllowedError'); };
        const before = window.__gifs.length;
        await exportGif({ fps: 10, w: 64 });
        return { toast: $('#toast').textContent, busy: gifState.busy, added: window.__gifs.length - before, rec: document.body.classList.contains('gif-rec') };
      });
      ok(/niet toegestaan/.test(r.toast), r.toast);
      eq([r.busy, r.added, r.rec], [false, 0, false]);
    });

    await test('toets g maakt een gif met de bewaarde instellingen', async () => {
      const r = await page.evaluate(async () => {
        __mount();
        await new Promise(r => setTimeout(r, 300));
        store.set('gif', { fps: 12, w: 48 });
        const before = window.__gifs.length;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
        for (let n = 0; n < 100 && (gifState.busy || window.__gifs.length === before); n++) await new Promise(r => setTimeout(r, 100));
        store.del('gif');
        return { added: window.__gifs.length - before, last: gifState.last };
      });
      eq(r.added, 1);
      eq([r.last.W, r.last.n], [48, 12], 'breedte en frames (1 s × 12 fps)');
    });

    eq(errors, []);
    await page.close();
  } finally {
    await browser.close();
    srv.close();
  }
}
