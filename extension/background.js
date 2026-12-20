// inspo sync — praat met instagram.com in jouw eigen, ingelogde browsersessie.
'use strict';
importScripts('tiktok.js');   // ttReadTiles, ttReadCollections, ttScrollStep, ttClick, ttProfile, ttLoggedOut, ttPageState
importScripts('igpage.js');   // igUsername, igReadCollections, igLoggedOut

const APP_ID = '936619743392459';   // het app-id dat instagram.com zelf gebruikt voor zijn web-API
const IG = 'https://www.instagram.com';
const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const VERSION = chrome.runtime.getManifest().version;
const ALLOWED_ORIGINS = ['https://inspo.michielmeilink.com', 'http://localhost:8765'];

function codeToId(code) {
  let id = 0n;
  for (const ch of code.slice(0, 11)) {
    const v = ALPHA.indexOf(ch);
    if (v < 0) throw new Error('Ongeldige post-code: ' + code);
    id = id * 64n + BigInt(v);
  }
  return id.toString();
}

function fail(message, code) { return Object.assign(new Error(message), { code }); }
const HEADERS = { 'X-IG-App-ID': APP_ID, 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' };

/* Eerst direct vanuit de extensie proberen. Lukt dat niet (cookies niet meegestuurd), dan
 * het verzoek uitvoeren in een instagram.com-tab, waar het een gewoon same-origin verzoek is. */
let viaTab = false;

async function direct(path) {
  const r = await fetch(IG + path, { credentials: 'include', headers: HEADERS });
  return { status: r.status, text: await r.text() };
}

function waitLoaded(tabId) {
  return new Promise((resolve) => {
    const done = () => { chrome.tabs.onUpdated.removeListener(listener); resolve(); };
    const listener = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
    chrome.tabs.onUpdated.addListener(listener);
    setTimeout(done, 20000);
  });
}

async function igTabId() {
  const tabs = await chrome.tabs.query({ url: IG + '/*' });
  if (tabs.length) return tabs[0].id;
  const tab = await chrome.tabs.create({ url: IG + '/', active: false, pinned: true });
  await waitLoaded(tab.id);
  return tab.id;
}

async function inTab(path) {
  const tabId = await igTabId();
  const [{ result }] = await inTime(chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    args: [path, HEADERS],
    func: async (p, headers) => {
      const r = await fetch(p, { credentials: 'include', headers });
      return { status: r.status, text: await r.text() };
    },
  }));
  return result;
}

const looksJson = (t) => /^\s*\{/.test(t || '');

async function api(path) {
  let res = viaTab ? await inTab(path) : await direct(path);
  if (!viaTab && (res.status === 401 || res.status === 403 || (res.status === 200 && !looksJson(res.text)))) {
    viaTab = true;
    res = await inTab(path);
  }
  let j = null;
  if (looksJson(res.text)) { try { j = JSON.parse(res.text); } catch {} }
  const msg = (j && j.message) || '';
  if (res.status === 429) throw fail('Instagram vraagt om even te wachten. Probeer het over een uur opnieuw.', 'rate');
  // Een HTML-pagina met status 200 (ook via de tab) = Instagram stuurt je naar het inlogscherm.
  if (/login_required|checkpoint/.test(msg) || res.status === 401 || (res.status === 200 && !j)) throw fail('Log in op instagram.com in deze browser en probeer het opnieuw.', 'login');
  if (res.status === 404 || (res.status === 400 && /media|not found|invalid/i.test(msg))) throw fail('Post niet gevonden', 'gone');
  if (res.status !== 200 || !j) throw fail(`Instagram gaf status ${res.status}${msg ? ': ' + msg : ''}.`, 'http');
  if (j.status === 'fail') throw fail(msg || 'Instagram weigerde het verzoek.', 'fail');
  return j;
}

/* ---------- Media normaliseren ---------- */
function pick(cands, minW) {
  const list = (cands || []).filter((c) => c && c.url).sort((a, b) => a.width - b.width);
  return list.find((c) => c.width >= minW) || list[list.length - 1] || null;
}
function item(m) {
  const video = (m.video_versions || []).slice().sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
  const thumb = pick(m.image_versions2 && m.image_versions2.candidates, 480);
  const large = pick(m.image_versions2 && m.image_versions2.candidates, 1080);
  return {
    type: m.media_type, w: m.original_width || 0, h: m.original_height || 0, dur: m.video_duration || 0,
    video: video ? video.url : null, image: large ? large.url : null, thumb: thumb ? thumb.url : null,
  };
}
function audioOf(m) {
  const clip = m.clips_metadata || {};
  const music = (clip.music_info && clip.music_info.music_asset_info)
    || (m.music_metadata && m.music_metadata.music_info && m.music_metadata.music_info.music_asset_info);
  if (music) return { artist: music.display_artist || '', title: music.title || '', original: false };
  const os = clip.original_sound_info;
  if (os) return { artist: (os.ig_artist && os.ig_artist.username) || '', title: os.original_audio_title || '', original: true };
  return null;
}
function media(m) {
  const items = Array.isArray(m.carousel_media) && m.carousel_media.length ? m.carousel_media.map(item) : [item(m)];
  const first = items[0] || {};
  return {
    code: m.code, mt: m.media_type, product: m.product_type || '',
    owner: (m.user && m.user.username) || (m.owner && m.owner.username) || '',
    caption: (m.caption && m.caption.text) || '',
    takenAt: (m.taken_at || 0) * 1000,
    w: first.w, h: first.h, dur: first.dur, thumb: first.thumb, items, audio: audioOf(m),
    // Collecties waarin je deze post bewaarde (saved-feed): het dashboard koppelt dan direct, zonder elke collectie te lezen.
    ...(Array.isArray(m.saved_collection_ids) ? { colls: m.saved_collection_ids.map(String) } : {}),
  };
}
const feedItems = (j) => (j.items || []).map((x) => x.media || x).filter((m) => m && m.code).map(media);

/* ---------- TikTok: je eigen pagina's lezen ----------
 * Geen API en geen handtekeningen: we openen je favorieten en collecties in een eigen klein venster
 * (niet gefocust, wel zichtbaar: lazy load en oneindig scrollen werken alleen in een zichtbaar tabblad),
 * scrollen rustig per schermhoogte en lezen de tegels met de functies uit tiktok.js, in de geïsoleerde
 * wereld van de extensie. Het dashboard sluit het venster na de sync met ttClose. */
const TT = 'https://www.tiktok.com';
let ttWin = null;      // { windowId, tabId }
let ttClosed = false;  // venster door de gebruiker gesloten tijdens deze sync: niet stilletjes een nieuw openen
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Geeft Chrome na een halve minuut geen antwoord uit de pagina (bevroren tabblad), dan niet eeuwig wachten.
function inTime(p, ms = 30000) {
  let t;
  return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(fail('De pagina in het sync-venster reageert niet.', 'stuck')), ms); })]).finally(() => clearTimeout(t));
}
// Een venster dat helemaal bedekt is, laadt niets. Dan halen we het naar voren, hooguit twee keer per platform.
let fronts = 0;
const HIDDEN_MSG = 'het sync-venster is bedekt of geminimaliseerd en laadt daardoor niets. Laat het tijdens de sync zichtbaar staan';
async function ensureVisible(windowId, state) {
  for (let moved = false; ; moved = true) {
    if (!(await state()).hidden) return moved ? 'weer' : true;   // 'weer' = was bedekt, nu weer zichtbaar
    if (fronts >= 2) return false;
    fronts++;
    await chrome.windows.update(windowId, { focused: true, state: 'normal' });
    await sleep(1000);
  }
}
const ttVisible = () => ensureVisible(ttWin.windowId, () => ttRun(ttPageState));
async function ttNeedVisible() { if (!(await ttVisible())) throw fail(HIDDEN_MSG, 'hidden'); }
function ttPause() { return sleep(1200 + Math.random() * 1300); }

async function ttTab(create = false) {
  if (ttWin) { try { await chrome.tabs.get(ttWin.tabId); return ttWin.tabId; } catch { ttWin = null; ttClosed = true; } }
  if (ttClosed || !create) throw fail('Het TikTok-venster is gesloten. De TikTok-sync is gestopt.', 'closed');
  const w = await chrome.windows.create({ url: TT + '/', focused: false, type: 'normal', width: 760, height: 900 });
  ttWin = { windowId: w.id, tabId: w.tabs[0].id };
  await waitLoaded(ttWin.tabId);
  return ttWin.tabId;
}
async function ttRun(func, ...args) {
  const tabId = await ttTab();
  const [{ result }] = await inTime(chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func, args }));
  return result;
}
async function ttGo(url) {
  const tabId = await ttTab(true);
  await chrome.tabs.update(tabId, { url });
  await waitLoaded(tabId);
  await ttNeedVisible();
}
// Wacht tot test() iets oplevert, hooguit ms milliseconden.
async function ttWait(test, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await test();
    if (v || Date.now() > end) return v;
    await sleep(500);
  }
}
const ttLoginError = () => fail('Log in op tiktok.com in deze browser en probeer het opnieuw.', 'login');

// Favorieten openen op je profiel: eerst de tab Favorieten, dan wachten tot er tegels staan.
async function ttOpenFavorites(profile) {
  await ttGo(profile);
  const clicked = await ttWait(() => ttRun(ttClick, '[data-e2e="favorites-tab"]'), 15000);
  if (!clicked) {
    if (await ttRun(ttLoggedOut)) throw ttLoginError();
    throw fail('TikTok toont de tab Favorieten niet.', 'http');
  }
  await ttWait(async () => (await ttRun(ttReadTiles)).tiles.length > 0, 15000);
}

// Lees een lijst (favorieten: url eindigt op ?tab=favorites; anders een collectiepagina).
// known: video-id's die we al hebben; 12 bekende op rij = de rest is ook bekend (incrementeel).
async function ttCollect({ url, known = [], max = 0, wait = 20000 }) {
  const fav = /[?&]tab=favorites$/.test(url);
  if (fav) await ttOpenFavorites(url.replace(/[?&]tab=favorites$/, ''));
  else await ttGo(url);
  const first = await ttWait(async () => { const r = await ttRun(ttReadTiles); return r.tiles.length ? r : null; }, wait);
  if (!first && await ttRun(ttLoggedOut)) throw ttLoginError();
  const knownSet = new Set(known), map = new Map();
  // reason: 'end' (onderkant bereikt), 'known' (12 bekende op rij), 'max', 'cap' (vangnet: 15 minuten, het dashboard wacht er 20),
  // 'hidden' (venster bedekt) of 'stuck' (geen voortgang; why zegt wat er aan de hand is). Wat al gelezen is, gaat altijd mee.
  // Tot 1.6.0 bleef dit doorscrollen als de pagina niet meeschoof: 20 minuten wachten en dan alles kwijt (20 dec 2026).
  // Einde = 4 rondes op rij onderaan, zonder nieuwe tegels en zonder groei; zo krijgt een trage volgende pagina tijd.
  let run = 0, still = 0, lastH = -1, lastY = -1, fixed = 0, idle = 0;
  const until = Date.now() + 15 * 60e3;
  const stuck = async (why) => {
    const dialog = await ttRun(ttPageState).then((s) => s.dialog, () => false);
    return { tiles: [...map.values()], complete: false, reason: 'stuck', why: why + (dialog ? ' (er staat een melding of controle open in het venster)' : '') };
  };
  try {
  for (let round = 0; round < 2000 && Date.now() < until; round++) {
    const r = round === 0 && first ? first : await ttRun(ttReadTiles);
    const before = map.size;
    for (const t of r.tiles) {
      const old = map.get(t.vid);
      if (old) { if (!old.cover && t.cover) old.cover = t.cover; continue; }
      map.set(t.vid, t);
      run = knownSet.has(t.vid) ? run + 1 : 0;
    }
    const tiles = [...map.values()];
    idle = map.size > before ? 0 : idle + 1;
    if (map.size > before) still = 0;
    // Bedekt geweest: onderaan zonder nieuwe tegels bewijst dan niets, dus opnieuw tellen.
    const visible = await ttVisible();
    if (!visible) return { tiles, complete: false, reason: 'hidden', why: HIDDEN_MSG };
    if (visible === 'weer') { still = fixed = idle = 0; }
    if (still >= 4) return { tiles, complete: true, reason: 'end' };
    if (max && tiles.length >= max) return { tiles, complete: false, reason: 'max' };
    if (knownSet.size && run >= 12) return { tiles, complete: false, reason: 'known' };
    const s = await ttRun(ttScrollStep);
    still = s.atEnd && s.height === lastH ? still + 1 : 0;
    fixed = !s.atEnd && s.y === lastY ? fixed + 1 : 0;
    lastH = s.height; lastY = s.y;
    if (fixed >= 5) return stuck('de pagina schuift niet mee');
    if (idle >= 20) return stuck('TikTok laadt geen nieuwe video\'s meer');
    await ttPause();
  }
  return { tiles: [...map.values()], complete: false, reason: 'cap', why: 'het lezen duurde te lang' };
  } catch (e) {
    if (e.code !== 'stuck') throw e;   // gesloten of uitgelogd: gewoon melden
    return { tiles: [...map.values()], complete: false, reason: 'stuck', why: e.message.replace(/\.$/, '') };
  }
}

// Je collecties van je eigen "Opgeslagen"-pagina, in een eigen klein, niet-gefocust venster: de lijst is
// gevirtualiseerd en rendert alleen in een zichtbaar tabblad (net als bij TikTok). Het venster gaat daarna weer dicht.
async function igCollectionsFromPage() {
  const w = await chrome.windows.create({ url: IG + '/', focused: false, type: 'normal', width: 760, height: 900 });
  const tabId = w.tabs[0].id;
  const run = async (func, ...args) => (await inTime(chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', func, args })))[0].result;
  fronts = 0;   // hooguit twee keer naar voren per venster
  try {
    await waitLoaded(tabId);
    const user = await ttWait(() => run(igUsername), 15000);
    if (!user) {
      if (await run(igLoggedOut)) throw fail('Log in op instagram.com in deze browser en probeer het opnieuw.', 'login');
      throw fail('Je Instagram-profiel is niet te vinden op instagram.com.', 'http');
    }
    await chrome.tabs.update(tabId, { url: `${IG}/${user}/saved/` });
    await waitLoaded(tabId);
    const visible = await ensureVisible(w.id, () => run(ttPageState));
    if (!visible) return { collections: [], why: HIDDEN_MSG };
    await ttWait(async () => (await run(igReadCollections, user)).length > 0, 15000);
    const until = Date.now() + 45000;   // het dashboard wacht 120 s
    const map = new Map();
    let still = 0;
    for (let round = 0; round < 300 && still < 4 && Date.now() < until; round++) {
      const before = map.size;
      for (const c of await run(igReadCollections, user)) if (!map.has(c.id)) map.set(c.id, c);
      const s = await run(ttScrollStep);
      still = s.atEnd && map.size === before ? still + 1 : 0;
      await sleep(900);
    }
    const collections = [...map.values()];
    // Tijd op of tussendoor bedekt: misschien niet alles. Het dashboard haalt dan niets weg.
    const open = (await ensureVisible(w.id, () => run(ttPageState))) === true;
    if (collections.length && (still < 4 || !open)) return { collections, partial: true, why: open ? 'de lijst was niet op tijd helemaal gelezen' : HIDDEN_MSG };
    const why = collections.length ? '' : 'er staan geen collecties op je Opgeslagen-pagina, of Instagram heeft die pagina veranderd';
    return { collections, why };
  } finally {
    chrome.windows.remove(w.id).catch(() => {});
  }
}
const collectionsApi = () => handlers.collectionsApiOnly();

/* ---------- Welk Instagram-account ----------
 * Alleen het nummer van het ingelogde account (cookie ds_user_id); de sessiecookie wordt niet gelezen. Elke lijst meldt
 * zijn account mee, zodat het dashboard nooit de lijst van een ander account verwerkt (20 dec 2026). */
async function igUserId() {
  const c = await chrome.cookies.get({ url: IG + '/', name: 'ds_user_id' });
  return (c && c.value) || '';
}
async function withAcct(get) {
  const before = await igUserId(), r = await get(), after = await igUserId();
  return { ...r, acct: before === after ? after : 'gewisseld' };
}

/* ---------- Commando's ---------- */
const handlers = {
  async ping() { return { version: VERSION }; },

  // known = het gekoppelde account: dan is de naam al bekend en is er geen extra verzoek nodig.
  async account({ known } = {}) {
    const id = await igUserId();
    if (!id) throw fail('Log in op instagram.com in deze browser en probeer het opnieuw.', 'login');
    let name = '';
    if (id === known) return { user: id, name };
    try { const j = await api(`/api/v1/users/${encodeURIComponent(id)}/info/`); name = (j.user && j.user.username) || ''; }
    catch {}   // de naam is alleen voor de melding: ook een weigering (429) houdt de sync niet tegen
    return { user: id, name };   // niet 'id': dat is het berichtnummer in bridge.js
  },

  async media({ code }) {
    const j = await api(`/api/v1/media/${codeToId(code)}/info/`);
    const m = j.items && j.items[0];
    if (!m) throw fail('Post niet gevonden', 'gone');
    return { media: media(m) };
  },

  savedPage: ({ maxId }) => withAcct(async () => {
    const j = await api('/api/v1/feed/saved/posts/' + (maxId ? `?max_id=${encodeURIComponent(maxId)}` : ''));
    return { items: feedItems(j), next: j.more_available ? (j.next_max_id || null) : null };
  }),

  collections: () => withAcct(async () => {
    // Het oude lijst-adres gaf op 2 dec 2026 een 404, ook ingelogd. Dan lezen we je "Opgeslagen"-pagina.
    try { return await collectionsApi(); }
    catch (e) { if (e.code !== 'gone' && e.code !== 'http') throw e; }
    return { ...(await igCollectionsFromPage()), fromPage: true };
  }),

  async collectionsApiOnly() {
    const out = [];
    let maxId = '';
    for (let guard = 0; guard < 20; guard++) {
      const q = `?collection_types=${encodeURIComponent('["MEDIA"]')}&include_public_only=0&get_cover_media_lists=false` +
        (maxId ? `&max_id=${encodeURIComponent(maxId)}` : '');
      const j = await api('/api/v1/collections/list/' + q);
      for (const c of j.items || []) {
        if (c.collection_type && c.collection_type !== 'MEDIA') continue;
        out.push({ id: String(c.collection_id), name: c.collection_name, count: c.collection_media_count || 0 });
      }
      if (!j.more_available || !j.next_max_id) break;
      maxId = j.next_max_id;
    }
    return { collections: out };
  },

  collectionPage: ({ id, maxId }) => withAcct(async () => {
    const j = await api(`/api/v1/feed/collection/${encodeURIComponent(id)}/posts/` + (maxId ? `?max_id=${encodeURIComponent(maxId)}` : ''));
    return { items: feedItems(j), next: j.more_available ? (j.next_max_id || null) : null };
  }),

  async ttCollections() {
    ttClosed = false; fronts = 0;   // begin van een nieuwe sync
    await ttTab(true);
    const profile = await ttWait(() => ttRun(ttProfile), 15000);
    if (!profile) throw ttLoginError();
    await ttOpenFavorites(profile);
    // De subtab Collecties reageert pas als Favorieten geladen is; daarom tot drie keer proberen.
    let n = 0;
    for (let i = 0; i < 3 && !n; i++) {
      await ttRun(ttClick, '[data-e2e="sub-tab-collections"]');
      n = await ttWait(async () => (await ttRun(ttReadCollections)).length, 8000);
    }
    // Geen collecties te zien: toch de favorieten laten syncen (het dashboard meldt het).
    if (!n) return { profile, collections: [], collectionsError: 'TikTok toont je collecties niet.' };
    let last = -1, same = 0, atEnd = false, covered = false, y = -1, fixed = 0;
    for (let i = 0; i < 60 && same < 3 && fixed < 5; i++) {
      if ((await ttVisible()) !== true) { covered = true; same = 0; }
      const s = await ttRun(ttScrollStep);
      atEnd = s.atEnd; fixed = !atEnd && s.y === y ? fixed + 1 : 0; y = s.y;
      await ttPause();
      const c = (await ttRun(ttReadCollections)).length;
      same = atEnd && c === last ? same + 1 : 0;   // pas onderaan is 'niets nieuws' ook echt het einde
      last = c;
    }
    const open = (await ttVisible()) === true;
    return { profile, collections: await ttRun(ttReadCollections), partial: same < 3 || !atEnd || !open || (covered && fronts >= 2) };
  },

  async ttList(args) { return ttCollect(args || {}); },

  // Afbeeldingen van één fotopost (carousel): de pagina openen in het TikTok-venster en lezen wat er staat.
  async ttPhotos({ url }) {
    if (!/^https:\/\/www\.tiktok\.com\/@[^/]+\/photo\/\d+/.test(url || '')) throw fail('Geen TikTok-fotopost', 'http');
    await ttGo(url);
    const r = await ttWait(async () => { const x = await ttRun(ttReadPhoto); return x.images.length ? x : null; }, 15000);
    if (!r && await ttRun(ttLoggedOut)) throw ttLoginError();
    return r || { images: [], from: 'none' };
  },

  async ttClose() {
    ttClosed = false; fronts = 0;
    if (ttWin) { const w = ttWin; ttWin = null; try { await chrome.windows.remove(w.windowId); } catch {} }
    return {};
  },

  async bytes({ url }) {
    const host = new URL(url).hostname;
    const isTt = /(^|\.)tiktokcdn(-eu|-us)?\.com$/.test(host);
    if (!isTt && !/(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(host)) throw fail('Host niet toegestaan', 'host');
    // Eerst direct; lukt dat niet, dan vanuit een instagram.com-tab (zelfde context als Instagram zelf).
    let res = null, status = 0;
    try {
      const r = await fetch(url, { credentials: 'omit' });
      status = r.status;
      if (r.ok) res = { buf: new Uint8Array(await r.arrayBuffer()), mime: r.headers.get('content-type') || 'image/jpeg' };
    } catch (e) { status = e.message; }
    if (!res) {
      const tabId = isTt ? await ttTab().catch(() => null) : await igTabId();
      if (!tabId) throw fail(`Download mislukt (${status})`, 'http');
      const [{ result }] = await inTime(chrome.scripting.executeScript({
        target: { tabId }, world: isTt ? 'ISOLATED' : 'MAIN', args: [url],
        func: async (u) => {
          try {
            const r = await fetch(u, { credentials: 'omit' });
            if (!r.ok) return { status: r.status };
            const b = new Uint8Array(await r.arrayBuffer());
            let s = '';
            for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
            return { b64: btoa(s), mime: r.headers.get('content-type') || 'image/jpeg' };
          } catch (e) { return { status: String(e.message || e) }; }
        },
      }));
      if (result && result.b64) return { b64: result.b64, mime: result.mime };
      throw fail(`Download mislukt (${status}${result && result.status ? ', via tab: ' + result.status : ''})`, 'http');
    }
    let s = '';
    for (let i = 0; i < res.buf.length; i += 0x8000) s += String.fromCharCode.apply(null, res.buf.subarray(i, i + 0x8000));
    return { b64: btoa(s), mime: res.mime };
  },
};

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  const handler = handlers[msg && msg.cmd];
  let origin = '';
  try { origin = new URL(sender.url || '').origin; } catch {}
  if (!handler || !ALLOWED_ORIGINS.includes(origin)) { send({ ok: false, error: 'Niet toegestaan', code: 'denied' }); return false; }
  handler(msg.args || {}).then(
    (r) => send({ ok: true, ...r }),
    (e) => send({ ok: false, error: e.message, code: e.code || 'error' }),
  );
  return true;
});
