// Sync alleen met het gekoppelde Instagram-account; weghalen uit collecties terugdraaien en begrenzen. Verzonnen accounts.
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot, syncNow } from './sync.test.mjs';

const ACCT = ({ id, name, yes }) => {
  window.__asked = []; window.confirm = (m) => { __asked.push(m); return yes !== false; };
  window.AS = (i, n) => { window.__acct = { id: i, name: n }; };
  AS(id, name);
  __mock.account = async () => ({ user: __acct.id, name: __acct.name });
  for (const k of ['savedPage', 'collections', 'collectionPage']) { const f = __mock[k]; __mock[k] = async (a) => ({ ...(await f(a)), acct: __acct.id }); }
};

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  const t = (name, fn, a = {}) => test(name, async () => {
    const { page, errors } = await boot(browser, base, { version: a.version || '1.7.0' });
    await page.evaluate(ACCT, { id: '1', name: 'eigen', ...a });
    await fn(page); eq(errors, []); await page.close();
  });
  const IG = { deep: true, only: 'ig' };
  try {
    console.log('app.js — Instagram-account en weghalen');
    await t('eerste keer: vraagt of het account klopt, onthoudt het en toont het bij instellingen', async (page) => {
      eq((await syncNow(page, IG)).err, ''); eq((await syncNow(page, IG)).err, '');
      const r = await page.evaluate(() => ({ n: __asked.length, q: __asked[0], id: state.db.igAcct.id, s: $('#xStatus').textContent }));
      eq(await page.evaluate(() => __calls.filter(c => c[0] === 'account').map(c => c[1].known)), ['', '1']);
      eq([r.n, r.id], [1, '1']); ok(/@eigen/.test(r.q), r.q); ok(/Instagram-account: @eigen\./.test(r.s), r.s);
    });
    await t('nee gezegd: niets gelezen en niets gekoppeld', async (page) => {
      const { err } = await syncNow(page, IG); ok(/niet gekoppeld/.test(err), err);
      eq(await page.evaluate(() => [!!state.db.igAcct, __calls.some(c => c[0] === 'savedPage'), Object.keys(state.db.posts).length]), [false, false, 0]);
    }, { yes: false });
    await t('naam onbekend: de vraag zegt dat je het zelf op instagram.com moet nakijken', async (page) => {
      eq((await syncNow(page, IG)).err, ''); const q = await page.evaluate(() => __asked[0]); ok(/naam/.test(q) && /Herlaad instagram\.com/.test(q) && !/undefined/.test(q), q);
      eq((await syncNow(page, IG)).err, ''); eq(await page.evaluate(() => __calls.filter(c => c[0] === 'account').map(c => c[1].known)), ['', '1'], 'naam maar een keer opvragen');
    }, { name: '' });
    await t('Instagram geeft minder terug dan het meldt: niets weghalen, wel melden; daarna compleet: wel weghalen', async (page) => {
      const zet = (count, codes) => page.evaluate(([count, codes]) => {
        __mock.collections = async () => ({ collections: [{ id: 'c1', name: 'Food', count }], acct: '1' });
        __mock.collectionPage = async () => ({ items: codes.map(S.ig), next: null, acct: '1' });
      }, [count, codes]);
      const kijk = () => page.evaluate(() => ({ c: state.db.posts.IG6.collections, row: state.db.collCheck.colls[0], s: $('#cStatus').textContent }));
      await zet(6, ['IG1', 'IG2', 'IG3', 'IG4', 'IG5', 'IG6']); eq((await syncNow(page, IG)).err, '');
      await zet(6, ['IG1', 'IG2', 'IG3', 'IG4', 'IG5']); eq((await syncNow(page, IG)).err, '');
      let r = await kijk(); eq([r.c, r.row.extra, r.row.removed || null], [['Food'], ['IG6'], null]); ok(/gaf niet alles terug/.test(r.s) && !/te veel om/.test(r.s), r.s);
      await zet(5, ['IG1', 'IG2', 'IG3', 'IG4', 'IG5']); eq((await syncNow(page, IG)).err, '');
      r = await kijk(); eq([r.c, r.row.removed], [[], ['IG6']]);
    });
    await t('automatische sync vraagt niets en koppelt niets', async (page) => {
      const { err } = await syncNow(page, { auto: true, only: 'ig' }); ok(/bevestig/.test(err), err);
      eq(await page.evaluate(() => [__asked.length, !!state.db.igAcct, __calls.some(c => c[0] === 'savedPage')]), [0, false, false]);
    });
    await t('ander account: Instagram stopt zonder iets te wijzigen, TikTok gaat door', async (page) => {
      await syncNow(page, IG);
      const r = await page.evaluate(async () => {
        const cut = () => JSON.stringify([state.db.posts.IG1, state.db.igSeq, state.db.igColls, state.db.collCheck]);
        const voor = cut(); AS('2', 'werk'); __mock.savedPage = async () => ({ items: [S.ig('VREEMD')], next: null, acct: '2' });
        await runSync({ deep: true }); return { same: voor === cut(), err: sync.lastError, vreemd: !!state.db.posts.VREEMD, tt: !!state.db.posts['tt:222'] };
      });
      eq([r.same, r.vreemd, r.tt], [true, false, true]); ok(/@werk/.test(r.err) && /@eigen/.test(r.err), r.err);
    });
    await t('account wisselt tijdens het lezen: die pagina telt niet mee', async (page) => {
      await syncNow(page, IG);
      const r = await page.evaluate(async () => {
        __mock.savedPage = async ({ maxId }) => maxId ? { items: [S.ig('VREEMD')], next: null, acct: '2' } : { items: [S.ig('NIEUW'), S.ig('IG1')], next: 'p2', acct: '1' };
        await runSync({ deep: true, only: 'ig' }); return { err: sync.lastError, p: Object.keys(state.db.posts).sort(), seq: state.db.igSeq.codes };
      });
      eq(r.p, ['IG1', 'NIEUW']); ok(!r.seq.includes('VREEMD')); ok(/account/.test(r.err), r.err);
    });
    await t('account loskoppelen: de volgende sync vraagt opnieuw, en weghalen blijft daarna uit', async (page) => {
      await page.evaluate(() => { __mock.collectionPage = async () => ({ items: ['IG1', 'IG2', 'IG3', 'IG4', 'IG5'].map(S.ig), next: null, acct: '1' }); }); await syncNow(page, IG);
      const r = await page.evaluate(async () => {
        $('#xAcct').click(); const oud = JSON.parse(JSON.stringify(state.db)); oud.igAcct = { id: '1', name: 'eigen', at: 1 }; mergeInto(state.db, oud); const los = state.db.igAcct.id;
        AS('2', 'werk'); __mock.savedPage = async () => ({ items: [S.ig('IG1')], next: null, acct: '2' }); __mock.collections = async () => ({ collections: [{ id: 'c1', name: 'Food', count: 0 }], acct: '2' });
        __mock.collectionPage = async () => ({ items: ['IG1', 'IG2', 'IG3', 'IG4'].map(S.ig), next: null, acct: '2' });
        await runSync({ deep: true, only: 'ig' }); return { los, err: sync.lastError, id: state.db.igAcct.id, n: __asked.length, ig5: state.db.posts.IG5.collections, extra: state.db.collCheck.colls[0].extra };
      });
      eq(r, { los: '', err: '', id: '2', n: 2, ig5: ['Food'], extra: ['IG5'] });
    });
    await t('oudere extensie zonder accountcontrole: syncen mag, weghalen niet', async (page) => {
      await page.evaluate(() => { delete __mock.account; __mock.collectionPage = async () => ({ items: [S.ig('IG1'), S.ig('IG2')], next: null }); });
      eq((await syncNow(page, IG)).err, '');
      await page.evaluate(() => { __mock.collectionPage = async () => ({ items: [S.ig('IG1')], next: null }); }); eq((await syncNow(page, IG)).err, '');
      const r = await page.evaluate(() => ({ c: state.db.posts.IG2.collections, s: $('#xStatus').textContent })); eq(r.c, ['Food']); ok(/versie 1\.7\.1/.test(r.s), r.s);
    }, { version: '1.6.0' });
    await t('grens: 3 van 5, alles, of meer dan 5 gaat nooit vanzelf weg; een enkele wel', async (page) => {
      eq(await page.evaluate(() => [[3, 5, 2], [1, 1, 1], [1, 5, 0], [6, 100, 94], [2, 4, 2], [1, 2, 1], [2, 8, 6], [5, 40, 35], [0, 9, 9], [2, 54, 52, 53], [2, 54, 52, 52], [2, 54, 52, 0]].map(a => safeToRemove(...a))),
        [false, false, false, false, false, true, true, true, false, false, true, true]);
    });
    await t('zet terug: weggehaalde posts komen terug in de collectie, ook na samenvoegen; Instagram en TikTok', async (page) => {
      const r = await page.evaluate(() => {
        for (const c of ['X1', 'X2']) addPost(state.db, { code: c, savedAt: 1, thumb: 't' }); addPost(state.db, { code: 'tt:9', savedAt: 1, thumb: 't' }); Object.assign(state.db.posts['tt:9'], { src: 'tt', vid: '9' });
        for (const c of ['X1', 'X2', 'tt:9']) { setColl(state.db.posts[c], 'Geluid & "co"', true); setColl(state.db.posts[c], 'Geluid & "co"', false); state.db.posts[c].cm['Geluid & "co"'] -= 5000; }
        state.db.collCheck = { at: 5, complete: true, colls: [{ name: 'Geluid & "co"', ig: 2, local: 2, removed: ['X1', 'X2'], extra: [] }, { name: 'Geluid & "co"', src: 'tt', ig: 0, local: 0, removed: ['9'], extra: [] }] };
        const oud = JSON.parse(JSON.stringify(state.db)); updateSyncUi();
        $('#cStatus [data-restore]').click(); const een = ['X1', 'X2', 'tt:9'].map(c => state.db.posts[c].collections.length); $('#cStatus [data-restore]').click();
        mergeInto(state.db, oud); updateSyncUi();
        return { een, na: ['X1', 'X2', 'tt:9'].map(c => state.db.posts[c].collections.length), row: state.db.collCheck.colls[0], left: !!$('#cStatus [data-restore]'), dirty: !!saveTimer };
      });
      eq(r, { een: [1, 1, 0], na: [1, 1, 1], row: { name: 'Geluid & "co"', ig: 2, local: 4, extra: ['X1', 'X2'] }, left: false, dirty: true });
    });
  } finally { await browser.close(); srv.close(); }
}
