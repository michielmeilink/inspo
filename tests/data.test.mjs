// data.enc: gecomprimeerd opslaan (v2), het oude formaat (v1) blijven lezen, en veilig laden op het wachtwoordscherm.
// Alles met verzonnen data; Michiels data.enc wordt nooit geserveerd.
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot } from './sync.test.mjs';

const PW = 'testtest123';
const DB = (n = 400) => ({ v: 1, updatedAt: 1, collections: ['Food'], posts: Object.fromEntries(Array.from({ length: n }, (_, i) =>
  ['P' + i, { code: 'P' + i, type: 'reel', owner: 'acc' + i, caption: 'Één ✨ voorbeeld met caption nummer ' + i, savedAt: i + 1, collections: ['Food'], tags: ['a'], note: '' }])) });
// Het oude formaat, los van app.js nagebouwd, zodat deze test ook echt de oude bestanden bewaakt.
async function oldBlob(db, pw = PW) {
  const c = globalThis.crypto, b = (x) => Buffer.from(x).toString('base64');
  const salt = c.getRandomValues(new Uint8Array(16)), iv = c.getRandomValues(new Uint8Array(12));
  const k = await c.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  const key = await c.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = await c.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(db)));
  return JSON.stringify({ v: 1, kdf: 'PBKDF2-SHA256', iter: 310000, salt: b(salt), iv: b(iv), ct: b(ct) });
}

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  // Pagina op het wachtwoordscherm; `enc` beantwoordt het verzoek om data.enc.
  const lockPage = async (enc) => {
    const page = await browser.newPage();
    await page.route(/raw\.githubusercontent\.com|api\.github\.com|fonts\.(googleapis|gstatic)\.com|jsdelivr|instagram\.com/, r => r.fulfill({ status: 404, body: '' }));
    await page.route('**/data.enc', enc);
    await page.goto(base + '/index.html');
    return page;
  };
  const count = (page) => page.evaluate(() => state.db ? Object.keys(state.db.posts).length : null);
  try {
    console.log('app.js — data.enc comprimeren en veilig laden');
    const old = await oldBlob(DB());

    await test('nieuw formaat: zelfde inhoud terug, gemarkeerd als gzip en minstens 2,5× kleiner', async () => {
      const { page } = await boot(browser, base);
      const r = await page.evaluate(async ([db, pw]) => {
        const t = await encryptDb(db, pw), o = JSON.parse(t);
        return { v: o.v, z: o.z, len: t.length, back: await decryptDb(t, pw) };
      }, [DB(), PW]);
      eq([r.v, r.z], [2, 'gzip']);
      eq(r.back, DB());
      ok(r.len * 2.5 < old.length, `${r.len} tegenover ${old.length}`);
      await page.close();
    });

    await test('oud formaat blijft leesbaar', async () => {
      const { page } = await boot(browser, base);
      eq(await page.evaluate(([t, pw]) => decryptDb(t, pw), [old, PW]), DB());
      await page.close();
    });

    await test('browser zonder compressie schrijft het oude formaat', async () => {
      const { page } = await boot(browser, base);
      const r = await page.evaluate(async ([db, pw]) => { delete window.CompressionStream; const t = await encryptDb(db, pw); return { v: JSON.parse(t).v, back: await decryptDb(t, pw) }; }, [DB(3), PW]);
      eq(r, { v: 1, back: DB(3) });
      await page.close();
    });

    await test('conflict bij opslaan: oude versie van GitHub samengevoegd, daarna gecomprimeerd bewaard', async () => {
      const { page } = await boot(browser, base);
      await page.waitForFunction(() => !state.saving && !saveTimer);   // de eerste opslag van de testpagina afwachten
      const puts = [];
      await page.route(/api\.github\.com\/.*\/contents\/data\.enc/, (r) => {
        if (r.request().method() === 'GET') return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sha: 'remote', content: Buffer.from(old).toString('base64') }) });
        const b = JSON.parse(r.request().postData()); puts.push(b);
        if (b.sha !== 'remote') return r.fulfill({ status: 409, body: '{}' });
        r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: { sha: 'new' } }) });
      });
      const r = await page.evaluate(async () => {
        state.sha = 'verouderd';
        state.db.posts.LOKAAL = { code: 'LOKAAL', type: 'p', owner: 'x', caption: '', savedAt: 5, collections: [], tags: [] };
        await save(); return $('#status').textContent;
      });
      eq([r, puts.length], ['opgeslagen', 2]);
      const saved = Buffer.from(puts[1].content, 'base64').toString();
      eq(JSON.parse(saved).v, 2);
      const db = await page.evaluate(([t, pw]) => decryptDb(t, pw), [saved, PW]);
      eq([Object.keys(db.posts).length, !!db.posts.LOKAAL, db.posts.P7.caption], [401, true, DB().posts.P7.caption]);
      await page.close();
    });

    await test('traag laden: ontgrendelen kan pas als de bibliotheek binnen is', async () => {
      let go; const wait = new Promise(r => { go = r; });
      const page = await lockPage(async (r) => { await wait; await r.fulfill({ status: 200, body: old }); });
      await page.fill('#pw', PW); await page.press('#pw', 'Enter');
      await page.waitForTimeout(300);
      eq(await page.evaluate(() => [$('#lockBtn').disabled, !!state.db, $('#lockMsg').textContent]), [true, false, 'Bibliotheek laden…']);
      go();
      await page.waitForFunction(() => !$('#lockBtn').disabled);
      eq(await page.inputValue('#pw'), PW, 'getypt wachtwoord blijft staan');
      await page.press('#pw', 'Enter');
      await page.waitForFunction(() => !!state.db);
      eq(await count(page), 400);
      await page.close();
    });

    await test('laden mislukt: geen leeg nieuw dashboard aanbieden', async () => {
      const page = await lockPage(r => r.fulfill({ status: 503, body: '' }));
      await page.waitForFunction(() => /niet ophalen/.test($('#lockMsg').textContent));
      eq(await page.evaluate(() => [$('#lockBtn').disabled, $('#pw2').hidden, /Nog geen data/.test($('#lockIntro').textContent)]), [true, true, false]);
      await page.close();
    });

    await test('echt nieuw (404): dashboard maken kan nog steeds', async () => {
      const page = await lockPage(r => r.fulfill({ status: 404, body: '' }));
      await page.waitForFunction(() => !$('#lockBtn').disabled);
      eq(await page.evaluate(() => [$('#pw2').hidden, $('#lockBtn').textContent]), [false, 'Maak dashboard']);
      await page.close();
    });

    await test('fout wachtwoord en een nieuwer formaat geven elk hun eigen melding; alleen bij het eerste vervalt het onthouden wachtwoord', async () => {
      const page = await lockPage(r => r.fulfill({ status: 200, body: old }));
      await page.waitForFunction(() => !$('#lockBtn').disabled);
      const r = await page.evaluate(async (t) => {
        const out = [];
        store.set('pw', 'fout-fout'); await unlock('fout-fout', true); out.push($('#lockMsg').textContent, store.get('pw', null));
        state.blob = JSON.stringify({ ...JSON.parse(t), v: 9, z: 'onbekend' });
        store.set('pw', 'x'); await unlock('testtest123', true); out.push(/herlaad/i.test($('#lockMsg').textContent), store.get('pw', null), !!state.db);
        return out;
      }, old);
      eq(r, ['Verkeerd wachtwoord.', null, true, 'x', false]);
      await page.close();
    });
  } finally { await browser.close(); srv.close(); }
}
