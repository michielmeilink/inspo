// Task 3/4: de echte app in headless Chromium, met testdatabase, nagebootste extensie en nagebootste GitHub.
// data.enc en thumbs/ worden NOOIT geserveerd: de app begint met een lege testdatabase.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { launch, test, eq, ok } from './lib.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

export function serve() {
  return new Promise((resolve) => {
    const srv = createServer(async (req, res) => {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (path === '/data.enc' || path.startsWith('/thumbs/') || path.includes('..')) { res.writeHead(404); return res.end(); }
      try { const body = await readFile(ROOT + (path === '/' ? 'index.html' : path.slice(1))); res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' }); res.end(body); }
      catch { res.writeHead(404); res.end(); }
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

// Nagebootste extensie in de pagina. window.__mock bepaalt de antwoorden; window.__calls telt aanroepen.
const EXT = (version) => `
  window.__calls = [];
  window.__mock = {};
  let jpeg = null;
  async function tinyJpeg() {
    if (jpeg) return jpeg;
    const c = new OffscreenCanvas(9, 16); const g = c.getContext('2d'); g.fillStyle = '#2a6'; g.fillRect(0, 0, 9, 16);
    const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg' })).arrayBuffer());
    let s = ''; b.forEach(x => s += String.fromCharCode(x)); return (jpeg = btoa(s));
  }
  addEventListener('message', async (e) => {
    const d = e.data;
    if (!d || d.__inspo !== 'req' || e.source !== window) return;
    if (d.cmd === 'hello') return postMessage({ __inspo: 'ready', version: ${JSON.stringify(version)} }, location.origin);
    window.__calls.push([d.cmd, d.args]);
    try {
      const f = window.__mock[d.cmd];
      if (!f) throw Object.assign(new Error('Niet toegestaan'), { code: 'denied' });
      const r = d.cmd === 'bytes' ? (await f(d.args), { b64: await tinyJpeg(), mime: 'image/jpeg' }) : await f(d.args);
      postMessage({ __inspo: 'res', id: d.id, ok: true, ...r }, location.origin);
    } catch (err) { postMessage({ __inspo: 'res', id: d.id, ok: false, error: err.message, code: err.code || 'error' }, location.origin); }
  });
  setTimeout(() => postMessage({ __inspo: 'ready', version: ${JSON.stringify(version)} }, location.origin), 50);
  localStorage.setItem('insp.gh', JSON.stringify({ owner: 'test', repo: 'test', branch: 'main', token: 'test-token' }));
`;

// Standaard-scenario: Instagram met 1 post in "Food"; TikTok met 3 favorieten, "Food" (2) en "Home" (1).
const SCENARIO = `
  const ig = (code) => ({ code, mt: 2, product: 'clips', owner: 'igacc', caption: 'ig ' + code, takenAt: 1, w: 9, h: 16, dur: 3, thumb: 'https://x.cdninstagram.com/' + code + '.jpg', items: [], audio: null });
  const tt = (vid, cover = true) => ({ vid, owner: 'acc' + vid, caption: 'cap ' + vid, cover: cover ? 'https://p16.tiktokcdn-eu.com/' + vid + '~tplv-tiktokx-origin.image?x=1' : '' });
  window.S = { ig, tt };
  window.__mock = {
    savedPage: async () => ({ items: [ig('IG1')], next: null }),
    collections: async () => ({ collections: [{ id: 'c1', name: 'Food', count: 1 }] }),
    collectionPage: async () => ({ items: [ig('IG1')], next: null }),
    media: async () => { throw Object.assign(new Error('weg'), { code: 'gone' }); },
    bytes: async () => ({}),
    ttCollections: async () => ({ profile: 'https://www.tiktok.com/@me', collections: [
      { id: '71', name: 'Food', count: 2, url: 'https://www.tiktok.com/@me/collection/Food-71' },
      { id: '72', name: 'Home', count: 1, url: 'https://www.tiktok.com/@me/collection/Home-72' } ] }),
    ttList: async ({ url }) => /Food-71/.test(url) ? { tiles: [tt('222'), tt('333')], complete: true }
      : /Home-72/.test(url) ? { tiles: [tt('111')], complete: true }
      : { tiles: [tt('222'), tt('333'), tt('111')], complete: true, reason: 'end' },
    ttClose: async () => ({}),
  };
`;

export async function boot(browser, base, { version = '1.3.0' } = {}) {
  const page = await browser.newPage();
  const errors = [], commits = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(EXT(version));
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request(), u = req.url(), m = req.method();
    if (/\/contents\/data\.enc/.test(u) && m === 'GET') return route.fulfill({ status: 404, body: '{}' });
    if (/\/contents\//.test(u) && m === 'PUT') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: { sha: 'put' } }) });
    if (/\/graphql$/.test(u)) { commits.push(...JSON.parse(req.postData()).variables.input.fileChanges.additions.map(a => a.path)); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { createCommitOnBranch: { commit: { oid: 's' } } } }) }); }
    if (/\/git\/blobs/.test(u)) { const b = JSON.parse(req.postData()); commits.push('blob'); return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ sha: 'b' + b.content.length }) }); }
    if (m === 'GET' && /\/git\/trees\//.test(u)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tree: [] }) });
    if (/\/git\/trees/.test(u)) { const b = JSON.parse(req.postData()); commits.push(...b.tree.map(t => t.path)); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sha: 's', object: { sha: 's' }, tree: { sha: 't' } }) });
  });
  await page.route(/raw\.githubusercontent\.com|fonts\.(googleapis|gstatic)\.com|accounts\.google\.com|jsdelivr|instagram\.com|tiktok\.com/, r => r.fulfill({ status: 404, body: '' }));
  await page.goto(base + '/index.html');
  await page.evaluate(SCENARIO);
  await page.waitForFunction(() => typeof unlock === 'function' && ext.ready);
  await page.evaluate(async () => { state.blob = null; await unlock('testtest123', false); });
  return { page, errors, commits };
}
// Standaard grondig (zoals vóór de snelle sync); de snelle sync heeft eigen tests met { auto: true } of { deep: false }.
export const syncNow = (page, opts = { deep: true }) => page.evaluate(async (o) => { await runSync(o); return { err: sync.lastError }; }, opts);
const db = (page, f) => page.evaluate(f);

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  try {
    console.log('app.js — TikTok in de sync');
    await test('eerste sync: TikTok-posts, thumbnails, collecties, export-datum blijft, controle, venster dicht', async () => {
      const { page, errors, commits } = await boot(browser, base);
      await page.evaluate(() => addTikToks(state.db, [{ vid: '111', url: 'https://www.tiktok.com/@x/video/111', savedAt: 1700000000000 }]));
      const r = await syncNow(page);
      eq(r.err, '');
      const d = await db(page, () => ({ p: state.db.posts, colls: state.db.collections, check: state.db.collCheck, tt: state.db.ttSyncedAt, calls: window.__calls.map(c => c[0]) }));
      eq(d.p['tt:222'].src, 'tt');
      ok(/^[0-9a-f]{24}$/.test(d.p['tt:222'].thumb), 'thumb ' + d.p['tt:222'].thumb);
      eq(d.p['tt:222'].owner, 'acc222');
      eq(d.p['tt:222'].caption, 'cap 222');
      eq(d.p['tt:111'].savedAt, 1700000000000, 'export-datum');
      eq(d.p['tt:111'].owner, 'acc111');
      ok(d.p['tt:111'].thumb, 'export-post krijgt thumb');
      ok(d.p['tt:333'].collections.includes('Food'), 'tt:333 in Food');
      ok(d.p['tt:111'].collections.includes('Home'), 'tt:111 in Home');
      ok(d.p.IG1.collections.includes('Food'), 'IG1 in Food');
      eq(d.colls.filter(c => c === 'Food').length, 1, 'Food één keer');
      const food = d.check.colls.find(c => c.src === 'tt' && c.name === 'Food');
      eq([food.ig, food.local], [2, 2]);
      ok(d.check.colls.find(c => c.src === 'tt' && c.name === 'Home'), 'Home-rij');
      ok(d.check.colls.find(c => !c.src && c.name === 'Food'), 'IG-rij blijft');
      ok(d.tt > 0, 'ttSyncedAt');
      ok(d.calls.includes('ttClose'), 'venster gesloten');
      ok(commits.filter(p => p.startsWith('thumbs/')).length >= 4, 'thumbs gecommit: ' + commits.length);
      ok(commits.includes('data.enc'), 'data.enc gecommit');
      eq(errors, []);
    });
    await test('samengevoegde collectie: Instagram-telling negeert TikToks (IG-walk stopt niet te vroeg)', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      await page.evaluate(() => {
        window.__mock.collections = async () => ({ collections: [{ id: 'c1', name: 'Food', count: 2 }] });
        window.__mock.collectionPage = async ({ maxId }) => maxId === 'p2' ? { items: [S.ig('IG2')], next: null } : { items: [S.ig('IG1')], next: 'p2' };
        window.__calls = [];
      });
      await syncNow(page);
      const d = await db(page, () => ({ ig2: state.db.posts.IG2, pages: window.__calls.filter(c => c[0] === 'collectionPage').map(c => c[1].maxId || null) }));
      eq(d.pages, [null, 'p2'], 'IG-pagina\'s');
      ok(d.ig2 && d.ig2.collections.includes('Food'), 'IG2 in Food');
    });
    await test('collecties zonder aantal (van de "Opgeslagen"-pagina): nieuwe post gekoppeld, dubbele naam samen, controle klopt', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      await page.evaluate(() => {
        // Nieuwe post IG3 staat bovenaan de saved-feed (al bekend na pagina 1) én in de tweede "Food" en in "Video".
        window.__mock.savedPage = async () => ({ items: [S.ig('IG3'), S.ig('IG1')], next: null });
        window.__mock.collections = async () => ({ collections: [{ id: 'c1', name: 'Food', count: 0 }, { id: 'c2', name: 'Video', count: 0 }, { id: 'c3', name: 'Food', count: 0 }] });
        window.__mock.collectionPage = async ({ id, maxId }) => id === 'c1' ? { items: [S.ig('IG1')], next: null }
          : id === 'c2' ? (maxId ? { items: [S.ig('IG3')], next: null } : { items: [S.ig('IG1')], next: 'p2' })
          : { items: [S.ig('IG3')], next: null };
      });
      const r = await syncNow(page);
      ok(!r.err || !/instagram/.test(r.err), 'geen Instagram-fout: ' + r.err);
      const d = await db(page, () => ({ ig3: state.db.posts.IG3.collections, rows: state.db.collCheck.colls.filter(x => !x.src) }));
      ok(d.ig3.includes('Food') && d.ig3.includes('Video'), 'IG3 gekoppeld: ' + d.ig3);
      eq(d.rows.map(x => [x.name, x.ig, x.local, x.seen, x.extra.length]), [['Food', 2, 2, 2, 0], ['Video', 2, 2, 2, 0]]);
      const html = await page.evaluate(() => collCheckHtml(state.db.collCheck));
      ok(!/Instagram meldt/.test(html), 'geen afwijking voor Instagram: ' + html);
    });
    await test('incrementeel: TikTok-collectie met juist aantal leest alleen de bovenkant (known); favorieten krijgen known', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      await page.evaluate(() => { window.__calls = []; });
      await syncNow(page);
      const calls = await db(page, () => window.__calls.filter(c => c[0] === 'ttList').map(c => c[1]));
      eq(calls.length, 3, 'favorieten + 2 collecties: ' + JSON.stringify(calls.map(c => c.url)));
      eq([...calls[0].known].sort(), ['111', '222', '333']);
      const food = calls.find(c => /Food-71/.test(c.url));
      eq([...food.known].sort(), ['222', '333'], 'Food known');
    });
    await test('incrementeel: video eruit en andere erin (aantal gelijk) → nieuwe video toch gekoppeld', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      await page.evaluate(() => {
        // Op TikTok: 333 uit Food, 444 (al favoriet, eerder gesynct) erin. Aantal blijft 2.
        state.db.posts['tt:333'].collections = state.db.posts['tt:333'].collections.filter(c => c !== 'Food');
        const before = window.__mock.ttList;
        window.__mock.ttList = async (a) => /Food-71/.test(a.url)
          ? { tiles: [S.tt('444'), S.tt('222')], complete: !a.known, reason: a.known ? 'known' : 'end' } : before(a);
      });
      // 444 bestaat al lokaal (bijv. als favoriet) maar zit nog niet in Food; lokaal staat 333 er nog in (aantal 2 = 2).
      await page.evaluate(() => { state.db.posts['tt:333'].collections.push('Food'); addPost(state.db, { code: 'tt:444', type: 'tiktok', owner: 'acc444', caption: '', savedAt: 1 }); Object.assign(state.db.posts['tt:444'], { src: 'tt', vid: '444', thumb: 'x' }); });
      await syncNow(page);
      ok(await db(page, () => state.db.posts['tt:444'].collections.includes('Food')), '444 in Food');
      ok(await db(page, () => !state.db.posts['tt:333'].collections.includes('Food')), '333 uit Food (volledig gelezen na afwijkend aantal)');
    });
    await test('verwijderd uit IG-collectie: post gaat eruit, blijft eruit na samenvoegen, staat in controle', async () => {
      const { page } = await boot(browser, base, { version: '1.7.0' });
      await page.evaluate(() => { window.confirm = () => true; window.__mock.account = async () => ({ user: '1', name: 'eigen' }); });
      await page.evaluate(() => { window.__mock.collectionPage = async () => ({ items: [S.ig('IG1'), S.ig('IG2')], next: null }); });
      await syncNow(page);
      ok(await db(page, () => state.db.posts.IG2.collections.includes('Food')), 'IG2 eerst in Food');
      const remoteOld = await db(page, () => JSON.parse(JSON.stringify(state.db)));   // oudere versie, bijv. op GitHub
      await page.evaluate(() => { window.__mock.collectionPage = async () => ({ items: [S.ig('IG1')], next: null }); });
      eq((await syncNow(page)).err, '');
      const d = await page.evaluate((remote) => {
        const before = state.db.posts.IG2.collections.slice();
        delete remote.posts.IG2.cm;                       // oude data zonder tijdstempel
        mergeInto(state.db, remote);
        const row = state.db.collCheck.colls.find(r => !r.src && r.name === 'Food');
        return { before, after: state.db.posts.IG2.collections, ig1: state.db.posts.IG1.collections, row, html: collCheckHtml(state.db.collCheck) };
      }, remoteOld);
      ok(!d.before.includes('Food'), 'IG2 uit Food na sync');
      ok(!d.after.includes('Food'), 'IG2 blijft uit Food na samenvoegen');
      ok(d.ig1.includes('Food'), 'IG1 blijft in Food');
      eq(d.row.removed, ['IG2']);
      ok(/Uit deze collectie gehaald/.test(d.html), 'melding in controle');
    });
    await test('samenvoegen: later opnieuw toegevoegd wint van oudere verwijdering', async () => {
      const { page } = await boot(browser, base);
      const r = await page.evaluate(() => {
        const a = { code: 'X', collections: [], cm: { Food: 100 }, tags: [] };
        const b = { code: 'X', collections: ['Food'], cm: { Food: 200 }, tags: [] };
        mergeColls(a, b);
        const c = { code: 'X', collections: ['Food'], cm: { Food: 300 }, tags: [] };
        const d = { code: 'X', collections: [], cm: { Food: 200 }, tags: [] };
        mergeColls(c, d);
        const e = { code: 'X', collections: ['A'], tags: [] }, f = { code: 'X', collections: ['B'], tags: [] };
        mergeColls(e, f);
        return [a.collections, c.collections, e.collections, a.cm.Food];
      });
      eq(r, [['Food'], ['Food'], ['A', 'B'], 200]);
    });
    await test('veiligheidsgrens: meer dan de helft weg → niets weghalen, wel melden', async () => {
      const { page } = await boot(browser, base);
      await page.evaluate(() => { window.__mock.collectionPage = async () => ({ items: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'].map(S.ig), next: null }); });
      await syncNow(page);
      await page.evaluate(() => { window.__mock.collectionPage = async () => ({ items: [S.ig('A1')], next: null }); });
      await syncNow(page);
      const d = await db(page, () => ({ n: Object.values(state.db.posts).filter(p => !p.src && p.collections.includes('Food')).length, row: state.db.collCheck.colls.find(r => !r.src && r.name === 'Food') }));
      // Eerste sync haalde IG1 al uit Food (1 van 7); nu zouden er 5 van 6 weg moeten: te veel, dus niets.
      eq(d.n, 6, 'A1..A6 blijven');
      eq(d.row.extra.length, 5);
    });
    await test('verwijderd uit TikTok-collectie: post gaat eruit bij volledige doorloop', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      await page.evaluate(() => {
        window.__mock.ttCollections = async () => ({ profile: 'https://www.tiktok.com/@me', collections: [
          { id: '71', name: 'Food', count: 1, url: 'https://www.tiktok.com/@me/collection/Food-71' },
          { id: '72', name: 'Home', count: 1, url: 'https://www.tiktok.com/@me/collection/Home-72' } ] });
        const before = window.__mock.ttList;
        window.__mock.ttList = async (a) => /Food-71/.test(a.url) ? { tiles: [S.tt('222')], complete: true, reason: 'end' } : before(a);
      });
      eq((await syncNow(page)).err, '');
      const d = await db(page, () => ({ c333: state.db.posts['tt:333'].collections, c222: state.db.posts['tt:222'].collections, ig: state.db.posts.IG1.collections }));
      ok(!d.c333.includes('Food'), '333 uit Food');
      ok(d.c222.includes('Food'), '222 blijft');
      ok(d.ig.includes('Food'), 'Instagram-post in dezelfde collectie blijft');
    });
    await test('carousels: Instagram- en TikTok-slides bewaard; viewer bladert met pijl omlaag en vegen', async () => {
      const { page, errors, commits } = await boot(browser, base, { version: '1.4.0' });
      await page.evaluate(() => {
        const car = { ...S.ig('CAR1'), mt: 8, items: [1, 2, 3].map(k => ({ w: 1080, h: 1350, image: 'https://x.cdninstagram.com/car' + k + '.jpg', video: k === 2 ? 'https://x/v.mp4' : null })) };
        window.__mock.savedPage = async () => ({ items: [S.ig('IG1'), car], next: null });
        window.__mock.media = async ({ code }) => code === 'CAR1' ? { media: car } : { media: S.ig(code) };
        const before = window.__mock.ttList;
        window.__mock.ttList = async (a) => /tab=favorites/.test(a.url) ? { tiles: [S.tt('222'), S.tt('333'), { ...S.tt('444'), kind: 'photo' }], complete: true, reason: 'end' } : before(a);
        window.__mock.ttPhotos = async ({ url }) => { window.__photoUrl = url; return { images: [1, 2].map(k => ({ url: 'https://p16.tiktokcdn-eu.com/p' + k + '.jpeg', w: 1080, h: 1920 })), from: 'json' }; };
      });
      eq((await syncNow(page)).err, '');
      const d = await page.evaluate(() => ({ car: state.db.posts.CAR1, tt: state.db.posts['tt:444'], url: window.__photoUrl }));
      eq(d.car.slides.length, 3, 'IG-slides');
      eq(d.car.slides.map(s => !!s.v), [false, true, false], 'video-slide gemarkeerd');
      eq([d.tt.photo, d.tt.slides.length, d.tt.n], [1, 2, 2], 'TikTok-fotopost');
      eq(d.url, 'https://www.tiktok.com/@acc444/photo/444');
      ok(commits.filter(c => c.startsWith('thumbs/')).length >= 5 + 3, 'slides gecommit: ' + commits.length);
      // Tweede sync: niets opnieuw.
      await page.evaluate(() => { window.__calls = []; });
      await syncNow(page);
      eq(await page.evaluate(() => window.__calls.filter(c => c[0] === 'ttPhotos').length), 0, 'geen tweede keer ttPhotos');
      // Viewer: TikTok-fotopost opent als eigen carousel.
      await page.setViewportSize({ width: 375, height: 812 });
      const v = await page.evaluate(async () => {
        setView('all'); state.sort = 'new'; render();
        const i = state.list.findIndex(p => p.code === 'tt:444');
        openPost(i);
        await new Promise(r => setTimeout(r, 400));
        const count = () => document.querySelector('.vp-count')?.textContent;
        const out = [count(), !!document.querySelector('#sCrop img.full')?.src];
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        await new Promise(r => setTimeout(r, 300));
        out.push(count());
        const w = document.querySelector('.vp');
        const o = { pointerId: 3, pointerType: 'touch', isPrimary: true, bubbles: true, clientX: 300, clientY: 400 };
        w.dispatchEvent(new PointerEvent('pointerdown', o));
        w.dispatchEvent(new PointerEvent('pointerup', { ...o, clientX: 150 }));
        await new Promise(r => setTimeout(r, 300));
        out.push(count(), document.querySelector('#sMPos').textContent);
        return out;
      });
      eq(v[0], '1/2'); ok(v[1], 'slide-afbeelding geladen'); eq(v[2], '2/2', 'pijl omlaag');
      eq(v[3], '2/2', 'laatste slide: vegen blijft');
      eq(errors, []);
    });
    await test('twee TikTok-collecties met dezelfde naam tellen samen', async () => {
      const { page } = await boot(browser, base);
      await page.evaluate(() => {
        window.__mock.ttCollections = async () => ({ profile: 'https://www.tiktok.com/@me', collections: [
          { id: '81', name: 'Colombia', count: 1, url: 'https://www.tiktok.com/@me/collection/Colombia-81' },
          { id: '82', name: 'Colombia', count: 1, url: 'https://www.tiktok.com/@me/collection/Colombia-82' } ] });
        window.__mock.ttList = async ({ url }) => /-81/.test(url) ? { tiles: [S.tt('501')], complete: true } : /-82/.test(url) ? { tiles: [S.tt('502')], complete: true } : { tiles: [S.tt('501'), S.tt('502')], complete: true };
      });
      await syncNow(page);
      const row = await db(page, () => state.db.collCheck.colls.filter(c => c.src === 'tt' && c.name === 'Colombia'));
      eq(row.length, 1, 'één rij');
      eq([row[0].ig, row[0].local, row[0].extra], [2, 2, []]);
      await page.evaluate(() => { window.__calls = []; });
      await syncNow(page);
      const second = await db(page, () => window.__calls.filter(c => c[0] === 'ttList').map(c => c[1]));
      ok(second.filter(c => /Colombia/.test(c.url)).every(c => c.known), 'tweede sync: Colombia alleen met known');
    });
    await test('niet ingelogd op TikTok: fout met "tiktok:", Instagram-resultaat bewaard', async () => {
      const { page } = await boot(browser, base);
      await page.evaluate(() => { window.__mock.ttCollections = async () => { throw Object.assign(new Error('Log in op tiktok.com in deze browser en probeer het opnieuw.'), { code: 'login' }); }; });
      const r = await syncNow(page);
      ok(/^tiktok: Log in/.test(r.err), 'fout: ' + r.err);
      ok(await db(page, () => !!state.db.posts.IG1 && !!state.db.syncedAt && !state.db.ttSyncedAt), 'IG bewaard, TikTok niet als klaar gemarkeerd');
      eq(await db(page, () => window.__calls.some(c => c[0] === 'ttClose')), true, 'venster toch dicht');
    });
    await test('cover ontbreekt: post zonder thumb; volgende sync vult hem aan', async () => {
      const { page } = await boot(browser, base);
      await page.evaluate(() => { const L = window.__mock.ttList; window.__mock.ttList = async (a) => { const r = await L(a); r.tiles = r.tiles.map(t => t.vid === '333' ? { ...t, cover: '' } : t); return r; }; });
      await syncNow(page);
      ok(await db(page, () => state.db.posts['tt:333'] && !state.db.posts['tt:333'].thumb), 'eerst zonder thumb');
      await page.evaluate(() => {
        window.__mock.ttList = async () => ({ tiles: [S.tt('222'), S.tt('333'), S.tt('111')], complete: true });
        window.__calls = [];
      });
      await syncNow(page);
      ok(await db(page, () => !!state.db.posts['tt:333'].thumb), 'thumb aangevuld');
      const known = await db(page, () => window.__calls.find(c => c[0] === 'ttList')[1].known);
      eq(known, [], 'favoriet zonder thumb → favorieten helemaal doorlopen');
    });
    await test('stoppen tijdens TikTok-thumbnails: lopende groepje van vier gecommit, volgende sync gaat verder', async () => {
      const { page, commits } = await boot(browser, base);
      await page.evaluate(() => {
        const L = window.__mock.ttList; window.__mock.ttList = async (a) => /tab=favorites/.test(a.url) ? { tiles: Array.from({ length: 10 }, (_, i) => S.tt('90' + i)), complete: true, reason: 'end' } : L(a);
        window.__n = 0; window.__mock.bytes = async ({ url }) => { if (/tiktokcdn/.test(url) && ++__n === 1) sync.stop = true; return {}; };
      });
      await syncNow(page);
      const first = await db(page, () => Object.values(state.db.posts).filter(p => p.src === 'tt' && p.thumb).length);
      eq([first, await db(page, () => __n)], [4, 4], 'na stop');
      ok(commits.some(p => p.startsWith('thumbs/')), 'gecommit');
      ok(await db(page, () => !state.db.ttSyncedAt), 'niet als klaar gemarkeerd');
      await page.evaluate(() => { window.__mock.bytes = async () => ({}); });
      await syncNow(page);
      eq(await db(page, () => Object.values(state.db.posts).filter(p => p.src === 'tt' && /^90/.test(p.vid) && p.thumb).length), 10);
    });
    await test('wall: TikTok mét thumb = echte thumbnail, zonder thumb = kaart', async () => {
      const { page, errors } = await boot(browser, base);
      await page.evaluate(() => { const L = window.__mock.ttList; window.__mock.ttList = async (a) => { const r = await L(a); r.tiles = r.tiles.map(t => t.vid === '333' ? { ...t, cover: '' } : t); return r; }; });
      await syncNow(page);
      await page.evaluate(() => { setView('all'); });
      const tiles = await page.evaluate(() => {
        const out = {};
        for (const t of document.querySelectorAll('#wall .tile')) {
          const p = state.list[+t.dataset.i]; const c = t.querySelector('.crop');
          out[p.code] = { thumb: c.classList.contains('thumb'), card: c.classList.contains('ttcard'), img: !!c.querySelector('img') };
        }
        return out;
      });
      eq(tiles['tt:222'], { thumb: true, card: false, img: true });
      eq(tiles['tt:333'], { thumb: false, card: true, img: false });
      eq(errors, []);
    });
    await test('mobiele buurpost (ghost): TikTok mét thumb zonder kaart en afspeelteken', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      const g = await page.evaluate(() => { ghostFill(state.db.posts['tt:222']); return document.querySelector('#sGhost').innerHTML; });
      ok(!/ttcard|tt-play/.test(g), g);
    });
    await test('collectiecontrole: TikTok-afwijking als "TikTok meldt", link naar TikTok; TikTok-sync in status', async () => {
      const { page } = await boot(browser, base);
      await page.evaluate(() => {
        window.__mock.ttCollections = async () => ({ profile: 'https://www.tiktok.com/@me', collections: [
          { id: '71', name: 'Food', count: 2, url: 'https://www.tiktok.com/@me/collection/Food-71' },
          { id: '72', name: 'Home', count: 3, url: 'https://www.tiktok.com/@me/collection/Home-72' } ] });
      });
      await syncNow(page);
      await page.evaluate(() => { state.db.posts['tt:999'] = { ...state.db.posts['tt:111'], code: 'tt:999', vid: '999', url: 'https://www.tiktok.com/@acc111/video/999', collections: ['Home'] }; });
      await syncNow(page);
      await page.evaluate(() => { openSettings(); updateSyncUi(); });
      const half = await page.evaluate(() => document.querySelector('#cStatus').innerHTML);
      ok(/<b>Home<\/b>: TikTok meldt 3, inspo heeft 2\./.test(half) && /niet weggehaald, want TikTok gaf niet alles terug/.test(half), half);
      eq(await db(page, () => state.db.posts['tt:999'].collections), ['Home'], 'TikTok gaf minder terug dan gemeld: niets weg');
      await page.evaluate(() => { const f = window.__mock.ttCollections; window.__mock.ttCollections = async () => { const r = await f(); r.collections[1].count = 1; return r; }; });
      await syncNow(page, { deep: true });
      await page.evaluate(() => updateSyncUi());
      const html = await page.evaluate(() => document.querySelector('#cStatus').innerHTML);
      eq(await db(page, () => state.db.posts['tt:999'].collections), [], 'alles teruggegeven: wel weg');
      ok(/Uit deze collectie gehaald/.test(html), 'weggehaald gemeld: ' + html);
      ok(/https:\/\/www\.tiktok\.com\/@acc111\/video\/999/.test(html) || /tiktok\.com\/@[^"]*\/video\/999/.test(html), 'link naar TikTok: ' + html);
      ok(!/instagram\.com\/p\/tt/.test(html), 'geen Instagram-link voor TikTok');
      ok(/Instagram en TikTok/.test(html), 'kop noemt beide bronnen');
      ok(/Laatste TikTok-sync/.test(await page.evaluate(() => document.querySelector('#xStatus').textContent)), 'xStatus');
    });
    await test('export-post die geen favoriet meer is en geen thumb heeft: geen eindeloze volledige runs', async () => {
      const { page } = await boot(browser, base);
      await page.evaluate(() => addTikToks(state.db, [{ vid: '900', url: 'https://www.tiktok.com/@x/video/900', savedAt: 1 }]));
      await syncNow(page);
      await page.evaluate(() => { window.__calls = []; });
      await syncNow(page);
      const known = await db(page, () => window.__calls.find(c => c[0] === 'ttList')[1].known);
      ok(known.length >= 3, 'incrementeel: ' + JSON.stringify(known));
    });
    await test('favorieten niet tot het einde gelezen: TikTok niet als klaar gemarkeerd, melding', async () => {
      const { page } = await boot(browser, base);
      await page.evaluate(() => { const L = window.__mock.ttList; window.__mock.ttList = async (a) => /tab=favorites/.test(a.url) ? { ...(await L(a)), complete: false, reason: 'cap' } : L(a); });
      const r = await syncNow(page);
      ok(/^tiktok: .*favorieten/.test(r.err), 'fout: ' + r.err);
      ok(await db(page, () => !state.db.ttSyncedAt), 'ttSyncedAt niet gezet');
    });
    await test('"alles opnieuw": TikTok volledig, ook als een flush ttSyncedAt terugzet', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      await page.evaluate(() => {
        delete state.db.syncedAt; delete state.db.ttSyncedAt;   // zoals #xFull
        const S0 = window.__mock.savedPage;
        window.__mock.savedPage = async (a) => { state.db.ttSyncedAt = 1; return S0(a); };   // zoals mergeInto met remote
        window.__calls = [];
      });
      await syncNow(page);
      eq(await db(page, () => window.__calls.find(c => c[0] === 'ttList')[1].known), [], 'volledig');
    });
    await test('Instagram-fout houdt TikTok niet tegen; Instagram niet als klaar gemarkeerd', async () => {
      const { page } = await boot(browser, base);
      await page.evaluate(() => { window.__mock.savedPage = async () => { throw Object.assign(new Error('Log in op instagram.com in deze browser en probeer het opnieuw.'), { code: 'login' }); }; });
      const r = await syncNow(page);
      ok(/^instagram: Log in op instagram\.com/.test(r.err), 'fout: ' + r.err);
      const d = await db(page, () => ({ tt: Object.values(state.db.posts).filter(p => p.src === 'tt' && p.thumb).length, synced: state.db.syncedAt, ttSynced: state.db.ttSyncedAt, started: state.db.syncStartedAt }));
      eq(d.tt, 3, 'TikTok-posts met thumb');
      ok(!d.synced, 'Instagram niet als klaar gemarkeerd');
      ok(d.ttSynced > 0, 'TikTok wel klaar');
      ok(d.started, 'onderbroken Instagram-sync blijft gemarkeerd om te hervatten');
    });
    await test('"Post niet gevonden" uit de saved-feed wordt een duidelijke inlogmelding', async () => {
      const { page } = await boot(browser, base);
      await page.evaluate(() => { window.__mock.savedPage = async () => { throw Object.assign(new Error('Post niet gevonden'), { code: 'gone' }); }; });
      const r = await syncNow(page);
      ok(/^instagram: .*ingelogd op instagram\.com/.test(r.err), 'fout: ' + r.err);
      ok(!/Post niet gevonden/.test(r.err), 'geen misleidende melding: ' + r.err);
    });
    await test('Instagram én TikTok mislukken: beide fouten in de melding', async () => {
      const { page } = await boot(browser, base);
      await page.evaluate(() => {
        window.__mock.savedPage = async () => { throw Object.assign(new Error('Log in op instagram.com.'), { code: 'login' }); };
        window.__mock.ttCollections = async () => { throw Object.assign(new Error('Log in op tiktok.com.'), { code: 'login' }); };
      });
      const r = await syncNow(page);
      ok(/instagram: Log in op instagram\.com\..*tiktok: Log in op tiktok\.com\./.test(r.err), 'fout: ' + r.err);
    });
    await test('oude extensie (1.2.0): geen TikTok-aanroepen, geen fout', async () => {
      const { page } = await boot(browser, base, { version: '1.2.0' });
      const r = await syncNow(page);
      eq(r.err, '');
      eq(await db(page, () => window.__calls.filter(c => /^tt/.test(c[0])).length), 0);
    });
    console.log('app.js — snelle sync');
    await test('snel: niets nieuw → geen collectielijst, geen IG-collecties, TikTok-collecties met gelijk aantal overgeslagen', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      await page.evaluate(() => { window.__calls = []; });
      eq((await syncNow(page, {})).err, '');
      const calls = await db(page, () => window.__calls.map(c => c[0] + (c[1] && c[1].url ? ' ' + c[1].url : '')));
      ok(!calls.includes('collections'), 'geen collectielijst: ' + calls);
      ok(!calls.some(c => c.startsWith('collectionPage')), 'geen collectiepagina\'s');
      eq(calls.filter(c => c.startsWith('ttList')).length, 1, 'alleen favorieten: ' + calls);
      ok(await db(page, () => state.db.deepAt > 0), 'deepAt van eerste (grondige) sync');
    });
    await test('snel: nieuwe post met collectie-id uit de saved-feed → direct gekoppeld zonder collectie-walk', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      await page.evaluate(() => {
        window.__mock.savedPage = async () => ({ items: [{ ...S.ig('IG9'), colls: ['c1'] }, { ...S.ig('IG1'), colls: ['c1'] }], next: null });
        window.__calls = [];
      });
      eq((await syncNow(page, {})).err, '');
      const d = await db(page, () => ({ c: state.db.posts.IG9.collections, calls: window.__calls.map(c => c[0]) }));
      ok(d.c.includes('Food'), 'IG9 in Food: ' + d.c);
      ok(!d.calls.includes('collections') && !d.calls.includes('collectionPage'), 'geen lijst/walk: ' + d.calls);
    });
    await test('snel: onbekend collectie-id → lijst één keer vers gelezen en gekoppeld', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      await page.evaluate(() => {
        window.__mock.savedPage = async () => ({ items: [{ ...S.ig('IG8'), colls: ['c5'] }], next: null });
        window.__mock.collections = async () => ({ collections: [{ id: 'c1', name: 'Food', count: 0 }, { id: 'c5', name: 'Motion', count: 0 }] });
        window.__calls = [];
      });
      eq((await syncNow(page, {})).err, '');
      const d = await db(page, () => ({ c: state.db.posts.IG8.collections, calls: window.__calls.map(c => c[0]) }));
      ok(d.c.includes('Motion'), 'IG8 in Motion: ' + d.c);
      eq(d.calls.filter(c => c === 'collections').length, 1);
      ok(!d.calls.includes('collectionPage'), 'geen walk');
    });
    await test('snel zonder collectie-id\'s (oude extensie): nieuwe post → collecties lezen tot pagina zonder werk', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      await page.evaluate(() => {
        window.__mock.savedPage = async () => ({ items: [S.ig('IG7'), S.ig('IG1')], next: null });
        window.__mock.collectionPage = async ({ maxId }) => maxId ? { items: [S.ig('IG1')], next: null } : { items: [S.ig('IG7')], next: 'p2' };
        window.__calls = [];
      });
      eq((await syncNow(page, {})).err, '');
      const d = await db(page, () => ({ c: state.db.posts.IG7.collections, calls: window.__calls.map(c => c[0]) }));
      ok(d.c.includes('Food'), 'IG7 in Food');
      ok(!d.calls.includes('collections'), 'lijst uit de vorige keer');
    });
    await test('automatisch: TikTok hooguit ±1 keer per dag; grondig na een week', async () => {
      const { page } = await boot(browser, base);
      await syncNow(page);
      await page.evaluate(() => { window.__calls = []; });
      await syncNow(page, { auto: true });
      eq(await db(page, () => window.__calls.filter(c => /^tt/.test(c[0])).length), 0, 'geen TikTok kort na de vorige');
      await page.evaluate(() => { state.db.deepAt -= 8 * 864e5; window.__calls = []; });
      await syncNow(page, { auto: true });
      const calls = await db(page, () => window.__calls.map(c => c[0]));
      ok(calls.includes('collections') && calls.includes('ttCollections'), 'grondig: ' + calls);
    });
    await test('mislukte automatische sync: niet bij elk bezoek opnieuw (2 uur rust)', async () => {
      const { page } = await boot(browser, base);
      const n = await page.evaluate(async () => {
        delete state.db.syncedAt; state.db.syncStartedAt = Date.now(); state.db.syncTryAt = Date.now();
        window.__calls = []; maybeAutoSync(); await new Promise(r => setTimeout(r, 300));
        return window.__calls.length;
      });
      eq(n, 0);
    });
    await test('TikTok-fotopost gaat niet naar Instagrams media (gaf "Ongeldige post-code")', async () => {
      const { page } = await boot(browser, base, { version: '1.4.0' });
      await page.evaluate(() => {
        addPost(state.db, { code: 'tt:999', type: 'tiktok', owner: 'acc999', caption: '', savedAt: 1 });
        Object.assign(state.db.posts['tt:999'], { src: 'tt', vid: '999', photo: 1, thumb: 'x' });
        window.__mock.ttPhotos = async () => { throw Object.assign(new Error('nee'), { code: 'http' }); };
      });
      await syncNow(page);
      eq(await db(page, () => window.__calls.filter(c => c[0] === 'media' && /^tt:/.test(c[1].code)).length), 0);
    });
    await test('TikTok toont geen collecties: favorieten toch gesynct, melding', async () => {
      const { page } = await boot(browser, base, { version: '1.5.0' });
      await page.evaluate(() => {
        window.__mock.ttCollections = async () => ({ profile: 'https://www.tiktok.com/@me', collections: [], collectionsError: 'TikTok toont je collecties niet.' });
      });
      const r = await syncNow(page);
      eq(r.err, '');
      ok(await db(page, () => !!state.db.posts['tt:222']), 'favoriet binnen');
    });
    console.log('app.js — sync per platform en syncmenu');
    await test('alleen tiktok: geen Instagram-aanroepen, syncedAt blijft; alleen instagram: geen TikTok', async () => {
      const { page } = await boot(browser, base, { version: '1.5.0' });
      await syncNow(page);
      const before = await db(page, () => state.db.syncedAt);
      await page.evaluate(() => { window.__calls = []; });
      eq((await syncNow(page, { only: 'tt' })).err, '');
      const a = await db(page, () => ({ calls: window.__calls.map(c => c[0]), at: state.db.syncedAt }));
      ok(!a.calls.some(c => /^(savedPage|collections|collectionPage|media)$/.test(c)), 'geen IG: ' + a.calls);
      ok(a.calls.includes('ttCollections'), 'wel TikTok');
      eq(a.at, before, 'syncedAt onaangeroerd');
      await page.evaluate(() => { window.__calls = []; });
      eq((await syncNow(page, { only: 'ig' })).err, '');
      const b = await db(page, () => window.__calls.map(c => c[0]));
      ok(b.includes('savedPage') && !b.some(c => /^tt/.test(c)), 'alleen IG: ' + b);
    });
    await test('syncmenu: knop opent menu met tijden per platform; klik op tiktok start alleen TikTok', async () => {
      const { page } = await boot(browser, base, { version: '1.5.0' });
      await syncNow(page);
      await page.evaluate(() => { window.__calls = []; updateSyncUi(); });
      await page.click('#btnSync');
      const txt = await page.textContent('#syncMenu');
      ok(/instagram\s*net/.test(txt) && /tiktok\s*net/.test(txt) && /koppel in instellingen/.test(txt), 'menu: ' + txt);
      ok(await page.$eval('[data-sync="yt"]', b => b.disabled), 'youtube uit zonder client-ID');
      await page.click('[data-sync="tt"]');
      ok(await page.$eval('#syncMenu', m => m.hidden), 'menu dicht');
      await page.waitForFunction(() => !sync.running && window.__calls.length);
      const calls = await db(page, () => window.__calls.map(c => c[0]));
      ok(calls.includes('ttCollections') && !calls.includes('savedPage'), 'alleen TikTok: ' + calls);
      await page.click('#btnSync'); await page.keyboard.press('Escape');
      ok(await page.$eval('#syncMenu', m => m.hidden), 'Esc sluit');
    });
    await test('video laadt niet (extensie herladen): thumbnail blijft, echte reden en herlaad-melding i.p.v. "niet meer beschikbaar"', async () => {
      const { page } = await boot(browser, base, { version: '1.5.0' });
      await syncNow(page);
      await page.evaluate(() => {
        window.__mock.media = async () => { throw Object.assign(new Error('Extensie niet bereikbaar: Extension context invalidated.'), { code: 'ext' }); };
        state.view = 'all'; render();
        openPost(state.list.findIndex(p => p.code === 'IG1'));
      });
      await page.waitForSelector('#sCrop .blocked', { timeout: 15000 });
      const d = await page.evaluate(() => ({ why: $('#sCrop .blocked').textContent, gone: $('#sCrop').classList.contains('gone'), img: !!$('#sCrop img'), noted: ext.staleNoted, goneCache: [...goneCache] }));
      ok(/herlaad deze pagina/.test(d.why), 'reden: ' + d.why);
      ok(!d.gone && d.img, 'niet als weg, thumbnail blijft');
      ok(d.noted, 'herlaad-melding getoond');
      eq(d.goneCache.includes('IG1'), false, 'niet onthouden als weg');
    });
    await test('ago: leesbare tijden', async () => {
      const { page } = await boot(browser, base);
      const r = await page.evaluate(() => [0, 30e3, 15 * 60e3, 3 * 3600e3, 26 * 3600e3, 4 * 864e5].map(d => d ? ago(Date.now() - d) : ago(0)));
      eq(r, ['nog nooit', 'net', '15 min geleden', '3 uur geleden', 'gisteren', '4 dagen geleden']);
    });
  } finally { await browser.close(); srv.close(); }
}
