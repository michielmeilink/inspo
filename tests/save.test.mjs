// Sync opslaan op GitHub: beelden en database samen in één verzoek, zonder werk van een ander apparaat te overschrijven.
// Nagebootste repository; er gaat niets naar GitHub.
import { createHash } from 'node:crypto';
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot } from './sync.test.mjs';

const gitSha = (buf) => createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');

// Repo met één branch. hooks: gql(repo) en patch(repo) draaien vlak vóór die stap en mogen { status, json } teruggeven.
async function fakeRepo(page, hooks = {}) {
  const repo = { head: 'h0', n: 0, files: {}, at: { h0: {} }, seq: [], blobs: {}, trees: {}, calls: { graphql: 0, blobs: 0 }, commit(add) { Object.assign(this.files, add); this.head = 'h' + ++this.n; this.at[this.head] = { ...this.files }; } };
  const json = (route, body, status = 200, headers = {}) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': '*', ...headers }, body: JSON.stringify(body) });
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request(), u = req.url(), m = req.method(); if (m !== 'GET') repo.seq.push(m + ' ' + u.split('/').pop().split('?')[0]);
    const b = req.postData() ? JSON.parse(req.postData()) : {};
    if (/\/graphql$/.test(u)) {
      repo.calls.graphql++;
      const forced = hooks.gql && await hooks.gql(repo); if (forced) return json(route, forced.json || {}, forced.status || 200, forced.headers);
      const i = b.variables.input;
      if (i.expectedHeadOid !== repo.head) return json(route, { data: { createCommitOnBranch: null }, errors: [{ message: 'branch moved' }] });
      repo.commit(Object.fromEntries(i.fileChanges.additions.map(a => [a.path, Buffer.from(a.contents, 'base64')])));
      return json(route, { data: { createCommitOnBranch: { commit: { oid: repo.head } } } });
    }
    if (/\/contents\/data\.enc/.test(u)) {
      const f = (m === 'GET' && repo.at[new URL(u).searchParams.get('ref')] || repo.files)['data.enc'];
      if (m === 'GET' && hooks.read) { const forced = await hooks.read(repo, req); if (forced) return json(route, {}, forced.status); }
      if (m === 'PUT') {
        if (f && b.sha !== gitSha(f)) return json(route, {}, 409);
        repo.commit({ 'data.enc': Buffer.from(b.content, 'base64') }); return json(route, { content: { sha: gitSha(repo.files['data.enc']) } });
      }
      return f ? json(route, { sha: gitSha(f), content: f.toString('base64') }) : json(route, {}, 404);
    }
    if (/\/git\/blobs$/.test(u)) { repo.calls.blobs++; const buf = Buffer.from(b.content, 'base64'), sha = gitSha(buf); repo.blobs[sha] = buf; return json(route, { sha }, 201); }
    if (/\/git\/trees\/h\d+/.test(u)) return json(route, { tree: Object.keys(repo.at[u.match(/trees\/(h\d+)/)[1]]).map(path => ({ path })) });
    if (/\/git\/trees$/.test(u)) { const sha = 't' + Object.keys(repo.trees).length; repo.trees[sha] = b.tree; return json(route, { sha }, 201); }
    if (/\/git\/commits$/.test(u)) return json(route, { sha: 'c:' + b.tree + ':' + b.parents[0] }, 201);
    if (/\/git\/commits\//.test(u)) return json(route, { tree: { sha: 'x' } });
    if (m === 'PATCH') {
      const forced = hooks.patch && await hooks.patch(repo); if (forced) return json(route, {}, forced.status);
      const [, tree, parent] = b.sha.split(':');
      if (parent !== repo.head) return json(route, {}, 422);
      repo.commit(Object.fromEntries(repo.trees[tree].map(t => [t.path, repo.blobs[t.sha]]))); return json(route, {});
    }
    return json(route, { object: { sha: repo.head } });
  });
  return repo;
}
// n posts zonder thumbnail in de feed; alleen de feed telt.
const PREP = (n) => {
  clearTimeout(saveTimer); saveTimer = null;
  state.db.posts = {}; state.db.syncedAt = state.db.deepAt = Date.now(); state.db.igColls = { 1: 'Food' };
  __mock.savedPage = async () => ({ items: Array.from({ length: n }, (_, i) => ({ ...S.ig('P' + i), colls: [] })), next: null });
  window.__busy = 0; window.__max = 0;
  __mock.bytes = async () => { __max = Math.max(__max, ++__busy); await new Promise(r => setTimeout(r, 15)); __busy--; return {}; };
};
const RUN = async () => { await runSync({ only: 'ig' }); const sha = state.sha; clearTimeout(saveTimer); if (saveTimer) await save(); saveTimer = null; return { err: sync.lastError, sha, max: __max }; };
const readDb = (page, buf) => page.evaluate(async (t) => { const d = await decryptDb(t, state.password); return { codes: Object.keys(d.posts).sort(), thumbs: Object.values(d.posts).map(p => p.thumb).filter(Boolean) }; }, buf.toString());
const otherDevice = (page) => page.evaluate(() => encryptDb({ v: 1, updatedAt: 1, collections: [], posts: { VAN_IPHONE: { code: 'VAN_IPHONE', type: 'p', savedAt: 5, collections: [], tags: ['telefoon'], note: '', thumb: 'x', editedAt: 5 } } }, state.password));

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  const start = async (n, hooks) => {
    const { page, errors } = await boot(browser, base);
    await page.waitForFunction(() => !state.saving && !saveTimer && !sync.running);
    const repo = await fakeRepo(page, hooks);
    await page.evaluate(PREP, n);
    return { page, errors, repo };
  };
  // Elke tussenstand op GitHub noemt alleen beelden die er dan ook staan.
  const everyCommit = async (page, repo) => {
    for (const [h, files] of Object.entries(repo.at)) if (files['data.enc']) eq((await readDb(page, files['data.enc'])).thumbs.filter(t => t !== 'x' && !files[`thumbs/${t}.bin`]), [], 'commit ' + h);
  };
  const complete = async (page, repo, n) => {
    const d = await readDb(page, repo.files['data.enc']);
    eq(d.codes.filter(c => /^P/.test(c)).length, n, 'posts'); eq(d.thumbs.filter(t => t !== 'x' && !repo.files[`thumbs/${t}.bin`]), [], 'elke thumbnail in de database bestaat ook als bestand');
    eq(d.thumbs.filter(t => t !== 'x').length, n, 'thumbnails');
    return d;
  };
  try {
    console.log('app.js — sync opslaan op GitHub');
    await test('50 beelden: twee verzoeken in plaats van ruim vijftig, hooguit vier downloads tegelijk', async () => {
      const { page, errors, repo } = await start(50);
      const r = await page.evaluate(RUN);
      eq(r.err, ''); eq(repo.calls, { graphql: 2, blobs: 0 }); eq(r.max, 4);
      await everyCommit(page, repo);
      await complete(page, repo, 50);
      eq(r.sha, gitSha(repo.at.h2['data.enc']), 'sha klopt voor de volgende opslag'); eq(errors, []);
      await page.close();
    });
    await test('ander apparaat slaat op tijdens de sync: samengevoegd, niets overschreven', async () => {
      let other, once = true;
      const { page, repo } = await start(6, { gql: (repo) => { if (once) { once = false; repo.commit({ 'data.enc': Buffer.from(other) }); } } });
      other = await otherDevice(page);
      eq((await page.evaluate(RUN)).err, '');
      const d = await complete(page, repo, 6); ok(d.codes.includes('VAN_IPHONE'), 'post van de telefoon blijft'); eq(repo.calls.blobs, 0);
      await page.close();
    });
    await test('één verzoek niet toegestaan: oude route, ook daar wordt niets overschreven', async () => {
      let other, once = true;
      const { page, repo } = await start(6, { gql: () => ({ status: 403, json: { message: 'Resource not accessible by personal access token' } }), patch: (repo) => { if (once) { once = false; repo.commit({ 'data.enc': Buffer.from(other) }); } } });
      other = await otherDevice(page);
      eq((await page.evaluate(RUN)).err, '');
      const d = await complete(page, repo, 6); ok(d.codes.includes('VAN_IPHONE')); eq(repo.calls.graphql, 1);
      ok(repo.calls.blobs <= 8 + 1, 'beelden niet opnieuw geüpload: ' + repo.calls.blobs);
      await page.close();
    });
    await test('opslaan mislukt één keer: de beelden gaan alsnog mee', async () => {
      let fail = 1;
      const { page, repo } = await start(45, { gql: () => fail ? { status: 500 } : null, patch: () => fail-- > 0 ? { status: 500 } : null });
      const r = await page.evaluate(RUN);
      ok(/500/.test(r.err), 'fout gemeld: ' + r.err);
      const d = await readDb(page, repo.files['data.enc']);
      eq(d.thumbs.filter(t => !repo.files[`thumbs/${t}.bin`]), []); ok(d.thumbs.length >= 40);
      await page.close();
    });
    await test('limiet van GitHub bereikt: geen extra verzoeken via de oude route', async () => {
      const { page, repo } = await start(5, { gql: () => ({ status: 403, json: { message: 'You have exceeded a secondary rate limit' } }) });
      const r = await page.evaluate(async () => { await runSync({ only: 'ig' }); clearTimeout(saveTimer); saveTimer = null; return sync.lastError; });
      ok(/limiet/i.test(r), r); eq(repo.seq.filter(x => /graphql/.test(x)).length, 1, 'één poging: ' + repo.seq);
      eq(await page.evaluate(() => Object.values(state.db.posts).filter(p => p.thumb).length), 0, 'niets als bewaard genoemd'); eq(repo.calls.blobs, 0);
      await page.close();
    });
    await test('notitie tijdens het ophalen: de opslag noemt nog geen beelden die er niet zijn', async () => {
      const { page, repo } = await start(8);
      await page.evaluate(() => { let n = 0; const f = __mock.bytes; __mock.bytes = async (a) => { if (++n === 6) { state.db.posts.P0.note = 'hoi'; state.db.posts.P0.editedAt = Date.now(); await save(); } return f(a); }; });
      eq((await page.evaluate(RUN)).err, ''); ok(repo.seq[0].startsWith('PUT'), 'eerst de gewone opslag: ' + repo.seq);
      await everyCommit(page, repo); await complete(page, repo, 8);
      await page.close();
    });
    await test('gewone opslag wacht op de sync: wijziging van de telefoon blijft', async () => {
      let other, saving;
      const { page, repo } = await start(4, { gql: async (repo) => { if (!saving) { saving = true; repo.commit({ 'data.enc': Buffer.from(other) }); await page.evaluate(() => { state.db.posts.P0.note = 'hoi'; state.db.posts.P0.editedAt = Date.now(); window.__s = save(); }); await new Promise(r => setTimeout(r, 400)); } } });
      other = await otherDevice(page);
      eq((await page.evaluate(async () => { await runSync({ only: 'ig' }); await __s; clearTimeout(saveTimer); saveTimer = null; return sync.lastError; })), '');
      const d = await readDb(page, repo.files['data.enc']); ok(d.codes.includes('VAN_IPHONE'), 'telefoon: ' + d.codes); await everyCommit(page, repo);
      await page.close();
    });
    await test('database van ander apparaat niet te lezen: nooit overschrijven', async () => {
      const { page, repo } = await start(4);
      const foreign = Buffer.from(await page.evaluate(() => encryptDb({ collections: [], posts: {} }, 'anderwachtwoord'))); repo.commit({ 'data.enc': foreign });
      await page.evaluate(async () => { await runSync({ only: 'ig' }); clearTimeout(saveTimer); saveTimer = null; await save(); });
      ok(repo.files['data.enc'].equals(foreign), 'onaangeroerd');
      await page.close();
    });
    await test('kopie in de browser hoort bij een andere versie: toch de echte versie van GitHub gebruiken', async () => {
      const { page, repo } = await start(4); repo.commit({ 'data.enc': Buffer.from(await otherDevice(page)) });
      // Grote bestanden: GitHub geeft alleen het kenmerk, de inhoud komt apart of uit de lokale kopie. Die kopie is hier verouderd.
      await page.route(/contents\/data\.enc/, (route) => route.request().method() !== 'GET' ? route.fallback()
        : /raw/.test(route.request().headers().accept) ? route.fulfill({ body: repo.files['data.enc'].toString() })
        : route.fulfill({ contentType: 'application/json', body: JSON.stringify({ sha: gitSha(repo.files['data.enc']), content: '' }) }));
      await page.evaluate(async (sha) => { store.set('cache', await encryptDb({ collections: [], posts: {} }, state.password)); store.set('cacheSha', sha); }, gitSha(repo.files['data.enc']));
      eq((await page.evaluate(RUN)).err, '');
      ok((await readDb(page, repo.files['data.enc'])).codes.includes('VAN_IPHONE'), 'telefoon blijft');
      await page.close();
    });
    await test('start met mislukte download en oude kopie: eerste opslag mengt, overschrijft niet', async () => {
      const { page, repo } = await start(0); repo.commit({ 'data.enc': Buffer.from(await otherDevice(page)) });
      let down = true;
      await page.route(/contents\/data\.enc/, (route) => route.request().method() !== 'GET' ? route.fallback()
        : /raw/.test(route.request().headers().accept) ? (down ? route.fulfill({ status: 500, body: '' }) : route.fulfill({ body: repo.files['data.enc'].toString() }))
        : route.fulfill({ contentType: 'application/json', body: JSON.stringify({ sha: gitSha(repo.files['data.enc']), content: '' }) }));
      await page.evaluate(async () => { store.set('cache', await encryptDb({ collections: [], posts: {} }, state.password)); store.del('cacheSha'); await loadBlob(); });
      down = false; await page.evaluate(async () => { await save(); });
      ok((await readDb(page, repo.files['data.enc'])).codes.includes('VAN_IPHONE'), 'telefoon blijft');
      await page.close();
    });
    await test('GitHub geeft bij een vaste versie oudere inhoud terug: niet samenvoegen, niets overschrijven', async () => {
      const { page, repo } = await start(4);
      const old = await page.evaluate(() => encryptDb({ v: 1, updatedAt: 0, collections: [], posts: {} }, state.password));
      const now = Buffer.from(await otherDevice(page)); repo.commit({ 'data.enc': now });
      await page.route(/contents\/data\.enc/, (route) => route.request().method() !== 'GET' ? route.fallback()
        : /raw/.test(route.request().headers().accept) ? route.fulfill({ body: old })
        : route.fulfill({ contentType: 'application/json', body: JSON.stringify({ sha: gitSha(repo.files['data.enc']), content: '' }) }));
      ok((await page.evaluate(RUN)).err, 'fout gemeld'); ok(repo.files['data.enc'].equals(now), 'onaangeroerd');
      await page.close();
    });
    await test('GitHub antwoordt zonder commit: telt niet als opgeslagen', async () => {
      const { page, repo } = await start(5, { gql: () => ({ json: { data: { createCommitOnBranch: { commit: null } }, errors: [{ message: 'Something went wrong' }] } }) });
      eq((await page.evaluate(RUN)).err, ''); await everyCommit(page, repo); await complete(page, repo, 5);
      await page.close();
    });
    for (const [naam, forced] of [
      ['in een gewoon antwoord', { json: { errors: [{ message: 'You have exceeded a secondary rate limit' }] } }],
      ['alleen in de foutenlijst', { status: 403, json: { errors: [{ message: 'API rate limit exceeded' }] } }],
      ['alleen in de kopregels', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }],
    ]) await test(`limiet van GitHub ${naam}: herkend, geen oude route`, async () => {
      const { page, repo } = await start(5, { gql: () => forced });
      const r = await page.evaluate(async () => { await runSync({ only: 'ig' }); clearTimeout(saveTimer); saveTimer = null; return sync.lastError; });
      ok(/limiet/i.test(r), r); eq([repo.calls.graphql, repo.calls.blobs], [1, 0]);
      await page.close();
    });
    await test('oude route met 409 in plaats van 422: opnieuw samenvoegen', async () => {
      let other, once = true;
      const { page, repo } = await start(5, { gql: () => ({ status: 403 }), patch: (repo) => { if (once) { once = false; repo.commit({ 'data.enc': Buffer.from(other) }); return { status: 409 }; } } });
      other = await otherDevice(page);
      eq((await page.evaluate(RUN)).err, '');
      ok((await complete(page, repo, 5)).codes.includes('VAN_IPHONE'));
      await page.close();
    });
    await test('opslaan blijft mislukken bij TikTok-fotoposts: stoppen bij de eerste, niet als klaar markeren', async () => {
      const { page } = await start(0, { gql: () => ({ status: 500 }), patch: () => ({ status: 500 }) });
      const r = await page.evaluate(async () => {
        let n = 0; delete state.db.ttSyncedAt;
        __mock.ttList = async (a) => ({ tiles: /tab=favorites/.test(a.url) ? [1, 2, 3, 4].map(i => ({ ...S.tt('80' + i), kind: 'photo' })) : [], complete: true, reason: 'end' });
        __mock.ttPhotos = async () => { n++; return { images: Array.from({ length: 41 }, (_, k) => ({ url: 'https://p16.tiktokcdn-eu.com/p' + n + k + '.jpeg', w: 9, h: 16 })) }; };
        await runSync({ only: 'tt' }); clearTimeout(saveTimer); saveTimer = null;
        return { n, klaar: !!state.db.ttSyncedAt, slides: Object.values(state.db.posts).filter(p => p.slides).length, err: /500/.test(sync.lastError) };
      });
      eq(r, { n: 1, klaar: false, slides: 0, err: true });
      await page.close();
    });
    await test('GitHub zegt onterecht dat de database niet bestaat: niet overschrijven', async () => {
      const { page, repo } = await start(4, { read: () => ({ status: 404 }) });
      const now = Buffer.from(await otherDevice(page)); repo.commit({ 'data.enc': now });
      const err = await page.evaluate(async () => { await runSync({ only: 'ig' }); clearTimeout(saveTimer); saveTimer = null; return sync.lastError; });
      ok(err, 'fout gemeld'); ok(repo.files['data.enc'].equals(now), 'onaangeroerd');
      await page.close();
    });
    await test('notitie tijdens het versleutelen: blijft klaarstaan om bewaard te worden', async () => {
      const { page } = await start(4);
      const r = await page.evaluate(async () => {
        const f = encryptDb; let first = true, tijdens;
        encryptDb = (db, pw) => { const uit = f(db, pw); if (first) { first = false; state.db.posts.P0.note = 'hoi'; state.db.posts.P0.editedAt = Date.now(); markDirty(); } return uit; };
        const show = updateSyncUi; updateSyncUi = (...a) => { if (!first && tijdens === undefined) tijdens = !!saveTimer || state.saving; return show(...a); };
        await runSync({ only: 'ig' }); clearTimeout(saveTimer); saveTimer = null; encryptDb = f; updateSyncUi = show;
        return tijdens;
      });
      eq(r, true);
      await page.close();
    });
    await test('juiste volgorde zichtbaar zodra de feed gelezen is, ook zonder nieuwe posts', async () => {
      const { page } = await start(0);
      const r = await page.evaluate(async () => {
        const mk = (code, d, o) => { state.db.posts[code] = { code, type: 'reel', mt: 2, owner: 'x', caption: '', savedAt: Date.now() - d * 864e5, collections: [], tags: [], cv: 9, thumb: 't', audio: { t: 'a' }, ...o }; };
        mk('OUD', 0); mk('G', 1); mk('V', 2); mk('CAR', 3, { mt: 8 }); render(); const voor = state.list.map(p => p.code);
        __mock.savedPage = async () => ({ items: ['G', 'V', 'OUD', 'CAR'].map(c => ({ ...S.ig(c), mt: c === 'CAR' ? 8 : 2, colls: [] })), next: null });
        let go; __mock.media = () => new Promise(r => { go = () => r({ media: S.ig('CAR') }); });
        const s = runSync({ only: 'ig' }); while (!go) await new Promise(r => setTimeout(r, 20));
        const tijdens = [sync.running, ...state.list.map(p => p.code)]; go(); await s; clearTimeout(saveTimer); saveTimer = null;
        return { voor, tijdens };
      });
      eq(r, { voor: ['OUD', 'G', 'V', 'CAR'], tijdens: [true, 'G', 'V', 'OUD', 'CAR'] });
      await page.close();
    });
  } finally { await browser.close(); srv.close(); }
}
