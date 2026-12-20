// Volgorde van opgeslagen Instagram-posts: de saved-feed bepaalt de volgorde, echte exportdatums blijven staan.
// Alleen verzonnen posts en bestanden.
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot } from './sync.test.mjs';

const HELP = () => {
  const D = 864e5, now = Date.now();
  window.H = {
    D, now,
    // d = dagen geleden opgeslagen volgens inspo; o = extra velden
    mk: (code, d, o = {}) => (state.db.posts[code] = { code, type: 'reel', mt: 2, owner: 'x', caption: '', savedAt: now - d * D, collections: [], tags: [], cv: 9, thumb: 't', audio: { t: 'a' }, ...o }),
    feed: (...pages) => {
      window.__pages = 0;
      __mock.savedPage = async ({ maxId }) => { __pages++; const i = +(maxId || 0); return { items: pages[i].map(c => ({ ...S.ig(c), colls: [] })), next: i + 1 < pages.length ? String(i + 1) : null }; };
    },
    list: () => { render(); return state.list.filter(p => !p.src).map(p => p.code); },
    sync: async (o = {}) => { window.__pages = 0; await runSync({ only: 'ig', ...o }); await flushSave(); return { pages: __pages, err: sync.lastError, full: !!(state.db.igSeq && state.db.igSeq.full) }; },
    seq: (codes, o = {}) => { state.db.igSeq = { t: now, full: true, n: codes.length, codes, ...o }; },
  };
  window.flushSave = async () => { clearTimeout(saveTimer); saveTimer = null; while (state.saving) await new Promise(r => setTimeout(r, 20)); };
  state.db.posts = {}; delete state.db.igSeq;
  state.db.syncedAt = state.db.deepAt = now;
  state.db.igColls = { 1: 'Food' };
};

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  const t = (name, fn) => test(name, async () => {
    const { page, errors } = await boot(browser, base);
    await page.waitForFunction(() => !state.saving && !saveTimer && !sync.running);
    await page.evaluate(HELP);
    await fn(page); eq(errors, []);
    await page.close();
  });
  try {
    console.log('app.js — volgorde van opgeslagen Instagram-posts');
    await t('oude post die later ontdekt wordt, komt tussen zijn buren; savedAt blijft onaangeroerd', async (page) => {
      const r = await page.evaluate(async () => {
        H.mk('GISTEREN', 1); H.mk('VORIGE_MAAND', 30);
        H.feed(['NIEUW', 'GISTEREN', 'GEMIST', 'VORIGE_MAAND']);
        const s = await H.sync(); const p = state.db.posts;
        const d = savedOf(p.GEMIST);
        return { s, list: H.list(), between: d < p.GISTEREN.savedAt && d > p.VORIGE_MAAND.savedAt, raw: p.GISTEREN.savedAt === H.now - H.D };
      });
      eq(r, { s: { pages: 1, err: '', full: true }, list: ['NIEUW', 'GISTEREN', 'GEMIST', 'VORIGE_MAAND'], between: true, raw: true });
    });
    await t('al verkeerd gedateerde posts: 100 van vandaag onder 20 van losse dagen', async (page) => {
      const r = await page.evaluate(() => {
        const a = [], b = [];
        for (let i = 0; i < 20; i++) { H.mk('A' + i, i + 1); a.push('A' + i); }
        for (let i = 0; i < 100; i++) { H.mk('B' + i, i / 86400); b.push('B' + i); }
        H.mk('OUD', 300); const want = [...a, ...b, 'OUD']; H.seq(want);
        return { same: JSON.stringify(H.list()) === JSON.stringify(want), kept: savedOf(state.db.posts.A5) === state.db.posts.A5.savedAt, low: savedOf(state.db.posts.B0) < state.db.posts.A19.savedAt };
      });
      eq(r, { same: true, kept: true, low: true });
    });
    await t('lastige datums: opnieuw bewaard, gelijk, aangrenzend en in de toekomst volgen toch de feed', async (page) => {
      const r = await page.evaluate(() => {
        const out = [];
        const go = (vals) => { state.db.posts = {}; const c = vals.map((v, i) => { H.mk('P' + i, v[0], v[1]); return 'P' + i; }); H.seq(c); const l = H.list(); state.sort = 'old'; const o = H.list(); state.sort = 'new'; out.push(JSON.stringify(l) === JSON.stringify(c) && JSON.stringify(o) === JSON.stringify([...c].reverse())); };
        const ms = 1 / 864e5;
        go([[200], [1], [2], [3], [4]]);                        // opnieuw bewaard staat bovenaan
        go([[5], [5], [5]]);                                    // gelijk
        go([[1], [0], [1 + ms], [1 + 2 * ms]]);                 // aangrenzende milliseconden
        go([[1], [-1], [-1 + 1 / 24]]);                         // toekomst (Codex R11)
        go([[0, { sr: H.now }], [0, { sr: H.now - 2 * H.D }], [0, { sr: H.now - H.D }]]);   // botsende exportdatums
        go([[0]]);
        state.db.posts = {}; for (let i = 0; i < 24; i++) H.mk('T' + i, 1); H.mk('R', 200); H.mk('Q', 3); H.seq(['R', 'T0', 'Q']); H.list();
        out.push(savedOf(state.db.posts.T0) === state.db.posts.T0.savedAt);      // niet omlaag getrokken
        return out;
      });
      eq(r, Array(7).fill(true));
    });
    await t('echte exportdatum wint, ook als die ouder is (Instagram en TikTok); twijfelachtige velden niet', async (page) => {
      const r = await page.evaluate(() => {
        const sec = (d) => Math.round((H.now - d * H.D) / 1000), url = (c) => `https://www.instagram.com/reel/${c}/`;
        for (const c of ['OUD1', 'OUD2', 'MOD', 'COL']) H.mk(c, 0);
        H.mk('tt:111111', 0, { src: 'tt', vid: '111111' }); H.mk('MID', 10);
        const files = [
          { name: 'saved/saved_posts.json', json: { saved_saved_media: [{ title: 'x', string_map_data: { 'Opgeslagen op': { href: url('OUD1'), timestamp: sec(20) }, Anders: { timestamp: sec(1) } } }] } },
          { name: 'saved/saved_posts.json', json: [{ timestamp: sec(40), label_values: [{ label: 'URL', value: url('OUD2') }] }, { last_modified_timestamp: sec(5), label_values: [{ label: 'URL', value: url('MOD') }] }] },
          { name: 'saved/saved_collections.json', json: { saved_saved_collections: [{ title: 'Food', string_map_data: { Name: { href: url('COL'), value: 'y', timestamp: sec(7) } } }] } },
        ];
        H.mk('UNS', 0); H.mk('UNF', 0);
        files.push({ name: 'saved_posts.json', json: { saved_saved_media: [{ title: 'x', string_map_data: { 'Unsaved on': { href: url('UNS'), timestamp: sec(3) } } }] } });
        files.push({ name: 'unsaved_posts.json', json: [{ timestamp: sec(3), label_values: [{ label: 'URL', value: url('UNF') }] }] });
        H.mk('EIGEN', 0); H.mk('LINK', 0);
        files.push({ name: 'saved_posts.json', json: [{ timestamp: sec(3), label_values: [{ label: 'URL', value: url('EIGEN') }, { label: 'Caption', value: 'zie ' + url('LINK') }] }] });
        for (const it of parseExport(files)) addPost(state.db, it);
        addTikToks(state.db, [{ vid: '111111', url: '', savedAt: H.now - 50 * H.D }]);
        const p = state.db.posts; render();
        return { sr: ['OUD1', 'OUD2', 'tt:111111'].map(c => Math.round((H.now - (p[c].sr || 0)) / H.D)), geen: [p.MOD.sr, p.COL.sr, p.UNS.sr, p.UNF.sr, p.LINK.sr], order: state.list.map(x => x.code).slice(-4) };
      });
      eq(r.sr, [20, 40, 50]); eq(r.geen, [null, null, null, null, null]); eq(r.order, ['MID', 'OUD1', 'OUD2', 'tt:111111']);
    });
    await t('samenvoegen: nieuwste lijst wint als geheel, beide kanten op; onbekende post vraagt om herlezen', async (page) => {
      const r = await page.evaluate(() => {
        const P = (c) => ({ code: c, savedAt: 1, collections: [], tags: [] });
        const mk = (t, codes, posts = codes) => ({ collections: [], posts: Object.fromEntries(posts.map(c => [c, P(c)])), igSeq: { t, full: true, codes } });
        const a = mk(1, ['A', 'B']), b = mk(2, ['B', 'A']);
        const ab = mergeDb(a, b).igSeq, ba = mergeDb(b, a).igSeq;
        const c = mergeDb(mk(5, ['A']), mk(1, ['A'], ['A', 'X'])).igSeq;
        const d = mergeDb({ collections: [], posts: { A: P('A') } }, a).igSeq;
        const s1 = mergeDb({ collections: [], posts: { A: { ...P('A'), sr: 5 } } }, { collections: [], posts: { A: { ...P('A'), sr: 9 } } }).posts.A.sr;
        // Import op A (X, nog geen plek) tegen een nieuwere, korte sync op B: het herstel blijft openstaan, beide kanten op.
        const imp = () => { const x = mk(3, ['A'], ['A', 'X']); x.igSeq.full = false; return x; };
        const pend = [mergeDb(imp(), mk(9, ['A'])).igSeq.full, mergeDb(mk(9, ['A']), imp()).igSeq.full];
        // Een post die alleen in een collectie staat en die beide kanten al kennen, vraagt niet steeds om herlezen.
        const both = mergeDb(mk(1, ['A'], ['A', 'Y']), mk(2, ['A'], ['A', 'Y'])).igSeq.full;
        const pm = [placeMissing(new Set(['A', 'B']), ['A', 'U', 'B']), placeMissing(new Set(['B', 'A', 'C']), ['A', 'B', 'U', 'C']), placeMissing(new Set(['A', 'B']), ['A', 'B', 'C', 'D']), placeMissing(new Set(['N', 'A', 'B']), ['U', 'A', 'B']), placeMissing(new Set(['N']), ['U', 'V'])].map(x => x.join(''));
        return { pend, both, pm, ab: ab.codes, ba: ba.codes, full: [ab.full, ba.full], c: c.full, d: d.codes, s1 };
      });
      eq(r, { pend: [false, false], both: true, pm: ['AUB', 'BAUC', 'ABCD', 'NUAB', 'NUV'], ab: ['B', 'A'], ba: ['B', 'A'], full: [true, true], c: false, d: ['A', 'B'], s1: 9 });
    });
    await t('één keer de hele feed lezen, daarna weer kort; grondige sync leest altijd alles', async (page) => {
      const r = await page.evaluate(async () => {
        ['A', 'B', 'C', 'D'].forEach((c, i) => H.mk(c, i + 1));
        H.feed(['A', 'B'], ['C'], ['D', 'E']);
        const a = await H.sync(), b = await H.sync(); state.db.deepAt = 1; H.mk('F', 9, { collections: [] });
        __mock.collections = async () => ({ collections: [] }); state.db.igColls = {};   // geen collecties: alleen de feed telt
        const c = await H.sync();
        return { a, b, c, list: H.list().slice(0, 5) };
      });
      eq(r.a, { pages: 3, err: '', full: true }); eq(r.b, { pages: 1, err: '', full: true }); eq(r.c.pages, 3);
      eq(r.list, ['A', 'B', 'C', 'D', 'E']);
    });
    await t('onderbroken na pagina 1: volgorde klopt al en de volgende sync leest verder', async (page) => {
      const r = await page.evaluate(async () => {
        H.mk('A', 1); H.mk('B', 30);
        H.feed(['N', 'A'], ['X', 'B']); const good = __mock.savedPage;
        __mock.savedPage = async (a) => { if (a.maxId) throw Object.assign(new Error('weg'), { code: 'http' }); return good(a); };
        const a = await H.sync(); const l = H.list(); __mock.savedPage = good;
        return { a: [a.full, !!a.err], l, b: await H.sync(), l2: H.list() };
      });
      eq(r, { a: [false, true], l: ['N', 'A', 'B'], b: { pages: 2, err: '', full: true }, l2: ['N', 'A', 'X', 'B'] });
    });
    await t('feed stopt verdacht vroeg of blijft hangen: niets kwijt, een week rust, echte krimp telt de tweede keer', async (page) => {
      const r = await page.evaluate(async () => {
        const c = Array.from({ length: 10 }, (_, i) => 'K' + i); c.forEach((x, i) => H.mk(x, i + 1)); H.seq(c, { full: false });
        H.feed(c.slice(0, 5));
        const a = await H.sync(); const keep = state.db.igSeq.codes.length;
        H.feed(c.slice(0, 2), c.slice(2, 5)); const cool = await H.sync();
        state.db.igSeq.tried.t -= 8 * H.D; const again = await H.sync(); const after = state.db.igSeq.codes.length;
        H.seq(c, { full: false }); __pages = 0;
        __mock.savedPage = async () => { __pages++; return { items: c.slice(0, 3).map(x => ({ ...S.ig(x), colls: [] })), next: 'zelfde' }; };
        const loop1 = await H.sync(); state.db.igSeq.tried.t -= 8 * H.D; const loop = await H.sync();
        if (loop1.full) loop.full = true;
        return { a, keep, cool, again, after, loop, n: state.db.igSeq.codes.length };
      });
      eq(r.a.full, false); eq(r.keep, 10); eq([r.cool.pages, r.cool.full], [1, false]); eq([r.again.pages, r.again.full, r.after], [2, true, 10]);
      eq([r.loop.pages, r.loop.full, r.n], [2, false, 10]);
    });
    await t('ander apparaat schrijft tijdens het lezen een nieuwere lijst: post blijft op zijn plek', async (page) => {
      const r = await page.evaluate(async () => {
        H.mk('A', 1); H.mk('B', 2); H.mk('C', 30); H.seq(['A', 'B', 'C']);
        H.feed(['A0', 'A'], ['B'], ['C']); const good = __mock.savedPage;
        __mock.savedPage = async (a) => {
          if (a.maxId) mergeInto(state.db, { collections: [], posts: { X: { ...state.db.posts.B, code: 'X', savedAt: H.now } }, igSeq: { t: Date.now() + 5, full: true, codes: ['A', 'B', 'X', 'C'] } });
          return good(a);
        };
        const s = await H.sync();
        return { full: s.full, list: H.list() };
      });
      eq(r, { full: false, list: ['A0', 'A', 'B', 'X', 'C'] });
    });
    await t('post die alleen in een collectie staat, komt onder zijn bekende buur; bestaande datums blijven', async (page) => {
      const r = await page.evaluate(async () => {
        H.mk('A', 10, { collections: ['Food'] }); H.mk('B', 20, { collections: ['Food'] }); H.mk('Z', 1); state.db.deepAt = 1; state.db.collections = ['Food'];
        H.feed(['Z', 'A', 'B']);
        __mock.collections = async () => ({ collections: [{ id: '1', name: 'Food', count: 3 }] });
        __mock.collectionPage = async () => ({ items: ['A', 'X', 'B'].map(c => S.ig(c)), next: null });
        const s = await H.sync();
        return { err: s.err, list: H.list(), b: state.db.posts.B.savedAt === H.now - 20 * H.D };
      });
      eq(r, { err: '', list: ['Z', 'A', 'X', 'B'], b: true });
    });
    await t('gelijke datums met TikTok ertussen; bij twijfel de laagste datum', async (page) => {
      const r = await page.evaluate(() => {
        H.mk('B', 5); H.mk('tt:1', 5, { src: 'tt', vid: '1' }); H.mk('A', 5); H.seq(['A', 'B']); render();
        const mix = state.list.map(p => p.code);
        state.db.posts = {}; H.mk('OUD', 30); H.mk('LAAT', 0); H.mk('tt:2', 1, { src: 'tt', vid: '2' }); H.seq(['OUD', 'LAAT']); render();
        return { mix, tie: state.list.map(p => p.code) };
      });
      eq(r, { mix: ['A', 'B', 'tt:1'], tie: ['tt:2', 'OUD', 'LAAT'] });
    });
    await t('import of oudere versie tijdens het lezen: het herstel blijft openstaan', async (page) => {
      const r = await page.evaluate(async () => {
        const out = [];
        for (const how of ['import', 'merge']) {
          state.db.posts = {}; H.mk('A', 1); H.mk('B', 2); H.seq(['A', 'B']); H.feed(['N', 'A'], ['B']);
          // Midden in de verwerking van pagina 1, als de thumbnail van N wordt opgehaald.
          __mock.bytes = async () => {
            if (state.db.posts.X) return {};
            if (how === 'import') { addPost(state.db, { code: 'X', savedAt: H.now - 9 * H.D }); seqStale(state.db); }
            else mergeInto(state.db, { collections: [], igSeq: { t: 1, full: true, codes: ['A'] }, posts: { X: { code: 'X', savedAt: 1, collections: [], tags: [], thumb: 't' } } });
            return {};
          };
          out.push((await H.sync()).full);
        }
        return out;
      });
      eq(r, [false, false]);
    });
    await t('eerste keer onderbroken, of lus, gevolgd door een afgekapte feed: telt niet als volledig', async (page) => {
      const r = await page.evaluate(async () => {
        const c = Array.from({ length: 10 }, (_, i) => 'K' + i), out = []; c.forEach((x, i) => H.mk(x, i + 1));
        state.db.igSeq = { t: 1, full: false, codes: c.slice(0, 3) }; H.feed(c.slice(0, 3)); out.push((await H.sync()).full);
        H.seq(c, { full: false });
        __mock.savedPage = async () => ({ items: c.slice(0, 5).map(x => ({ ...S.ig(x), colls: [] })), next: 'zelfde' }); out.push((await H.sync()).full);
        state.db.igSeq.tried.t -= 8 * H.D; H.feed(c.slice(0, 5)); out.push((await H.sync()).full);
        state.db.igSeq.tried.t -= 8 * H.D; out.push((await H.sync()).full);
        return out;
      });
      eq(r, [false, false, false, true]);
    });
    await t('niet meer bewaarde post houdt zijn plek over twee syncs; kapotte back-up breekt niets', async (page) => {
      const r = await page.evaluate(async () => {
        ['A', 'X', 'B', 'C'].forEach((c, i) => H.mk(c, i + 1)); H.seq(['A', 'X', 'B', 'C'], { full: false });
        H.feed(['A', 'B'], ['C']); const good = __mock.savedPage;
        __mock.savedPage = async (a) => { if (a.maxId) throw Object.assign(new Error('weg'), { code: 'http' }); return good(a); };
        await H.sync(); __mock.savedPage = good; await H.sync(); const list = H.list();
        for (const igSeq of [{ t: 9e15, full: true }, { t: 'x', codes: ['A'] }, { t: 9e15, codes: [1, null] }, 'x']) mergeInto(state.db, { collections: [], posts: {}, igSeq });
        return { list, na: H.list() };
      });
      eq(r, { list: ['A', 'X', 'B', 'C'], na: ['A', 'X', 'B', 'C'] });
    });
    await t('late vondst tussen twee buren uit dezelfde oude sync trekt ze niet naar vandaag', async (page) => {
      const r = await page.evaluate(() => {
        const s = 1 / 86400, out = [];
        H.mk('A', 30); H.mk('X', 0); H.mk('B', 30 + s); H.mk('tt:1', 1, { src: 'tt', vid: '1' }); H.seq(['A', 'X', 'B']); render();
        out.push(state.list.map(p => p.code).join());
        // Eén post van gisteren boven 117 oude die vandaag ontdekt zijn (de situatie van 19 dec 2026).
        state.db.posts = {}; H.mk('NU', 0); H.mk('G', 1); const c = ['NU', 'G']; for (let i = 0; i < 117; i++) { H.mk('L' + i, (i + 1) * s); c.push('L' + i); } H.mk('OUD', 60); c.push('OUD');
        H.mk('tt:2', 1.5, { src: 'tt', vid: '2' }); H.seq(c); render();
        out.push(state.list.slice(0, 2).map(p => p.code).join(), savedOf(state.db.posts.G) === state.db.posts.G.savedAt, savedOf(state.db.posts.L0) < H.now - H.D);
        return out;
      });
      eq(r, ['tt:1,A,X,B', 'NU,G', true, true]);
    });
    await t('import met de speler open: bewerken blijft op de getoonde post', async (page) => {
      const r = await page.evaluate(async () => {
        H.mk('A', 1); H.mk('B', 2); H.list(); openPost(0);
        const f = new File([JSON.stringify([{ timestamp: Math.round((H.now - 50 * H.D) / 1000), label_values: [{ label: 'URL', value: 'https://www.instagram.com/reel/A/' }] }])], 'saved_posts.json');
        await importFiles([f]);
        const open = currentPost().code; closeScreen(); await new Promise(x => setTimeout(x, 200));
        return { open, na: state.list.map(p => p.code), sr: !!state.db.posts.A.sr };
      });
      eq(r, { open: 'A', na: ['B', 'A'], sr: true });
    });
    await t('eerste sync: collectiepost onder zijn buur, en een import tijdens pagina 1 blijft openstaan', async (page) => {
      const r = await page.evaluate(async () => {
        state.db.deepAt = 1; state.db.collections = ['Food']; H.feed(['A', 'B', 'C']);
        __mock.collections = async () => ({ collections: [{ id: '1', name: 'Food', count: 3 }] });
        __mock.collectionPage = async () => ({ items: ['A', 'X', 'B'].map(c => S.ig(c)), next: null });
        await H.sync(); const list = H.list();
        state.db.posts = {}; delete state.db.igSeq; H.mk('A', 1); H.mk('B', 2); H.feed(['A', 'B']); const good = __mock.savedPage;
        __mock.savedPage = async (a) => { if (!state.db.posts.Y && addPost(state.db, { code: 'Y', savedAt: 1, thumb: 't' })) seqStale(state.db); return good(a); };
        return { list, full: (await H.sync()).full };
      });
      eq(r, { list: ['A', 'X', 'B', 'C'], full: false });
    });
    await t('collectie: onbekende post bovenaan pagina 2 komt onder de laatste van pagina 1', async (page) => {
      const r = await page.evaluate(async () => {
        H.mk('Z', 1); H.mk('A', 30, { collections: ['Food'] }); state.db.deepAt = 1; state.db.collections = ['Food'];
        H.feed(['Z', 'A']);
        __mock.collections = async () => ({ collections: [{ id: '1', name: 'Food', count: 2 }] });
        __mock.collectionPage = async ({ maxId }) => maxId ? { items: [S.ig('X')], next: null } : { items: [S.ig('A')], next: 'p2' };
        await H.sync(); return H.list();
      });
      eq(r, ['Z', 'A', 'X']);
    });
    await t('post zonder plek in de feed staat nooit boven de nieuwste van Instagram (20 dec 2026)', async (page) => {
      const r = await page.evaluate(async () => {
        const out = {};
        // Alleen via een collectie ontdekt, dus met de datum van de sync: hoort bij zijn publicatiedatum, anders net onder de nieuwste.
        H.mk('A', 1); H.mk('B', 40); H.mk('LOS', 0, { takenAt: H.now - 20 * H.D }); H.mk('LOS2', 0); H.mk('tt:1', 0.5, { src: 'tt', vid: '1' }); H.seq(['A', 'B']);
        render(); out.los = state.list.map(p => p.code).join();
        // Stond bovenaan en ontbreekt nu in een volledig gelezen feed.
        state.db.posts = {}; H.mk('U', 0, { takenAt: H.now - 60 * H.D }); H.mk('V', 0, { sr: H.now - 5 * H.D }); H.mk('A', 2); H.mk('B', 40); H.seq(['U', 'V', 'A', 'B']);
        H.feed(['N', 'A', 'B']); state.db.igSeq.full = false; await H.sync(); out.weg = H.list().join();
        out.kept = state.db.igSeq.codes.includes('U'); out.top = state.db.igSeq.top.join();
        // Opnieuw bewaard: de feed zet hem gewoon weer bovenaan.
        H.feed(['U', 'N', 'A', 'B']); await H.sync(); out.terug = H.list().join();
        return out;
      });
      eq(r, { los: 'tt:1,A,LOS2,LOS,B', weg: 'N,A,V,B,U', kept: true, top: 'N,A,B', terug: 'U,N,A,V,B' });
    });
    await t('instellingen noemen de nieuwste posts volgens Instagram, ook een verborgen', async (page) => {
      const r = await page.evaluate(async () => {
        H.mk('A', 1, { owner: 'een' }); H.mk('B', 2, { owner: 'twee', hidden: true }); H.feed(['A', 'B']); await H.sync(); updateSyncUi();
        return $('#xStatus').textContent;
      });
      ok(/Nieuwste volgens Instagram: @een, @twee \(verborgen in inspo\)\./.test(r), r);
    });
  } finally { await browser.close(); srv.close(); }
}
