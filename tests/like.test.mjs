// "Meer zoals dit": vingerafdrukken (zonder het echte model), samenvoegen, rangschikken, URL en chips.
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot } from './sync.test.mjs';

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  try {
    console.log('app.js — meer zoals dit');
    const { page, errors } = await boot(browser, base);

    await test('int8-opslag houdt de richting vast', async () => {
      const c = await page.evaluate(() => {
        const f = Float32Array.from({ length: 512 }, (_, i) => Math.sin(i * 1.7) * (i === 3 ? 0.4 : 0.05));
        let s = 0; for (const x of f) s += x * x; s = Math.sqrt(s);
        const n = f.map(x => x / s);
        const back = clipDeq(new Int8Array(unb64(b64(new Uint8Array(clipQuant(n).buffer))).buffer));
        return clipCos(n, back);
      });
      ok(c > 0.995, 'cosinus ' + c);
    });

    await test('pakketten samenvoegen: unie, ouder dan base valt weg, ander model wint niet', async () => {
      const r = await page.evaluate(() => {
        const a = { emb: { m: CLIP_M, base: 0, packs: [{ n: 'a', t: 1 }, { n: 'b', t: 5 }] }, posts: {}, collections: [] };
        mergeInto(a, { emb: { m: CLIP_M, base: 0, packs: [{ n: 'c', t: 6 }] }, posts: {}, collections: [] });
        const union = a.emb.packs.map(p => p.n).join(',');
        mergeInto(a, { emb: { m: CLIP_M, base: 4, packs: [{ n: 'z', t: 4 }] }, posts: {}, collections: [] });
        const compacted = a.emb.packs.map(p => p.n).join(',');
        mergeInto(a, { emb: { m: 'oud', base: 0, packs: [{ n: 'x', t: 9 }] }, posts: {}, collections: [] });
        const b = { posts: {}, collections: [] };
        mergeInto(b, { emb: { m: CLIP_M, base: 0, packs: [{ n: 'q', t: 1 }] }, posts: {}, collections: [] });
        return { union, compacted, keep: a.emb.m, fresh: b.emb.packs.map(p => p.n).join(',') };
      });
      eq(r, { union: 'a,b,c', compacted: 'b,c,z', keep: 'clip-b32-fp16', fresh: 'q' });
    });

    await test('rangschikken op beeld en kleur, bron eerst, filters blijven gelden', async () => {
      const r = await page.evaluate(() => {
        const mk = (code, v, pal, coll) => {
          state.db.posts[code] = { code, type: 'reel', owner: code, caption: '', savedAt: 1, collections: coll ? [coll] : [], tags: [], thumb: 'x', pal };
          vis.vecs.set(code, clipDeq(Int8Array.from(v)));
        };
        const pad = (a) => [...a, ...Array(509).fill(0)];
        mk('SRC', pad([100, 0, 0]), ['#d02020']);
        mk('NEAR', pad([90, 30, 0]), ['#2040d0']);
        mk('NEARRED', pad([90, 31, 0]), ['#d02020']);
        mk('FAR', pad([0, 0, 100]), ['#d02020']);
        mk('OTHERCOLL', pad([100, 1, 0]), ['#d02020'], 'x');
        vis.loaded = true;
        state.view = 'all'; state.like = 'SRC'; state.vq = null; state.q = ''; state.cf = []; state.lf = []; state.tag = null;
        const all = computeList().map(p => p.code).filter(c => /SRC|NEAR|FAR|OTHER/.test(c));
        state.view = '__none';
        const none = computeList().map(p => p.code).filter(c => /SRC|NEAR|FAR|OTHER/.test(c));
        state.view = 'all';
        return { all, none };
      });
      eq(r.all[0], 'SRC');
      eq(r.all.slice(1), ['OTHERCOLL', 'NEARRED', 'NEAR', 'FAR']);
      ok(!r.none.includes('OTHERCOLL'), 'collectiefilter geldt');
    });

    await test('URL, chip en wegklikken', async () => {
      const r = await page.evaluate(() => {
        state.like = 'SRC'; pushNav(); render();
        const url = location.search;
        const chip = $('#active').textContent;
        $('#active [data-rm-like]').click();
        return { url, chip, after: state.like, url2: location.search };
      });
      eq(r.url, '?s=SRC');
      ok(r.chip.includes('lijkt op @SRC'), r.chip);
      eq(r.after, null);
      eq(r.url2, '');
    });

    await test('zoek op beeld wordt aangeboden bij een zoekterm', async () => {
      const r = await page.evaluate(() => {
        state.q = 'neon'; render();
        const offer = !!$('#active [data-vq-go]');
        state.q = ''; render();
        return { offer, after: !!$('#active [data-vq-go]') };
      });
      eq(r, { offer: true, after: false });
    });

    await test('knop in de speler alleen met vingerafdruk', async () => {
      const r = await page.evaluate(() => {
        renderScreenExtras(state.db.posts.SRC);
        const has = $('#sLike').innerHTML.includes('data-like');
        vis.vecs.delete('FAR');
        renderScreenExtras(state.db.posts.FAR);
        return { has, none: $('#sLike').innerHTML };
      });
      eq(r, { has: true, none: '' });
    });

    eq(errors, []);
    await page.close();
  } finally {
    await browser.close();
    srv.close();
  }
}
