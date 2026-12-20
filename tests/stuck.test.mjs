// Dashboard: wat er gebeurt als de extensie niets of maar een deel kan lezen.
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot, syncNow } from './sync.test.mjs';

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  try {
    console.log('app.js — vastgelopen vensters');
    await test('lege lijst van Instagram-collecties: bekende namen blijven, niets als kloppend of onbekend gemeld', async () => {
      const { page } = await boot(browser, base, { version: '1.6.0' });
      const r = await page.evaluate(async () => {
        state.db.igColls = { 77: 'Food' };
        __mock.collections = async () => ({ collections: [], why: 'het venster was bedekt' });
        __mock.savedPage = async () => ({ items: [{ ...S.ig('NIEUW'), colls: ['88'] }], next: null });
        await runSync({ deep: true, only: 'ig' });
        return { colls: state.db.igColls, bad: state.db.igIdsBad || [], html: collCheckHtml(state.db.collCheck), err: sync.lastError };
      });
      eq(r.colls, { 77: 'Food' }); eq(r.bad, []); ok(!/alle 0/.test(r.html), r.html); ok(/bedekt/.test(r.html), r.html);
      await page.close();
    });
    await test('lijst komt weer terug: volgende sync loopt alle collecties na', async () => {
      const { page } = await boot(browser, base, { version: '1.6.0' });
      const deepAt = await page.evaluate(async () => {
        state.db.syncedAt = state.db.deepAt = Date.now(); state.db.igColls = {};
        __mock.collections = async () => ({ collections: [{ id: '77', name: 'Food', count: 0 }] });
        await runSync({ only: 'ig' }); return state.db.deepAt;
      });
      eq(deepAt, 0);
      await page.close();
    });
    await test('TikTok-favorieten lezen niets: direct stoppen, reden in de melding, collecties niet geprobeerd', async () => {
      const { page } = await boot(browser, base, { version: '1.6.0' });
      const r = await page.evaluate(async () => {
        const urls = []; __mock.ttList = async (a) => { urls.push(a.url); return { tiles: [], complete: false, reason: 'stuck', why: 'de pagina schuift niet mee' }; };
        await runSync({ only: 'tt', deep: true }); return { n: urls.length, err: sync.lastError, done: !!state.db.ttSyncedAt };
      });
      eq([r.n, r.done], [1, false]); ok(/schuift niet mee/.test(r.err), r.err);
      await page.close();
    });
    await test('lijst van collecties niet te lezen: grondige sync haalt niets uit een collectie', async () => {
      const { page } = await boot(browser, base, { version: '1.6.0' });
      const r = await page.evaluate(async () => {
        const mk = (c) => { state.db.posts[c] = { code: c, type: 'reel', mt: 2, owner: 'x', caption: '', savedAt: 5, collections: ['Food'], tags: [], thumb: 't' }; };
        mk('BLIJFT'); state.db.igColls = { 77: 'Food' };
        __mock.collections = async () => ({ collections: [], why: 'bedekt' });
        __mock.collectionPage = async () => ({ items: [{ ...S.ig('ANDER'), colls: [] }], next: null });
        await runSync({ deep: true, only: 'ig' }); return state.db.posts.BLIJFT.collections;
      });
      eq(r, ['Food']);
      await page.close();
    });
    await test('favorieten half gelezen: volgende sync leest door en stopt niet bij wat al bekend is', async () => {
      const { page } = await boot(browser, base, { version: '1.6.0' });
      const r = await page.evaluate(async () => {
        const seen = []; let mode = { complete: false, reason: 'stuck', why: 'x' };
        __mock.ttList = async (a) => { if (/tab=favorites/.test(a.url)) { seen.push(a.known.length); return { tiles: [S.tt('901'), S.tt('902')], ...mode }; } return { tiles: [], complete: true, reason: 'end' }; };
        const go = () => runSync({ only: 'tt' });
        mode = { complete: true, reason: 'end' }; await go();
        mode = { complete: false, reason: 'stuck', why: 'x' }; await go();
        mode = { complete: true, reason: 'end' }; await go(); await go();
        return seen.map(n => n > 0);
      });
      eq(r, [false, true, false, true]);
      await page.close();
    });
    await test('collectielijst half gelezen: aanvullen, niets weghalen, niets afkeuren', async () => {
      const { page } = await boot(browser, base, { version: '1.6.0' });
      const r = await page.evaluate(async () => {
        const mk = (c, o) => { state.db.posts[c] = { code: c, type: 'reel', mt: 2, owner: 'x', caption: '', savedAt: 5, collections: ['Food'], tags: [], thumb: 't', ...o }; };
        mk('BLIJFT'); mk('tt:5', { src: 'tt', vid: '5', type: 'tiktok' }); state.db.igColls = { 77: 'Food', 78: 'Food' };
        __mock.savedPage = async () => ({ items: [{ ...S.ig('N'), colls: ['99'] }], next: null });
        __mock.collections = async () => ({ collections: [{ id: '77', name: 'Food', count: 0 }], partial: true, why: 'duurde te lang' });
        __mock.collectionPage = async () => ({ items: [{ ...S.ig('ANDER'), colls: [] }], next: null });
        const c = __mock.ttCollections; __mock.ttCollections = async () => ({ ...(await c()), collections: [{ id: '1', name: 'Food', count: 1, url: 'https://www.tiktok.com/@me/collection/Food-1' }], partial: true });
        __mock.ttList = async () => ({ tiles: [S.tt('6')], complete: true, reason: 'end' });
        await runSync({ deep: true });
        return [state.db.posts.BLIJFT.collections, state.db.posts['tt:5'].collections, state.db.igColls, state.db.igIdsBad || []];
      });
      eq(r, [['Food'], ['Food'], { 77: 'Food', 78: 'Food' }, []]);
      await page.close();
    });
    await test('half gelezen, daarna leeg: blijft als onvolledig genoteerd', async () => {
      const { page } = await boot(browser, base, { version: '1.6.0' });
      const r = await page.evaluate(async () => {
        const known = []; let mode;
        __mock.ttList = async (a) => { if (/tab=favorites/.test(a.url)) known.push(a.known.length > 0); return mode; };
        const go = async (tiles, complete) => { mode = { tiles, complete, reason: complete ? 'end' : 'stuck', why: 'x' }; await runSync({ only: 'tt' }); };
        await go([S.tt('901')], true); await go([S.tt('901')], false); await go([], true); await go([S.tt('901')], true); await go([S.tt('901')], true);
        return known;
      });
      eq(r.filter((_, i) => i < 5), [false, true, false, false, true]);
      await page.close();
    });
    await test('venster bedekt tijdens fotoposts: stoppen bij de eerste', async () => {
      const { page } = await boot(browser, base, { version: '1.6.0' });
      const r = await page.evaluate(async () => {
        let n = 0; delete state.db.ttSyncedAt;
        __mock.ttList = async (a) => ({ tiles: /tab=favorites/.test(a.url) ? ['1', '2', '3'].map(i => ({ ...S.tt('80' + i), kind: 'photo' })) : [], complete: true, reason: 'end' });
        __mock.ttPhotos = async () => { n++; throw Object.assign(new Error('bedekt'), { code: 'hidden' }); };
        await runSync({ only: 'tt' }); return [n, !!state.db.ttSyncedAt, sync.lastError];
      });
      eq(r.slice(0, 2), [1, false]); ok(/bedekt/.test(r[2]));
      await page.close();
    });
  } finally { await browser.close(); srv.close(); }
}
