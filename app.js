/* inspo — dashboard voor opgeslagen Instagram-posts.
 * Data staat versleuteld (AES-256-GCM, sleutel via PBKDF2 uit je wachtwoord) in data.enc.
 * Opslaan gaat via de GitHub Contents API met een fine-grained token dat alleen in deze browser staat.
 */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const DATA_FILE = 'data.enc';
const DEFAULT_GH = { owner: 'michielmeilink', repo: 'inspo', branch: 'main', token: '' };

// Lokale preview via dubbelklik of de aparte testpoort. Geen koppeling of gedeelde voorkeuren.
const preview = location.protocol === 'file:' || (['localhost', '127.0.0.1'].includes(location.hostname) && location.port === '8766');
const prefix = preview ? 'insp.preview.' : 'insp.';
const store = {
  get(k, d) { try { const v = localStorage.getItem(prefix + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(prefix + k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(prefix + k); } catch {} },
};

const state = {
  db: null, password: null, blob: null, sha: null,
  view: store.get('view', 'all'), q: '', tag: null, sort: store.get('sort', 'new'), mode: store.get('mode', 'wall'), cf: [], lf: [], like: null, vq: null,
  list: [], openIdx: -1, saving: false, again: false,
};

/* ---------- Crypto ---------- */
const te = new TextEncoder(), td = new TextDecoder();
function b64(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s) {
  const bin = atob(s.replace(/\s/g, ''));
  const b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  return b;
}
async function deriveKey(pw, salt, iter) {
  const base = await crypto.subtle.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
// Versleutelde data comprimeert niet meer, ook niet in git, en elke opslag is een volledige nieuwe versie in de repo.
// Daarom eerst gzip, dan pas versleutelen: v 2 met z 'gzip' (19 dec 2026). v 1 = zonder compressie, blijft leesbaar.
const pipeBytes = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
async function encryptDb(obj, pw) {
  const json = JSON.stringify(obj);   // meteen: tijdens het wachten hieronder kan een sync de database al wijzigen
  const iter = 310000;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pw, salt, iter);
  const zip = typeof CompressionStream !== 'undefined';
  let pt = te.encode(json);
  if (zip) pt = await pipeBytes(pt, new CompressionStream('gzip'));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, pt);
  return JSON.stringify({ ...(zip ? { v: 2, z: 'gzip' } : { v: 1 }), kdf: 'PBKDF2-SHA256', iter, salt: b64(salt), iv: b64(iv), ct: b64(ct) });
}
async function decryptDb(text, pw) {
  const o = JSON.parse(text);
  if (o.v > 2 || (o.z && o.z !== 'gzip')) throw Object.assign(new Error('De bibliotheek heeft een nieuwer formaat. Herlaad inspo.'), { code: 'format' });
  if (o.z && typeof DecompressionStream === 'undefined') throw Object.assign(new Error('Deze browser is te oud voor de bibliotheek. Werk hem bij en herlaad inspo.'), { code: 'format' });
  const key = await deriveKey(pw, unb64(o.salt), o.iter || 310000);
  let pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(o.iv) }, key, unb64(o.ct));
  if (o.z) pt = await pipeBytes(pt, new DecompressionStream('gzip'));
  return JSON.parse(td.decode(pt));
}

/* ---------- GitHub ---------- */
const gh = () => preview ? DEFAULT_GH : store.get('gh', null);
const ghOk = () => { const c = gh(); return !!(c && c.owner && c.repo && c.token); };
function ghUrl(c, path = DATA_FILE) { return `https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/contents/${path}`; }
function ghHeaders(c, accept = 'application/vnd.github+json') {
  return { Authorization: `Bearer ${c.token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' };
}
// Geeft { text, sha } of null. Zet state.sha bewust niet: dat mag pas als de inhoud echt gelezen en samengevoegd is (pullRemote).
async function ghGet(ref) {   // ref = een vaste commit; anders de branch
  const c = gh(), vast = !!ref;
  ref = encodeURIComponent(ref || c.branch || 'main');
  const r = await fetch(`${ghUrl(c)}?ref=${ref}&t=${Date.now()}`, { headers: ghHeaders(c), cache: 'no-store' });
  if (r.status === 404) {
    // Bij een vaste versie navragen of het bestand er echt niet in zit; anders zouden we het straks overschrijven.
    if (vast) {
      const t = await ghJson(`https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/git/trees/${ref}`);
      if (t.truncated || (t.tree || []).some(f => f.path === DATA_FILE)) throw new Error('GitHub kon de database nu niet teruggeven');
    }
    return null;
  }
  if (!r.ok) throw await ghError(r);
  const j = await r.json();
  if (j.content) return { text: td.decode(unb64(j.content)), sha: j.sha };
  // Ongewijzigd sinds de vorige keer? Dan de lokale kopie, zonder de hele database opnieuw te downloaden. Wel narekenen:
  // een ander tabblad kan die kopie intussen vervangen hebben.
  const cached = store.get('cacheSha', null) === j.sha ? store.get('cache', null) : null;
  if (cached && await gitSha(te.encode(cached)) === j.sha) return { text: cached, sha: j.sha };
  // Bestanden > 1 MB: inhoud apart ophalen
  const raw = await fetch(`${ghUrl(c)}?ref=${ref}`, { headers: ghHeaders(c, 'application/vnd.github.raw+json'), cache: 'no-store' });
  if (!raw.ok) throw await ghError(raw);
  const bytes = new Uint8Array(await raw.arrayBuffer()), text = td.decode(bytes), sha = await gitSha(bytes);
  if (vast && sha !== j.sha) throw new Error('GitHub gaf een andere versie van de database terug');
  setCache(text, sha);
  return { text, sha };
}
const LIMIT_MSG = 'limiet van GitHub bereikt, probeer het over een uur opnieuw', isLimit = (s) => /rate.?limit|abuse/i.test(s);
async function ghError(r) {
  const msg = await r.json().then(j => [j.message, ...(j.errors || []).map(e => `${e.type || ''} ${e.message || ''}`)].join(' '), () => '');
  const limit = r.status === 429 || (r.status === 403 && (isLimit(msg) || r.headers.get('x-ratelimit-remaining') === '0' || r.headers.has('retry-after')));
  return Object.assign(new Error(limit ? LIMIT_MSG : `GitHub ${r.status}`), { status: r.status, limit });
}
// Lokale kopie van data.enc, met de blob-sha waar hij bij hoort (null = onbekend, dus niet hergebruiken).
// localStorage zit bij ruim 2 MB tekst tegen zijn grens; mislukt het bewaren stil, dan mag de sha niet blijven staan.
function setCache(blob, sha) {
  store.del('cacheSha');
  store.set('cache', blob);
  const cached = store.get('cache', null) === blob;
  if (sha && cached) store.set('cacheSha', sha);
  return cached;
}
async function ghPut(text) {
  if (preview) throw new Error('Lokale preview, upload uitgeschakeld.');
  const c = gh();
  const body = { message: `Update inspiratie (${new Date().toISOString().slice(0, 16)})`, content: b64(te.encode(text)), branch: c.branch || 'main' };
  if (state.sha) body.sha = state.sha;
  const r = await fetch(ghUrl(c), { method: 'PUT', headers: { ...ghHeaders(c), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (r.status === 409 || r.status === 422) { const e = new Error('conflict'); e.conflict = true; throw e; }
  if (!r.ok) throw new Error(`GitHub ${r.status}`);
  const j = await r.json();
  state.sha = j.content.sha;
}
async function ghTest(c) {
  const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`, { headers: ghHeaders(c), cache: 'no-store' });
  if (r.status === 404) return { ok: false, msg: 'Repo niet gevonden, of het token heeft geen toegang tot deze repo.' };
  if (r.status === 401) return { ok: false, msg: 'Token ongeldig of verlopen.' };
  if (!r.ok) return { ok: false, msg: `GitHub gaf status ${r.status}.` };
  const j = await r.json();
  if (j.permissions && !j.permissions.push) return { ok: false, msg: 'Token mag lezen maar niet schrijven. Zet Contents op "Read and write".' };
  return { ok: true, msg: `Gekoppeld aan ${j.full_name}${j.private ? ' (privé)' : ''}.` };
}

/* ---------- Data ---------- */
const emptyDb = () => ({ v: 1, posts: {}, collections: [], updatedAt: Date.now() });

function fixText(s) {
  // Instagram-exports bevatten UTF-8 als latin-1 (Ã©). Herstel waar mogelijk.
  if (typeof s !== 'string') return s;
  try { return decodeURIComponent(escape(s)); } catch { return s; }
}
function normType(t) { return t === 'reels' ? 'reel' : t; }

function addPost(db, it) {
  if (!it.code) return false;
  let p = db.posts[it.code];
  const isNew = !p;
  if (!p) {
    p = db.posts[it.code] = { code: it.code, type: it.type || 'p', owner: '', savedAt: 0, collections: [], tags: [], note: '', caption: '', thumb: '', hidden: false, addedAt: Date.now(), editedAt: 0 };
  }
  if (it.type && (p.type === 'p' || !p.type) && it.type !== 'p') p.type = it.type;
  if (it.owner && !p.owner) p.owner = it.owner;
  if (it.savedAt && (!p.savedAt || it.savedAt > p.savedAt)) p.savedAt = it.savedAt;
  if (it.sr && it.sr > (p.sr || 0)) p.sr = it.sr;
  if (it.caption && it.caption !== p.caption) p.caption = it.caption;
  if (it.thumb) p.thumb = it.thumb;
  if (it.collection) {
    if (!p.collections.includes(it.collection)) p.collections.push(it.collection);
    if (!db.collections.includes(it.collection)) db.collections.push(it.collection);
  }
  return isNew;
}

/* ---------- Opslagdatum en volgorde ----------
 * Instagram geeft geen opslagdatum mee, wel de volgorde van je opgeslagen posts. savedAt is daarom bij een sync alleen
 * het moment van ontdekken: een oude post die later gevonden werd, leek van vandaag (19 dec 2026).
 * db.igSeq = { t, full, n, tried, codes } bewaart die volgorde, nieuwste eerst, als één geheel. full = de hele feed is gelezen,
 * n = hoeveel posts dat de laatste keer waren, top = de eerste drie die Instagram de laatste keer gaf,
 * up = posts die bovenaan stonden maar die Instagram niet meer teruggaf.
 * p.sr = echte opslagdatum uit een export. Geschatte datums worden nooit opgeslagen, alleen hier berekend. */
let feedPos = new Map();   // code -> { date, rank }, ververst bij elke computeList
function feedDates(db) {
  const out = new Map(), seq = db.igSeq;
  if (!seq || !seq.codes.length) return out;
  const up = new Set(Array.isArray(seq.up) ? seq.up : []);   // gelden hieronder als los
  const posts = [...new Set(seq.codes)].filter(c => !up.has(c)).map(c => db.posts[c]).filter(Boolean), n = posts.length;
  const v = posts.map(p => p.sr || p.savedAt || 0);
  // Ankers: de reeks aflopende datums die de rest het goedkoopst verklaart. Een te late datum laag in de feed is gewoon
  // een late vondst; alles wat op één dag gevonden is, kost samen weinig. Een te vroege datum (opnieuw bewaard) is zeldzaam: 1.
  const sure = posts.map(p => !!p.sr || (p.addedAt && p.savedAt < p.addedAt - 12 * 3600e3));
  const day = v.map(x => new Date(x).toDateString()), perDay = {};
  day.forEach((d, i) => { if (!sure[i]) perDay[d] = (perDay[d] || 0) + 1; });
  const late = v.map((x, i) => !x ? 0 : sure[i] ? 1 : 0.6 / perDay[day[i]] + 0.001);
  const cost = [], prev = [];
  for (let j = 0; j <= n; j++) {            // j = n is het einde van de lijst
    const vj = j < n ? v[j] : -1;
    if (!vj) { cost[j] = Infinity; continue; }
    let skip = 0; cost[j] = Infinity; prev[j] = -1;
    for (let i = j - 1; i >= 0 && skip < cost[j]; i--) {
      if (v[i] >= vj && v[i] && cost[i] + skip < cost[j]) { cost[j] = cost[i] + skip; prev[j] = i; }
      skip += v[i] && v[i] < vj ? 1 : late[i];
    }
    if (skip < cost[j]) { cost[j] = skip; prev[j] = -1; }
  }
  const anchor = new Set();
  for (let i = prev[n]; i >= 0; i = prev[i]) anchor.add(i);
  // De rest komt gelijk verdeeld tussen de ankers eromheen.
  let hi = null;
  for (let i = 0; i < n;) {
    if (anchor.has(i)) { hi = v[i]; out.set(posts[i].code, { date: hi, rank: i }); i++; continue; }
    let e = i; while (e < n && !anchor.has(e)) e++;
    const lo = e < n ? v[e] : null;
    const top = hi ?? Math.max(seq.t || 0, lo || 0);
    const step = lo == null ? 1000 : (top - lo) / (e - i + 1);
    for (let k = i; k < e; k++) out.set(posts[k].code, { date: hi = top - step * (k - i + 1), rank: k });
    i = e;
  }
  // Een losse post (geen plek in de feed) staat nooit boven de nieuwste uit de feed: zijn datum is dan die van de sync.
  // Beste schatting: de publicatiedatum, anders net onder de nieuwste.
  if (n) {
    const newest = out.get(posts[0].code).date;
    for (const p of Object.values(db.posts)) {
      if (p.src || out.has(p.code)) continue;
      if (!up.has(p.code) && (p.sr || p.savedAt || 0) < newest) continue;
      const d = [p.sr, p.takenAt].find(x => x && x < newest);
      out.set(p.code, { date: d || newest - 1, rank: 1e9 });
    }
  }
  return out;
}
const sortDate = (p) => { const f = feedPos.get(p.code); return f ? f.date : p.sr || p.savedAt || 0; };
const savedOf = (p) => p.sr || sortDate(p);   // om te tonen: een echte exportdatum gaat voor
const byNew = (a, b) => {
  const d = sortDate(b) - sortDate(a);
  if (d) return d;
  // Gelijke datum: feedplek, en posts zonder plek daarna (altijd, anders klopt de sortering niet met drie posts).
  const rank = (p) => { const f = feedPos.get(p.code); return f ? f.rank : 1e9; };
  return rank(a) - rank(b);
};

/* Lidmaatschap van een collectie wijzigen vanuit een sync. p.cm[naam] = tijdstip van de laatste wijziging,
 * zodat mergeInto weet welke kant nieuwer is; zonder tijdstip (oude data, import) worden collecties samengevoegd. */
function setColl(p, name, on) {
  if (p.collections.includes(name) === on) return false;
  p.collections = on ? [...p.collections, name] : p.collections.filter(c => c !== name);
  (p.cm || (p.cm = {}))[name] = Date.now();
  return true;
}
function mergeColls(lp, rp) {
  const lc = lp.collections || [], rc = rp.collections || [], lcm = lp.cm || {}, rcm = rp.cm || {};
  lp.collections = [...new Set([...lc, ...rc])].filter((c) => {
    const lt = lcm[c] || 0, rt = rcm[c] || 0;
    if (!lt && !rt) return true;                // geen van beide weet wanneer: samenvoegen
    return (rt > lt ? rc : lc).includes(c);     // anders wint de nieuwste wijziging (ook een verwijdering)
  });
  const cm = { ...lcm };
  for (const [c, t] of Object.entries(rcm)) if (t > (cm[c] || 0)) cm[c] = t;
  if (Object.keys(cm).length) lp.cm = cm;
}
const seqOk = (s) => !!s && Number.isFinite(s.t) && Array.isArray(s.codes) && s.codes.every(c => typeof c === 'string');
// Er kwam een post bij zonder plek in de volgorde: de volgende sync leest de hele feed opnieuw. Altijd een nieuw object (zie runSync).
function seqStale(db) { if (db.igSeq) db.igSeq = { ...db.igSeq, full: false }; }
// Een volledig gelezen feed (seen) met de oude volgorde: wat ontbreekt blijft bij zijn oude buur. Zo raakt niets zijn plek kwijt
// als Instagram de lijst stilletjes afkapt, en zakt een niet meer bewaarde post niet naar onderen.
function placeMissing(seen, old) {
  const rank = new Map([...seen].map((c, i) => [c, i])), after = new Map();
  const first = old.find(c => rank.has(c)), lead = [];   // lead = wat boven de eerste overgebleven buur stond
  let at = -1;   // verste plek tot nu toe; een opnieuw bewaarde post die naar boven ging, trekt zijn oude buren zo niet mee
  for (const c of old) {
    if (rank.has(c)) at = Math.max(at, rank.get(c));
    else if (at < 0) lead.push(c);
    else if (after.has(at)) after.get(at).push(c);
    else after.set(at, [c]);
  }
  const out = [...seen].flatMap((c, i) => [...(c === first ? lead : []), c, ...(after.get(i) || [])]);
  return first ? out : [...out, ...lead];
}
function mergeDb(local, remote) { return mergeInto(JSON.parse(JSON.stringify(local)), remote); }
function mergeInto(out, remote) {
  if (!out.tk && remote.tk) out.tk = remote.tk;
  if ((remote.syncedAt || 0) > (out.syncedAt || 0)) out.syncedAt = remote.syncedAt;
  if (remote.igAcct && (!out.igAcct || (remote.igAcct.at || 0) > (out.igAcct.at || 0))) out.igAcct = remote.igAcct;
  if (!out.ytClient && remote.ytClient) out.ytClient = remote.ytClient;
  if ((remote.ytSyncedAt || 0) > (out.ytSyncedAt || 0)) out.ytSyncedAt = remote.ytSyncedAt;
  if ((remote.ttSyncedAt || 0) > (out.ttSyncedAt || 0)) out.ttSyncedAt = remote.ttSyncedAt;
  if (remote.emb) {
    // Vingerafdrukken: pakketten samenvoegen; wat ouder is dan het laatste samengevoegde pakket valt weg.
    if (!out.emb || out.emb.m !== remote.emb.m) { if (!out.emb || remote.emb.m === CLIP_M) out.emb = JSON.parse(JSON.stringify(remote.emb)); }
    else {
      out.emb.base = Math.max(out.emb.base || 0, remote.emb.base || 0);
      for (const pk of remote.emb.packs) if (!out.emb.packs.some(x => x.n === pk.n)) out.emb.packs.push(pk);
      out.emb.packs = out.emb.packs.filter(pk => pk.t >= out.emb.base);
    }
  }
  if (remote.collCheck && (!out.collCheck || remote.collCheck.at > out.collCheck.at)) out.collCheck = remote.collCheck;
  for (const c of remote.collections || []) if (!out.collections.includes(c)) out.collections.push(c);
  const theirs = seqOk(remote.igSeq) && (!out.igSeq || remote.igSeq.t > out.igSeq.t);
  if (theirs) out.igSeq = remote.igSeq;   // als geheel, nooit per post
  const inSeq = new Set(out.igSeq && out.igSeq.codes);
  // Ook een post die alleen wij al hadden, kan in de winnende volgorde ontbreken (bijv. een import).
  let unplaced = theirs && Object.values(out.posts).some(p => !p.src && !inSeq.has(p.code) && !(remote.posts || {})[p.code]);
  for (const [code, rp] of Object.entries(remote.posts || {})) {
    const lp = out.posts[code];
    if (!lp) { out.posts[code] = rp; if (!rp.src && !inSeq.has(code)) unplaced = true; continue; }
    mergeColls(lp, rp);
    for (const k of ['owner', 'caption', 'thumb', 'w', 'h', 'dur', 'mt', 'n', 'takenAt', 'audio', 'cl', 'pal', 'cv', 'ai', 'aiv', 'src', 'vid', 'ch', 'url', 'ttSeen', 'slides', 'photo', 'ttk']) if (!lp[k] && rp[k]) lp[k] = rp[k];
    if ((rp.savedAt || 0) > (lp.savedAt || 0)) lp.savedAt = rp.savedAt;
    if ((rp.sr || 0) > (lp.sr || 0)) lp.sr = rp.sr;
    if ((rp.editedAt || 0) > (lp.editedAt || 0)) {
      lp.tags = rp.tags || []; lp.note = rp.note || ''; lp.hidden = !!rp.hidden; lp.acNo = rp.acNo || []; lp.editedAt = rp.editedAt;
    }
  }
  if (unplaced) seqStale(out);
  return out;
}

/* ---------- Instagram-export parser ---------- */
const POST_RE = /instagram\.com\/(?:[A-Za-z0-9._]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/;
const COLL_TITLE = /^(collection|collectie|verzameling)$/i;
const NAME_KEY = /^(name|naam)$/i;
const OWNER_LABEL = /(user|gebruiker|owner|account|author|auteur)/i;

function walk(o, fn, path = []) {
  if (o && typeof o === 'object') {
    fn(o, path);
    for (const k of Object.keys(o)) walk(o[k], fn, [...path, k]);
  }
}
function strings(o) {
  const out = [];
  (function rec(x, path) {
    if (typeof x === 'string') out.push({ path, v: x });
    else if (x && typeof x === 'object') for (const k of Object.keys(x)) rec(x[k], [...path, k]);
  })(o, []);
  return out;
}
function postMatches(entry) {
  const seen = new Map();
  for (const s of strings(entry)) {
    const m = s.v.match(POST_RE);
    if (m && !seen.has(m[2])) seen.set(m[2], { code: m[2], type: normType(m[1]) });
  }
  return [...seen.values()];
}
function maxTimestamp(entry) {
  let t = 0;
  walk(entry, (o) => {
    for (const [k, v] of Object.entries(o)) if (/timestamp|time/i.test(k) && typeof v === 'number' && v > t) t = v;
  });
  if (!t && typeof entry.timestamp === 'number') t = entry.timestamp;
  return t ? (t < 1e12 ? t * 1000 : t) : 0;
}
// Echte opslagdatum, alleen uit velden die dat zeker zijn: 'Saved on'/'Opgeslagen op', of de tijd van een regel in saved_posts.
function realSaved(entry, file) {
  const ms = (t) => typeof t === 'number' && t > 0 ? (t < 1e12 ? t * 1000 : t) : 0;
  for (const [k, o] of Object.entries(entry.string_map_data || {})) if (/^(saved (on|at)|opgeslagen op|bewaard op)$/i.test(k.trim()) && o && ms(o.timestamp)) return ms(o.timestamp);
  return /(^|\/)saved_posts[ _()\d]*\.json$/i.test(file.name) ? ms(entry.timestamp) : 0;
}
function ownerOf(entry) {
  if (typeof entry.title === 'string' && entry.title && !COLL_TITLE.test(entry.title) && !POST_RE.test(entry.title)) return fixText(entry.title);
  let found = '';
  walk(entry, (o) => {
    if (found) return;
    if (typeof o.label === 'string' && OWNER_LABEL.test(o.label) && typeof o.value === 'string' && !/^https?:/.test(o.value)) found = o.value;
  });
  if (found) return fixText(found);
  for (const s of strings(entry)) {
    const keyPath = s.path.join('.');
    if (/name|naam/i.test(keyPath) && !/^https?:/.test(s.v) && s.v.length < 40) return fixText(s.v);
  }
  return '';
}
function captionOf(entry) {
  let found = '';
  walk(entry, (o) => {
    if (found) return;
    if (typeof o.label === 'string' && /^(caption|onderschrift|bijschrift)$/i.test(o.label) && typeof o.value === 'string') found = o.value;
  });
  return fixText(found).trim();
}
function collectionName(entry) {
  let found = '';
  walk(entry, (o, path) => {
    if (found) return;
    const last = path[path.length - 1];
    if (typeof last === 'string' && NAME_KEY.test(last) && typeof o.value === 'string') found = o.value;
    else if (typeof o.label === 'string' && NAME_KEY.test(o.label) && typeof o.value === 'string') found = o.value;
  });
  if (!found) {
    const s = strings(entry).find(x => !/^https?:/.test(x.v) && !COLL_TITLE.test(x.v) && x.v.length < 80);
    found = s ? s.v : '';
  }
  return fixText(found).trim();
}
function isCollectionHeader(entry) {
  return (typeof entry.title === 'string' && COLL_TITLE.test(entry.title)) ||
    strings(entry).some(s => s.path[s.path.length - 1] === 'label' && COLL_TITLE.test(s.v));
}
function topArrays(json) {
  if (Array.isArray(json)) return [json];
  return Object.values(json || {}).filter(Array.isArray);
}
function parseExport(files) {
  const items = [];
  for (const f of files) {
    const isColl = /collection/i.test(f.name) || Object.keys(f.json || {}).some(k => /collection/i.test(k));
    for (const arr of topArrays(f.json)) {
      let current = null;
      for (const entry of arr) {
        if (!entry || typeof entry !== 'object') continue;
        const posts = postMatches(entry);
        const header = isColl && (isCollectionHeader(entry) || posts.length === 0 || posts.length > 1);
        if (header) {
          const name = collectionName(entry);
          if (name) current = name;
          // Collectie met geneste posts (nieuwer exportformaat)
          for (const p of posts) items.push({ ...p, collection: current, savedAt: 0 });
          continue;
        }
        for (const p of posts) {
          items.push({ ...p, owner: ownerOf(entry), caption: captionOf(entry), savedAt: maxTimestamp(entry), sr: isColl || posts.length > 1 ? 0 : realSaved(entry, f), collection: isColl ? current : null });
        }
      }
    }
  }
  return items;
}

async function readFiles(fileList, onProgress = () => {}) {
  const jsons = [];
  for (const f of fileList) {
    if (/\.zip$/i.test(f.name)) {
      onProgress(-1, 'zip openen…');
      const zip = await JSZip.loadAsync(f);
      const entries = Object.entries(zip.files).filter(([path, entry]) => !entry.dir && /\.json$/i.test(path) && /saved|user_data|tiktok/i.test(path));
      let i = 0;
      for (const [path, entry] of entries) {
        const name = path.split('/').pop();
        try {
          const text = await entry.async('string', (meta) => onProgress((i + meta.percent / 100) / entries.length, `uitpakken: ${name}`));
          onProgress((i + 1) / entries.length, `lezen: ${name}`);
          await nextFrame();
          jsons.push({ name: path, json: JSON.parse(text) });
        } catch {}
        i++;
      }
    } else if (/\.json$/i.test(f.name)) {
      try {
        const json = JSON.parse(await f.text());
        // Eigen back-up terugzetten
        if (json && json.posts && json.collections && !Array.isArray(json.posts)) { jsons.push({ name: f.name, backup: json }); continue; }
        jsons.push({ name: f.name, json });
      } catch { toast(`${f.name} is geen geldige JSON.`); }
    }
  }
  return jsons;
}

async function importFiles(fileList) {
  if (!state.db) return;
  // Fasen: uitpakken 0-60%, verwerken 60-80%, opslaan 80-100%
  const files = await readFiles(fileList, (f, label) => progress(f < 0 ? -1 : f * 0.6, label));
  if (!files.length) { progress(null); toast('Geen bruikbare JSON gevonden. Kies bij de export van Instagram of TikTok het formaat JSON, niet HTML.'); return; }
  progress(0.62, 'posts verwerken…');
  await nextFrame();
  const before = Object.keys(state.db.posts).length;
  for (const f of files.filter(f => f.backup)) mergeInto(state.db, f.backup);
  const items = parseExport(files.filter(f => f.json));
  for (let i = 0; i < items.length; i++) {
    if (addPost(state.db, items[i])) seqStale(state.db);
    if (i % 300 === 299) { progress(0.62 + 0.18 * (i / items.length), `posts verwerken: ${i + 1} van ${items.length}`); await nextFrame(); }
  }
  const tts = files.filter(f => f.json).flatMap(f => parseTikTok(f.json));
  if (tts.length) addTikToks(state.db, tts);
  const added = Object.keys(state.db.posts).length - before;
  showSynced(true);   // met de speler open pas na sluiten, anders bewerk je een andere post dan je ziet
  progress(0.85, 'opslaan…');
  clearTimeout(saveTimer);
  await save();
  progress(1, `${added} nieuwe posts`);
  toast(`${added} nieuwe posts toegevoegd (${items.length + tts.length} verwerkt${tts.length ? `, waarvan ${tts.length} TikTok-favorieten` : ''}).`);
}

/* ---------- Voortgang ----------
 * Dunne balk bovenin. frac 0..1, of -1 voor 'bezig, duur onbekend'. null verbergt hem. */
let progressHide = 0;
function progress(frac, label) {
  const el = $('#progress');
  clearTimeout(progressHide);
  if (frac == null) { el.hidden = true; return; }
  el.hidden = false;
  el.classList.toggle('indet', frac < 0);
  if (frac >= 0) $('i', el).style.transform = `scaleX(${Math.max(0, Math.min(1, frac))})`;
  if (label) setStatus(label);
  if (frac >= 1) progressHide = setTimeout(() => { el.hidden = true; }, 700);
}
const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));

/* ---------- Opslaan ---------- */
let saveTimer = null;
function setStatus(text, cls = '') {
  const el = $('#status'), action = $('#statusAction');
  el.textContent = text;
  el.className = 'status ' + cls;
  const retry = text.startsWith('opslaan mislukt');
  const link = !preview && !ghOk() && cls === 'warn' && text.includes('lokaal');
  action.hidden = !retry && !link;
  action.textContent = retry ? 'opnieuw proberen' : 'koppel GitHub';
  action.onclick = retry ? () => { clearTimeout(saveTimer); save(); } : openSettings;
}
function markDirty() { invalidateHay(); setStatus('niet opgeslagen', 'warn'); clearTimeout(saveTimer); saveTimer = setTimeout(save, 1200); }
window.addEventListener('beforeunload', (e) => { if (saveTimer || state.saving || sync.running) { e.preventDefault(); e.returnValue = ''; } });

// Beelden die zijn opgehaald maar nog niet op GitHub staan. Een gewone opslag noemt ze nog niet, alleen de commit waar ze in zitten.
const pendingImgs = new Set();
function withoutPending(db) {
  if (!pendingImgs.size) return db;
  const posts = { ...db.posts };
  for (const [c, p] of Object.entries(posts)) {
    if (!pendingImgs.has(p.thumb) && !(p.slides && p.slides.some(s => pendingImgs.has(s.t)))) continue;
    const q = posts[c] = { ...p };
    if (pendingImgs.has(q.thumb)) q.thumb = '';
    if (q.slides && q.slides.some(s => pendingImgs.has(s.t))) delete q.slides;
  }
  return { ...db, posts };
}
// Database van GitHub erbij mengen. state.sha (wat we mogen vervangen) schuift pas op als lezen en mengen echt gelukt zijn.
async function pullRemote(ref) {
  const remote = await ghGet(ref);
  if (!remote) { state.sha = null; return; }
  const r = await decryptDb(remote.text, state.password);
  for (const p of Object.values(r.posts || {})) { pendingImgs.delete(p.thumb); for (const s of p.slides || []) pendingImgs.delete(s.t); }   // staat er al, via een ander apparaat
  mergeInto(state.db, r);
  state.sha = remote.sha;
}
async function save() {
  saveTimer = null;
  if (state.saving) { state.again = true; return; }
  state.saving = true;
  setStatus('opslaan…');
  try {
    state.db.updatedAt = Date.now();
    const sha = state.sha;
    let blob = await encryptDb(withoutPending(state.db), state.password);
    const cached = setCache(blob, null);
    if (ghOk()) {
      await ghLocked(async () => {
        // Heeft een sync intussen opgeslagen en samengevoegd? Dan is deze versie verouderd.
        if (state.sha !== sha) blob = await encryptDb(withoutPending(state.db), state.password);
        try { await ghPut(blob); setCache(blob, state.sha); }
        catch (e) {
          if (!e.conflict) throw e;
          // Remote is intussen gewijzigd (ander apparaat of sync): samenvoegen en opnieuw proberen
          await pullRemote();
          blob = await encryptDb(withoutPending(state.db), state.password);
          setCache(blob, null);
          await ghPut(blob);
          setCache(blob, state.sha);
        }
      });
      if (sync.lastError) setStatus('sync gestopt: ' + sync.lastError, 'err');
      else if (!sync.running) setStatus('opgeslagen', 'ok');
    } else {
      if (!cached) throw new Error('geen ruimte in deze browser');
      setStatus(preview ? 'preview · lokaal bewaard' : 'alleen lokaal bewaard', 'warn');
    }
  } catch (e) {
    setStatus('opslaan mislukt: ' + e.message, 'err');
  }
  state.saving = false;
  if (state.again) { state.again = false; save(); }
}

/* ---------- Laden + ontgrendelen ---------- */
async function loadBlob() {
  let blob = null, err = null;
  try {
    if (preview) blob = store.get('cache', null);
    if (blob) { state.blob = blob; return null; }
    if (ghOk()) { const r = await ghGet(); state.sha = r ? r.sha : null; blob = r && r.text; }
    else {
      const source = location.protocol === 'file:' ? 'https://raw.githubusercontent.com/michielmeilink/inspo/main/data.enc' : DATA_FILE;
      const r = await fetch(source, { cache: 'no-cache' });
      if (r.ok) blob = await r.text();
      else if (r.status !== 404) throw new Error('status ' + r.status);   // 404 = echt nog geen bibliotheek
    }
  } catch (e) { err = e; }
  if (!blob) blob = store.get('cache', null);
  state.blob = blob;
  return err;
}

function showLock(msg = '', failed = false) {
  document.body.classList.add('locked');
  $('#app').hidden = true;
  $('#lock').hidden = false;
  if (preview && !state.blob) {
    $('#lockIntro').textContent = 'Bibliotheek niet bereikbaar. Controleer je verbinding en herlaad de pagina.';
    $('#pw').hidden = $('#lockBtn').hidden = $('.check').hidden = true;
    return;
  }
  // Laden mislukt en ook geen lokale kopie: geen leeg nieuw dashboard aanbieden.
  const stuck = failed && !state.blob;
  $('#lockBtn').disabled = stuck;
  const isNew = !state.blob && !stuck;
  $('#lockIntro').textContent = stuck ? 'Bibliotheek niet bereikbaar. Controleer je verbinding en herlaad de pagina.' : isNew
    ? 'Nog geen data gevonden. Kies een wachtwoord om je dashboard te versleutelen.'
    : 'Voer je wachtwoord in.';
  $('#pw2').hidden = !isNew;
  $('#pw2').required = isNew;
  $('#pw').autocomplete = isNew ? 'new-password' : 'current-password';
  $('#lockBtn').textContent = isNew ? 'Maak dashboard' : 'Ontgrendel';
  lockMsg(msg, msg ? 'err' : '');
  setTimeout(() => $('#pw').focus(), 50);
}
function lockMsg(t, cls = '') { const el = $('#lockMsg'); el.textContent = t; el.className = 'msg ' + cls; }

async function unlock(pw, remember) {
  lockMsg('Bezig…');
  if (state.blob) {
    try { state.db = await decryptDb(state.blob, pw); }
    catch (e) {
      // Een formaat dat deze versie niet kent zegt niets over het wachtwoord: dat blijft dan onthouden.
      if (e.code === 'format') { lockMsg(e.message, 'err'); return false; }
      lockMsg('Verkeerd wachtwoord.', 'err'); store.del('pw'); return false;
    }
  } else {
    state.db = emptyDb();
  }
  state.password = pw;
  if (remember) store.set('pw', pw); else store.del('pw');
  document.body.classList.remove('locked');
  $('#lock').hidden = true;
  $('#app').hidden = false;
  render();
  if (!state.blob) save();
  else setStatus(ghOk() ? 'gesynchroniseerd' : (preview ? 'preview · alleen lokaal' : 'alleen lokale opslag'), ghOk() ? 'ok' : 'warn');
  if (!Object.keys(state.db.posts).length) showEmptyHint();
  initNav();
  render();
  updateSyncUi();
  maybeAutoSync();
  setTimeout(() => runColorAnalysis().then(runEmbedding), 2500);
  if (state.db.emb) clipLoad().then(() => { if (!$('#screen').hidden && state.list[state.openIdx]) renderScreenExtras(state.list[state.openIdx]); runAuto(); });
  preloadYt();
  return true;
}

/* ---------- Extensie-brug ----------
 * De inspo-extensie zet een content script op deze pagina. We praten ermee via window.postMessage. */
const ext = { ready: false, version: null, seq: 0, pending: new Map() };
function extCall(cmd, args = {}, timeout = 45000) {
  return new Promise((resolve, reject) => {
    if (!ext.ready) return reject(Object.assign(new Error('De inspo-extensie is niet gevonden.'), { code: 'noext' }));
    const id = ++ext.seq;
    const t = setTimeout(() => {
      ext.pending.delete(id);
      reject(Object.assign(new Error('De extensie reageert niet.'), { code: 'timeout' }));
    }, timeout);
    ext.pending.set(id, { resolve, reject, t });
    window.postMessage({ __inspo: 'req', id, cmd, args }, location.origin);
  });
}
window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin) return;
  const d = e.data;
  if (!d) return;
  if (d.__inspo === 'ready') {
    const first = !ext.ready;
    ext.ready = true; ext.version = d.version;
    if (first) { document.body.classList.add('has-ext'); updateSyncUi(); maybeAutoSync(); }
  } else if (d.__inspo === 'res') {
    const p = ext.pending.get(d.id);
    if (!p) return;
    ext.pending.delete(d.id); clearTimeout(p.t);
    if (d.ok) p.resolve(d);
    else {
      // Extensie herladen terwijl deze pagina openstond: de oude brug werkt niet meer tot je de pagina herlaadt.
      if (d.code === 'ext' && !ext.staleNoted) { ext.staleNoted = true; toast('De inspo-extensie is bijgewerkt. Herlaad deze pagina, dan spelen video\'s weer af.', 12000); setStatus('herlaad de pagina (extensie bijgewerkt)', 'warn'); }
      p.reject(Object.assign(new Error(d.error || 'Fout in de extensie.'), { code: d.code }));
    }
  }
});

/* ---------- Thumbnails (versleuteld in de repo) ----------
 * Sleutel: willekeurige 32 bytes in de (versleutelde) database, dus los van je wachtwoord.
 * Bestandsnaam: HMAC van de post-code, zodat de repo niet verraadt welke posts het zijn. */
let tkeys = null;
async function thumbKeys() {
  if (tkeys) return tkeys;
  if (!state.db.tk) state.db.tk = b64(crypto.getRandomValues(new Uint8Array(32)));
  const base = await crypto.subtle.importKey('raw', unb64(state.db.tk), 'HKDF', false, ['deriveKey']);
  const info = (s) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: te.encode(s) });
  tkeys = {
    aes: await crypto.subtle.deriveKey(info('inspo-thumb-aes'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    mac: await crypto.subtle.deriveKey(info('inspo-thumb-name'), base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']),
  };
  return tkeys;
}
async function thumbName(code) {
  const k = await thumbKeys();
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k.mac, te.encode(code)));
  return [...sig.slice(0, 12)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function encThumb(bytes) {
  const k = await thumbKeys();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k.aes, bytes));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv); out.set(ct, 12);
  return out;
}
async function decThumb(buf) {
  const k = await thumbKeys();
  const b = new Uint8Array(buf);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, k.aes, b.subarray(12));
}
async function toJpeg(bytes, mime, maxW) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
  const scale = Math.min(1, maxW / bmp.width);
  const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * scale)), Math.max(1, Math.round(bmp.height * scale)));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  return new Uint8Array(await blob.arrayBuffer());
}

const SLIDE_W = 720;   // breedte van carousel-slides
// Carousel waarvan de slides nog niet bewaard zijn: Instagram (mt 8 of meer dan 1 onderdeel) of een TikTok-fotopost.
const needsSlides = (p) => !p.slides && !p.gone && !p.hidden && (p.src === 'tt' ? !!(p.photo && p.owner) : !p.src && (p.mt === 8 || p.n > 1));
const thumbMem = new Map();      // naam -> object-URL
const thumbPending = new Map();  // naam -> Promise
/* Lokale cache van de thumbnails (Cache API), zodat een herlaad alleen nieuwe thumbnails ophaalt.
 * We bewaren de versleutelde bytes, net als in de repo; ontsleutelen gebeurt pas bij het tonen.
 * De naam is een HMAC van de post-code met db.tk, dus een andere database krijgt nooit andermans bestand. */
const THUMB_CACHE = 'insp-thumbs-v1';
const thumbCacheKey = (name) => new URL(`/__insp-thumbs/${name}.bin`, location.origin).href;
let thumbCacheP = null;
function thumbCache() {
  if (!('caches' in self)) return Promise.resolve(null);
  return thumbCacheP || (thumbCacheP = caches.open(THUMB_CACHE).catch(() => null));
}
async function thumbCacheGet(name) {
  try { const c = await thumbCache(); const r = c && await c.match(thumbCacheKey(name)); return r ? await r.arrayBuffer() : null; } catch { return null; }
}
async function thumbCachePut(name, enc) {
  try { const c = await thumbCache(); if (c) await c.put(thumbCacheKey(name), new Response(enc, { headers: { 'Content-Type': 'application/octet-stream' } })); } catch {}
}
async function thumbCacheDel(name) {
  try { const c = await thumbCache(); if (c) await c.delete(thumbCacheKey(name)); } catch {}
}
function thumbUrl(name) {
  if (thumbMem.has(name)) return Promise.resolve(thumbMem.get(name));
  if (thumbPending.has(name)) return thumbPending.get(name);
  const job = (async () => {
    if (/^yts?:/.test(name)) { const u = await ytThumbUrl(name); thumbMem.set(name, u); return u; }
    let plain = null;
    const local = await thumbCacheGet(name);
    if (local) {
      try { plain = await decThumb(local); } catch { thumbCacheDel(name); }
    }
    if (!plain) {
      const c = gh() || DEFAULT_GH;
      const branch = c.branch || 'main';
      let r = await fetch(preview && location.protocol !== 'file:' ? `thumbs/${name}.bin` : `https://raw.githubusercontent.com/${c.owner}/${c.repo}/${branch}/thumbs/${name}.bin`);
      if (!r.ok && ghOk()) r = await fetch(`${ghUrl(c, `thumbs/${name}.bin`)}?ref=${encodeURIComponent(branch)}`, { headers: ghHeaders(c, 'application/vnd.github.raw+json') });
      if (!r.ok) throw new Error('thumbnail ' + r.status);
      const enc = await r.arrayBuffer();
      plain = await decThumb(enc);
      thumbCachePut(name, enc);
    }
    const url = URL.createObjectURL(new Blob([plain], { type: 'image/jpeg' }));
    thumbMem.set(name, url);
    return url;
  })();
  thumbPending.set(name, job);
  job.finally(() => thumbPending.delete(name)).catch(() => {});
  return job;
}
const thumbIO = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    thumbIO.unobserve(e.target);
    const host = e.target.closest('[data-i]');
    showThumb(e.target, host ? state.list[+host.dataset.i] : null);
  }
}, { rootMargin: '1200px 0px' });
async function showThumb(crop, p) {
  const img = crop.querySelector('img[data-thumb]');
  if (!img) return;
  try {
    img.addEventListener('load', () => img.classList.add('in'), { once: true });
    img.src = await thumbUrl(img.dataset.thumb);
  } catch {
    img.remove();
    crop.classList.remove('thumb');
    if (p) mountEmbed(crop, p);
  }
}
function refreshThumbs() {
  for (const tile of $$('#wall .tile')) {
    const p = state.list[+tile.dataset.i];
    const crop = tile.querySelector('.crop');
    if (!p || !p.thumb || crop.classList.contains('thumb')) continue;
    unmountEmbed(crop);
    crop.outerHTML = cropHtml(p);
    showThumb(tile.querySelector('.crop'), p);
  }
}

// Nieuwe posts uit een lopende sync op de wall. Een sync kan een half uur duren (carousel-slides), dus niet pas aan het eind.
// Met de speler open verspringt de lijst niet: dan tekent closeScreen opnieuw. Gescrold: wachten tot de sync klaar is.
function showSynced(final = false) {
  if (!$('#screen').hidden) { state.viewEdited = true; return; }
  if (!final && scrollY > 200) return;
  const y = scrollY; render(); scrollTo(0, y);
}

/* ---------- GitHub: meerdere bestanden in één commit ---------- */
let ghChain = Promise.resolve();
function ghLocked(fn) { const run = ghChain.then(fn, fn); ghChain = run.catch(() => {}); return run; }
async function ghJson(url, opts = {}) {
  const c = gh();
  const r = await fetch(url, { ...opts, headers: { ...ghHeaders(c), 'Content-Type': 'application/json' }, cache: 'no-store' });
  if (!r.ok) throw await ghError(r);
  return r.json();
}
async function gitSha(bytes) {   // zo berekent git het kenmerk van een bestand; nodig voor de volgende gewone opslag
  const head = te.encode(`blob ${bytes.length}\0`), all = new Uint8Array(head.length + bytes.length);
  all.set(head); all.set(bytes, head.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map(x => x.toString(16).padStart(2, '0')).join('');
}
/* Alles in één verzoek (createCommitOnBranch, 20 dec 2026). Vroeger was elk beeld een eigen verzoek: traag, en boven de
 * ±500 schrijfverzoeken per uur die GitHub toestaat. makeDb(head) levert data.enc op basis van precies die versie. Is de
 * branch intussen verder (ander apparaat), dan weigert GitHub en beginnen we opnieuw met samenvoegen: nooit overschrijven. */
let ghOneCall = true;   // false zodra dit token of GitHub het verzoek niet aanneemt; dan de oude route, bestand voor bestand
async function ghCommitFiles(files, message, makeDb) {
  if (preview) throw new Error('Lokale preview, upload uitgeschakeld.');
  const c = gh();
  const api = 'https://api.github.com';
  const base = `${api}/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/git`;
  const branch = c.branch || 'main', branchUrl = branch.split('/').map(encodeURIComponent).join('/');
  const headNow = async () => (await ghJson(`${base}/ref/heads/${branchUrl}`)).object.sha;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await pause(400 * attempt);
    const head = await headNow();
    const all = makeDb ? [...files, await makeDb(head)] : files;
    if (ghOneCall) {
      try {
        const r = await ghJson(`${api}/graphql`, { method: 'POST', body: JSON.stringify({
          query: 'mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }',
          variables: { input: { branch: { repositoryNameWithOwner: `${c.owner}/${c.repo}`, branchName: branch }, message: { headline: message },
            expectedHeadOid: head, fileChanges: { additions: all.map(f => ({ path: f.path, contents: f.b64 })) } } } }) });
        const made = r.data && r.data.createCommitOnBranch;
        if (made && made.commit && made.commit.oid) return all;   // alleen een echte commit telt
        const why = (r.errors || []).map(e => `${e.type || ''} ${e.message || ''}`).join(' '), limit = isLimit(why);
        throw Object.assign(new Error(limit ? LIMIT_MSG : why.trim() || 'GitHub gaf geen antwoord'), { refused: true, stale: /STALE_DATA|expected branch/i.test(why), limit });
      } catch (e) {
        if (e.limit) throw e;
        if (e.stale || await headNow() !== head) continue;
        if (e.refused || [400, 401, 403, 404, 422].includes(e.status)) ghOneCall = false;
      }
    }
    const tree = [];
    for (const f of all) {
      if (!f.sha) f.sha = (await ghJson(`${base}/blobs`, { method: 'POST', body: JSON.stringify({ content: f.b64, encoding: 'base64' }) })).sha;
      tree.push({ path: f.path, mode: '100644', type: 'blob', sha: f.sha });
    }
    const from = await ghJson(`${base}/commits/${head}`);
    const t = await ghJson(`${base}/trees`, { method: 'POST', body: JSON.stringify({ base_tree: from.tree.sha, tree }) });
    const cm = await ghJson(`${base}/commits`, { method: 'POST', body: JSON.stringify({ message, tree: t.sha, parents: [head] }) });
    try {
      await ghJson(`${base}/refs/heads/${branchUrl}`, { method: 'PATCH', body: JSON.stringify({ sha: cm.sha }) });
      return all;
    } catch (e) {
      // 409/422: is de branch verder, dan opnieuw met de nieuwste database. Anders is het een echte fout.
      if (![409, 422].includes(e.status) || await headNow() === head) throw e;
    }
  }
  throw new Error('GitHub blijft veranderen tijdens het opslaan');
}

/* ---------- Sync met Instagram ---------- */
const sync = { running: false, stop: false, lastError: '' };
/* Tijd per sync-stap (20 dec 2026), om te zien waar een trage sync blijft hangen. Alleen in deze browser (insp.syncTimes,
 * laatste vijf), niet in de database. wait = onze eigen pauzes, save = opslaan op GitHub, late = wat de browser aan pauzes
 * toevoegt: in een tabblad op de achtergrond mag hij timers tot een minuut uitstellen. De rest is ophalen. */
const times = {
  run: null, cur: null, t0: 0,
  begin() { this.run = { at: Date.now(), ms: 0, end: 'bezig', steps: [] }; this.t0 = performance.now(); this.cur = null; },
  step(n) {
    if (!this.run) return;
    this.close();
    this.cur = { n, ms: 0, wait: 0, save: 0, late: 0, from: performance.now() };
  },
  close() {
    const c = this.cur; this.cur = null;
    if (!c) return;
    const { from, ...s } = c;
    s.ms = performance.now() - from;
    for (const k of ['ms', 'wait', 'save', 'late']) s[k] = Math.round(s[k]);
    this.run.steps.push(s);
  },
  add(k, ms) { if (this.cur) this.cur[k] += ms; },
  finish(end) {
    if (!this.run) return;
    this.close();
    this.run.ms = Math.round(performance.now() - this.t0); this.run.end = end;
    store.set('syncTimes', [this.run, ...store.get('syncTimes', [])].slice(0, 5));
    this.run = null;
  },
};
function dur(ms) {
  const s = Math.round(ms / 1000);
  return s < 100 ? `${s} s` : `${Math.round(s / 60)} min`;
}
function timesHtml(runs) {
  const t = runs && runs[0];
  if (!t) return 'Hoelang elke stap duurt, staat hier na de volgende sync.';
  const part = (s) => [[s.wait, 'pauzes'], [s.save, 'opslaan'], [s.late, 'vertraagd door de browser (meestal: tabblad op de achtergrond)']]
    .filter(([ms]) => ms >= 1000).map(([ms, n]) => `${dur(ms)} ${n}`).join(', ');
  const how = { klaar: '', gestopt: ' (gestopt)', fout: ' (met een fout gestopt)' }[t.end] || '';
  return esc(`Sync van ${fmtDate(t.at, true)} duurde ${dur(t.ms)}${how}. Langste stap eerst:`) + '<ul class="ccheck">'
    + [...t.steps].sort((a, b) => b.ms - a.ms).map(s => `<li>${esc(`${s.n}: ${dur(s.ms)}${part(s) ? `, waarvan ${part(s)}` : ''}`)}</li>`).join('') + '</ul>';
}
const pause = async (ms) => {
  const t = performance.now();
  await new Promise(r => setTimeout(r, ms));
  const took = performance.now() - t, late = took - ms > 250 ? took - ms : 0;
  times.add('wait', took - late); times.add('late', late);
};
const politePause = () => pause(1400 + Math.random() * 1600);
function typeFromMedia(m, fallback) {
  if (m.product === 'clips') return 'reel';
  if (m.product === 'igtv') return 'tv';
  return fallback || 'p';
}
function fmtDur(sec) {
  const s = Math.round(sec || 0);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function applyMeta(p, m) {
  let changed = false;
  const set = (k, v) => { if (v && p[k] !== v) { p[k] = v; changed = true; } };
  set('w', m.w); set('h', m.h); set('dur', Math.round((m.dur || 0) * 10) / 10); set('mt', m.mt); set('takenAt', m.takenAt);
  if (m.items && m.items.length > 1) set('n', m.items.length);
  if (m.audio && JSON.stringify(m.audio) !== JSON.stringify(p.audio)) { p.audio = m.audio; changed = true; }
  if (!p.owner) set('owner', m.owner);
  if (!p.caption) set('caption', m.caption);
  if (m.product) set('type', typeFromMedia(m, p.type));
  if (p.gone) { p.gone = false; changed = true; }
  return changed;
}
// Posts uit een collectie halen alleen na een volledige doorloop die echt iets teruggaf, en niet als het meer dan
// de helft zou zijn (dan is er eerder iets mis met het lezen): die blijven als "extra" in de controle staan.
// Gaf de bron minder posts terug dan hij meldt (nIg), dan kan een "extra" post juist de ontbrekende zijn: niets weghalen.
function safeToRemove(nExtra, nLocal, nSeen, nIg) {
  return nExtra > 0 && nSeen > 0 && !(nIg > nSeen) && nExtra <= 5 && (nExtra * 4 <= nLocal || (nExtra === 1 && nLocal > 1));
}
function collCheckHtml(check) {
  if (!check) return 'Collecties zijn nog niet gecontroleerd. Dat gebeurt bij de volgende sync.';
  const when = fmtDate(check.at, true);
  const bad = check.colls.filter(r => r.skipped || !r.ig || r.local !== r.ig || (r.extra && r.extra.length) || (r.removed && r.removed.length) || (r.seen != null && r.seen !== r.ig));
  // Rijen met src:'tt' komen van TikTok (syncTikTok), de rest van Instagram.
  const bron = check.colls.some(r => r.src === 'tt') ? 'Instagram en TikTok' : 'Instagram';
  if (!check.colls.length) return esc(`Collecties niet gecontroleerd op ${when}: ${check.why || 'de lijst van collecties was leeg'}.`);
  const head = `Collecties gecontroleerd met ${bron} op ${when}${check.complete ? '' : ' (sync gestopt, niet alle collecties gezien)'}: `;
  const oud = check.why ? ` Gecontroleerd met de vorige lijst van collecties, want de nieuwe was niet te lezen: ${check.why}.` : '';
  if (!bad.length) return esc(head + `alle ${check.colls.length} collecties kloppen.` + oud);
  const link = (code, src) => {
    const p = src === 'tt' ? state.db && state.db.posts['tt:' + code] : null;
    const href = src === 'tt' ? (p ? postUrl(p) : `https://www.tiktok.com/@/video/${encodeURIComponent(code)}`) : `https://www.instagram.com/p/${encodeURIComponent(code)}/`;
    return `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(code)}</a>`;
  };
  return esc(head + `${bad.length} ${bad.length === 1 ? 'wijkt' : 'wijken'} af.` + oud) + '<ul class="ccheck">' + bad.map((r) => {
    const naam = r.src === 'tt' ? 'TikTok' : 'Instagram';
    if (r.skipped) return `<li><b>${esc(r.name)}</b>: ${naam} gaf deze collectie niet terug.</li>`;
    const parts = [`${naam} meldt ${r.ig || '?'}, inspo heeft ${r.local}.`];
    if (r.seen != null && r.ig && r.seen < r.ig) parts.push(`${naam} gaf er maar ${r.seen} terug; de rest is waarschijnlijk verwijderd of afgeschermd.`);
    if (r.extra && r.extra.length) parts.push(`In inspo, maar niet meer in deze collectie op ${naam} (${r.ig && r.seen < r.ig ? `niet weggehaald, want ${naam} gaf niet alles terug` : 'te veel om automatisch weg te halen'}): ${r.extra.map(c => link(c, r.src)).join(', ')}.`);
    if (r.removed && r.removed.length) parts.push(`Uit deze collectie gehaald, want niet meer in de collectie op ${naam}: ${r.removed.map(c => link(c, r.src)).join(', ')}. <button type="button" class="text" data-restore="${check.colls.indexOf(r)}">zet terug</button>`);
    return `<li><b>${esc(r.name)}</b>: ${parts.map(x => x.includes('<a') ? x : esc(x)).join(' ')}</li>`;
  }).join('') + '</ul>';
}
// Wat de controle uit een collectie haalde, weer terugzetten (knop in de controle).
function restoreRemoved(i) {
  const r = state.db.collCheck && state.db.collCheck.colls[i];
  if (!r || !r.removed) return;
  let n = 0;
  for (const c of r.removed) { const p = state.db.posts[r.src === 'tt' ? 'tt:' + c : c]; if (p && setColl(p, r.name, true)) n++; }
  r.extra = [...(r.extra || []), ...r.removed]; r.local += n; delete r.removed;
  markDirty(); updateSyncUi(); render();
  toast(`${n} ${n === 1 ? 'post' : 'posts'} teruggezet in ${r.name}.`);
}
/* ---------- Instagram-account ----------
 * db.igAcct = { id, name, at, mixed }: het account waar deze bibliotheek bij hoort. Loskoppelen = leeg id, de nieuwste at wint
 * bij samenvoegen. mixed = ooit van account gewisseld: dan nooit meer posts uit Instagram-collecties weghalen. */
const acctName = (a) => a && a.name ? '@' + a.name : `account ${a && a.id}`;
const acctError = (now) => Object.assign(new Error(`instagram.com staat op een ander account (${acctName(now)}), maar inspo hoort bij ${acctName(state.db.igAcct)}. Er is niets van dat account overgenomen. Wissel op instagram.com van account en sync opnieuw.`), { code: 'acct' });
async function igAccount(auto) {
  if (!verGte(ext.version, '1.7.0')) return false;
  const db = state.db, old = db.igAcct;
  const r = await extCall('account', { known: (old && old.id) || '' }), now = { id: r.user, name: r.name };
  if (!now.id) throw new Error('Log in op instagram.com in deze browser en probeer het opnieuw.');
  if (old && old.id) {
    if (old.id !== now.id) throw acctError(now);
    if (now.name && now.name !== old.name) db.igAcct = { ...old, name: now.name, at: Date.now() };
    return true;
  }
  if (auto) throw new Error('bevestig eerst je account: kies zelf een keer sync, instagram.');
  const wie = now.name ? `instagram.com staat in deze browser op ${acctName(now)}.`
    : `Instagram gaf de naam van je account niet door (nummer ${now.id}). Herlaad instagram.com en kijk welk account daar open staat.`;
  if (!confirm(`${wie}\n\nHoort inspo bij dit account? Een sync met een ander account wordt voortaan geweigerd.`)) throw new Error('account niet gekoppeld. Wissel op instagram.com van account en sync opnieuw.');
  const other = old && old.was && old.was !== now.id;
  db.igAcct = { id: now.id, name: now.name || '', at: Date.now(), ...((old && old.mixed) || other ? { mixed: 1 } : {}) };
  if (other) { db.igColls = {}; seqStale(db); }
  markDirty();
  return true;
}
// Antwoord van de extensie alleen gebruiken als het van het gekoppelde account is.
function sameAcct(r) {
  const a = state.db.igAcct;
  if (r.acct && a && a.id && r.acct !== a.id) throw acctError({ id: r.acct });
  return r;
}
function missingThumbs() { return state.db ? Object.values(state.db.posts).filter(p => !p.src && !p.thumb && !p.gone && !p.hidden).length : 0; }
function updateSyncUi() {
  const b = $('#btnSync');
  if (b) { b.hidden = !(ext.ready || ytClientId()) || !state.db; b.textContent = sync.running ? 'stop sync' : 'sync'; }
  if (sync.running) toggleSyncMenu(false);
  else if ($('#syncMenu') && !$('#syncMenu').hidden) renderSyncMenu();
  const y = $('#yStatus');
  if (y && state.db) {
    const n = Object.values(state.db.posts).filter(p => p.src === 'yt').length;
    y.textContent = !ytClientId() ? 'Nog niet gekoppeld.'
      : `Gekoppeld. ${n} video's${state.db.ytSyncedAt ? `, laatste sync ${fmtDate(state.db.ytSyncedAt, true)}` : ', nog niet gesynct'}.` + autoStatus();
  }
  const cs = $('#cStatus');
  if (cs) cs.innerHTML = state.db ? collCheckHtml(state.db.collCheck) : '';
  const ts = $('#tStatus');
  if (ts) ts.innerHTML = timesHtml(store.get('syncTimes', []));
  const s = $('#xStatus');
  if (s) {
    if (!ext.ready) { s.textContent = 'De extensie is niet gevonden in deze browser.'; return; }
    if (!state.db) { s.textContent = `Extensie ${ext.version} is actief.`; return; }
    const miss = missingThumbs();
    const ac = state.db.igAcct;
    s.textContent = `Extensie ${ext.version} is actief. `
      + (ac && ac.id ? `Instagram-account: ${acctName(ac)}. ` : '')
      + (state.db.syncedAt ? `Laatste sync: ${fmtDate(state.db.syncedAt, true)}. ` : 'Nog geen volledige sync. ')
      + (state.db.deepAt ? `Grondige controle van alle collecties: wekelijks, laatst ${fmtDate(state.db.deepAt, true)}. ` : '')
      + (!ttSupported() ? 'Herlaad de extensie (versie 1.3.0) om ook TikTok te syncen. '
        : state.db.ttSyncedAt ? `Laatste TikTok-sync: ${fmtDate(state.db.ttSyncedAt, true)}. ` : 'TikTok is nog niet gesynct. ')
      + (miss ? `${miss} posts hebben nog geen thumbnail.` : 'Alle posts hebben een thumbnail.')
      + (() => { const c = Object.values(state.db.posts).filter(needsSlides).length; return c ? ` ${c} carousels wachten nog op hun slides (40 per sync).` : ''; })()
      + (ttSupported() && !verGte(ext.version, '1.4.0') ? ' Herlaad de extensie (versie 1.4.0) voor TikTok-carousels.' : '')
      + (verGte(ext.version, '1.3.0') && !verGte(ext.version, '1.5.0') ? ' Herlaad de extensie (versie 1.5.0) voor een snellere sync.' : '')
      + (verGte(ext.version, '1.5.0') && !verGte(ext.version, '1.7.1') ? ' Herlaad de extensie (versie 1.7.1): die controleert je Instagram-account.' : '')
      + (() => {   // om te kunnen vergelijken met de Instagram-app
        const l = ((state.db.igSeq && Array.isArray(state.db.igSeq.top) && state.db.igSeq.top) || []).map(c => state.db.posts[c]).filter(Boolean);
        return l.length ? ` Nieuwste volgens Instagram: ${l.map(p => `@${p.owner || p.code}${p.hidden ? ' (verborgen in inspo)' : ''}`).join(', ')}.` : '';
      })()
      + (sync.lastError ? ` Laatste fout: ${sync.lastError}` : '');
  }
}
function maybeAutoSync() {
  if (!state.db || !ext.ready || !ghOk() || sync.running) return;
  const db = state.db;
  // Automatisch: elke 6 uur, of meteen verder als een eerdere sync halverwege is gestopt (bijv. door herladen).
  const due = db.syncedAt ? Date.now() - db.syncedAt > 6 * 3600e3 : !!db.syncStartedAt;
  // Na een mislukte poging niet bij elk bezoek opnieuw: hooguit elke 2 uur (anders liep elke ochtend een lange sync die weer faalde).
  const rested = !db.syncTryAt || Date.now() - db.syncTryAt > 2 * 3600e3;
  if (due && rested) runSync({ auto: true });
}

// Snel en grondig (11 dec 2026): de snelle sync leest alleen nieuwe opgeslagen posts (geen venster) en de TikTok-
// favorieten; de grondige (wekelijks, of eerste keer / "alles opnieuw") loopt alle collecties door, met controle en weghalen.
const DEEP_EVERY = 7 * 864e5;     // grondige sync
const TT_EVERY = 20 * 3600e3;     // automatische TikTok-sync hooguit ±1 keer per dag (opent een venster)
async function runSync(opts = {}) {
  if (sync.running) { sync.stop = true; progress(-1, 'sync stopt na deze stap…'); return; }
  if (!ext.ready) return toast('Installeer eerst de inspo-extensie.');
  if (!ghOk()) return toast('Koppel eerst GitHub in instellingen. Daar worden de thumbnails bewaard.');
  sync.running = true; sync.stop = false; sync.lastError = '';
  times.begin();
  updateSyncUi();
  const db = state.db;
  // Per platform (syncmenu): only = 'ig' of 'tt'. Zonder only: Instagram en daarna TikTok.
  const doIg = opts.only !== 'tt', doTt = opts.only !== 'ig';
  if (!db.syncStartedAt && doIg) db.syncStartedAt = Date.now();
  sync.ttPhotoNote = ''; sync.ttCollNote = '';
  const incremental = !!db.syncedAt;
  const ttIncremental = !!db.ttSyncedAt;   // nu vastleggen: een flush kan ttSyncedAt via mergeInto terugzetten
  const start = Date.now();
  const deep = !!opts.deep || !incremental || !db.deepAt || start - db.deepAt > DEEP_EVERY;
  const ttDue = deep || !opts.auto || !ttIncremental || start - db.ttSyncedAt > TT_EVERY;
  if (opts.auto) db.syncTryAt = start;
  // Collectie-id's uit de saved-feed (extensie ≥ 1.5.0, saved_collection_ids): direct koppelen, geen collectie-walk nodig.
  let sawIds = false;
  const unknownIds = new Map();   // id -> [posts]
  let order = 0, added = 0, made = 0, failedInRow = 0, batch = [], shown = 0;
  let acctOk = false;   // account gecontroleerd; zonder controle niets weghalen
  let check = null, ttNote = '', igCollWhy = '', igCollBack = false;
  const skipped = [];

  const imgName = (f) => f.path.slice(7, -4);
  const flush = async () => {
    if (!batch.length) return;
    const files = batch; batch = [];
    let dirty = false;
    const t0 = performance.now();
    progress(-1, `${files.length} thumbnails opslaan…`);
    try {
      await ghLocked(async () => {
        let blob;
        await ghCommitFiles(files, `Sync: ${files.length} thumbnails`, async (head) => {
          await pullRemote(head);
          state.db.updatedAt = Date.now();
          // Alles tot nu toe gaat mee. Een bewerking hierna zet zelf weer een opslag klaar; die blijft staan.
          if (saveTimer) { dirty = true; clearTimeout(saveTimer); saveTimer = null; }
          blob = await encryptDb(state.db, state.password);
          return { path: DATA_FILE, b64: b64(te.encode(blob)) };
        });
        state.sha = await gitSha(te.encode(blob));
        files.forEach(f => pendingImgs.delete(imgName(f)));
        setCache(blob, state.sha);
      });
    } catch (e) { batch = [...files, ...batch]; e.upload = true; if (dirty && !saveTimer) markDirty(); throw e; }
    finally { times.add('save', performance.now() - t0); }   // niet kwijt: de volgende poging neemt ze mee
    refreshThumbs();
    if (added > shown) { shown = added; showSynced(); }
    updateSyncUi();
  };
  // near = de bekende post er direct boven in een collectie. Een post die alleen daar staat is niet van vandaag, maar ouder dan near.
  const ensure = (m, near) => {
    if (db.posts[m.code]) return false;
    let savedAt = start - (order++) * 1000;
    if (near) { const f = feedDates(db).get(near.code); const d = f ? f.date : near.sr || near.savedAt; if (d) savedAt = d - 1; }
    addPost(db, { code: m.code, type: typeFromMedia(m, 'p'), owner: m.owner, caption: m.caption, savedAt });
    added++;
    return true;
  };
  // Eén afbeelding ophalen, verkleinen, versleutelen en klaarzetten voor de volgende commit. true = gelukt.
  const makeImage = async (name, url, maxW) => {
    try {
      const { b64: data, mime } = await extCall('bytes', { url });
      const jpg = await toJpeg(unb64(data), mime, maxW);
      thumbMem.set(name, URL.createObjectURL(new Blob([jpg], { type: 'image/jpeg' })));
      const enc = await encThumb(jpg);
      thumbCachePut(name, enc);
      batch.push({ path: `thumbs/${name}.bin`, b64: b64(enc) });
      pendingImgs.add(name);
      made++; failedInRow = 0;
    } catch (e) {
      // Eén mislukte download slaan we over; blijft het misgaan, dan stoppen we met een duidelijke fout.
      if (++failedInRow >= 6) throw Object.assign(new Error(`thumbnails downloaden lukt niet (${e.message})`), { code: e.code || 'thumb' });
      return false;
    }
    return true;
  };
  // Beelden in groepjes van vier ophalen; pas daarna opslaan, zodat de database nooit een beeld noemt dat nog niet mee was.
  const PAR = 4, waiting = new Map();
  const drain = async () => {
    if (!waiting.size) return;
    const jobs = [...waiting.values()]; waiting.clear();
    const done = await Promise.allSettled(jobs.map(async ({ p, url }) => {
      const name = await thumbName(p.code);
      if (await makeImage(name, url, 420)) p.thumb = name;
    }));
    const bad = done.find(d => d.status === 'rejected'); if (bad) throw bad.reason;
    if (batch.length >= 40) await flush();
    await pause(60);
  };
  const makeThumb = async (p, url) => {
    waiting.set(p.code, { p, url });
    if (waiting.size >= PAR) await drain();
  };
  // Carousel: elke slide als eigen afbeelding (720 px, scherp genoeg voor een telefoonscherm). Pas als alle slides
  // gelukt zijn, krijgt de post p.slides; anders probeert de volgende sync het opnieuw (zelfde bestandsnamen).
  const makeSlides = async (p, list) => {
    const slides = [];
    for (let i = 0; i < list.length; i += PAR) {
      if (sync.stop) return false;
      const part = await Promise.allSettled(list.slice(i, i + PAR).map(async (s, j) => {
        const name = await thumbName(p.code + '#' + (i + j));
        return await makeImage(name, s.url, SLIDE_W) && { t: name, w: s.w || 0, h: s.h || 0, ...(s.video ? { v: 1 } : {}) };
      }));
      const bad = part.find(d => d.status === 'rejected'); if (bad) throw bad.reason;
      if (part.some(d => !d.value)) { if (batch.length >= 40) await flush(); return false; }
      slides.push(...part.map(d => d.value));
      await pause(60);
    }
    const good = slides.length >= 2;
    if (good) { p.slides = slides; p.n = slides.length; }
    if (batch.length >= 40) await flush();
    return good;
  };
  // Eén pagina verwerken: posts bijwerken en meteen thumbnails maken. Geeft terug hoeveel er te doen was.
  // ctx.near loopt door over de pagina's van één collectie.
  const handle = async (items, collection, ctx) => {
    let work = 0;
    for (const m of items) {
      if (sync.stop) break;
      if (ensure(m, collection && ctx.near)) work++;
      const p = ctx.near = db.posts[m.code];
      if (m.audio && !p.audio) work++;   // muziek nog niet bekend: deze pagina telt als werk
      if (collection && setColl(p, collection, true)) work++;
      if (!collection && Array.isArray(m.colls)) {
        sawIds = true;
        for (const id of m.colls) {
          const name = db.igColls && db.igColls[id];
          if (name) { if (setColl(p, name, true)) work++; }
          else if (!(db.igIdsBad || []).includes(id)) { const l = unknownIds.get(id) || []; l.push(p); unknownIds.set(id, l); }
        }
      }
      applyMeta(p, m);
      if (!p.thumb && !p.hidden && m.thumb) { work++; await makeThumb(p, m.thumb); }
    }
    await drain();
    return work;
  };
  // done(): mag een incrementele sync vroeg stoppen? Voor collecties pas als het aantal posts klopt,
  // want Instagram zet een post die je later aan een collectie toevoegt niet altijd bovenaan.
  const walk = async (fetchPage, collection, label, done = () => true) => {
    let next = null, page = 0;
    const ctx = { near: null };
    do {
      if (sync.stop) return;
      progress(-1, `${label}, pagina ${++page}${made ? `, ${made} thumbnails` : ''}`);
      const r = await fetchPage(next);
      const work = await handle(r.items || [], collection, ctx);
      next = r.next;
      if (incremental && work === 0 && done()) break;   // niets nieuws en alle thumbnails aanwezig
      if (next) await politePause();
    } while (next);
  };

  try {
   // Instagram. Een fout hier (bijv. niet ingelogd) houdt TikTok niet tegen; hij komt aan het eind in de melding.
   let igError = null;
   if (doIg) try {
    times.step('Instagram: opgeslagen posts');
    acctOk = await igAccount(opts.auto);
    // De saved-feed bepaalt de volgorde (zie feedDates). Helemaal lezen bij een grondige sync, en zolang dat nog niet gelukt is.
    const before = db.igSeq = db.igSeq || { t: 0, full: false, codes: [] };   // vast een lijst, zodat een import tijdens pagina 1 opvalt
    const rested = !before.tried || start - before.tried.t > 7 * 864e5;
    const wholeFeed = deep || (!before.full && rested);
    const seen = new Set(), cursors = new Set();
    let mine = db.igSeq, ended = false, loop = false, moved = false, top = before.top, up = before.up;
    await walk(async (maxId) => {
      const r = sameAcct(await extCall('savedPage', { maxId }));
      for (const m of r.items || []) seen.add(m.code);
      if (db.igSeq !== mine) moved = true;   // samengevoegd of geïmporteerd tijdens het lezen
      const cur = db.igSeq;
      if (seen.size) {
        top = [...seen].slice(0, 3);
        const first = before.codes.findIndex(c => seen.has(c));
        up = [...new Set([...(Array.isArray(before.up) ? before.up : []), ...before.codes.slice(0, Math.max(0, first))])].filter(c => !seen.has(c));
      }
      mine = db.igSeq = { ...cur, t: Date.now(), full: false, top, up, codes: placeMissing(seen, cur.codes) };
      if (r.next && cursors.has(r.next)) { loop = true; return { ...r, next: null }; }
      cursors.add(r.next);
      ended = !r.next;
      return r;
    }, null, 'opgeslagen', () => !wholeFeed);
    if (db.igSeq !== mine) moved = true;
    if (!sync.stop && db.igSeq) {
      const cur = db.igSeq;
      const known = Object.values(db.posts).filter(p => !p.src && !p.gone).length;
      if (ended || loop) {
        // Veel te kort? Dan brak Instagram de lijst waarschijnlijk af: later opnieuw. Twee keer even kort = echt opgeruimd.
        const short = loop || seen.size < (before.n ? before.n * 0.8 : known / 2);
        const again = !loop && seen.size && before.tried && Math.abs(before.tried.n - seen.size) <= before.tried.n * 0.1;
        if (short && !again) db.igSeq = { ...cur, full: false, tried: { t: Date.now(), n: loop ? 0 : seen.size } };   // een lus bewijst niets
        else if (!moved) db.igSeq = { t: Date.now(), full: true, n: seen.size, top, up, codes: placeMissing(seen, before.codes) };
      } else if (!moved && before.full) db.igSeq = { ...cur, full: true };
    }
    const newSaved = added;
    shown = added; showSynced();   // de volgorde is nu bekend
    times.step('Instagram: lijst van collecties');
    // Lijst van collecties: grondig altijd vers (opent bij Instagram een klein venster); snel uit de vorige keer,
    // tenzij de saved-feed een onbekende collectie noemt.
    let collections = null;
    const cached = db.igColls && Object.keys(db.igColls).length ? Object.entries(db.igColls).map(([id, name]) => ({ id, name, count: 0 })) : null;
    if (!sync.stop && (deep || !cached || db.igCollMiss || unknownIds.size || (!sawIds && newSaved))) {
      if (deep || !cached || db.igCollMiss || unknownIds.size) {
        const r = sameAcct(await extCall('collections', {}, 120000));   // een venster openen, laden en doorscrollen
        collections = r.collections;
        if (!collections.length) {
          // Niets gelezen is geen bewijs dat er niets is: houd de bekende lijst en keur geen onbekende id's af.
          db.igCollMiss = 1;
          igCollWhy = r.why || 'Instagram toonde je collecties niet';
          collections = cached || [];
          unknownIds.clear();
        } else if (r.partial) {
          // Half gelezen: alleen aanvullen. Verderop niets weghalen en geen onbekende id's afkeuren.
          db.igCollMiss = 1;
          igCollWhy = r.why || 'de lijst was niet helemaal gelezen';
          db.igColls = { ...(db.igColls || {}), ...Object.fromEntries(collections.map(c => [String(c.id), c.name])) };
          const got = new Set(collections.map(c => String(c.id)));
          collections = [...collections, ...(cached || []).filter(c => !got.has(c.id))];
          for (const id of [...unknownIds.keys()]) if (!db.igColls[id]) unknownIds.delete(id);
        } else {
          if ((db.igColls && !cached) || db.igCollMiss) igCollBack = true;   // de lijst was een tijd leeg: koppelingen kunnen gemist zijn
          delete db.igCollMiss;
          if (igCollBack) db.deepAt = 0;   // meteen vastleggen, ook als deze sync straks stopt
          db.igColls = Object.fromEntries(collections.map(c => [String(c.id), c.name]));
        }
        for (const c of collections) if (!db.collections.includes(c.name)) db.collections.push(c.name);
        for (const [id, posts] of unknownIds) {
          const name = db.igColls[id];
          if (name) posts.forEach(p => setColl(p, name, true));
          else db.igIdsBad = [...new Set([...(db.igIdsBad || []), id])];   // id onbekend op de Opgeslagen-pagina: niet elke keer opnieuw lezen
        }
      } else collections = cached;
    }
    times.step('Instagram: collecties');
    // Snel: alleen als er nieuwe opgeslagen posts zijn en de feed geen collectie-id's gaf. Per collectie stoppen bij
    // de eerste pagina zonder werk; geen controle en niets weghalen (dat doet de wekelijkse grondige sync).
    if (!sync.stop && !deep && collections && newSaved && !sawIds) {
      for (const c of collections) {
        if (sync.stop) break;
        await politePause();
        try { await walk(async (maxId) => sameAcct(await extCall('collectionPage', { id: c.id, maxId })), c.name, `collectie ${c.name}`); }
        catch (e) { if (e.code !== 'gone' && e.code !== 'http') throw e; }
      }
    }
    if (!sync.stop && deep) {
      // Controle per collectie: wat Instagram meldt, wat het teruggeeft en wat inspo heeft. Zie collCheckText.
      check = db.collCheck = { at: Date.now(), colls: [], complete: false };
      // Per naam: Instagram kan twee collecties met dezelfde naam hebben (bijv. twee keer "Food"); in inspo is dat één.
      // count is 0 als de extensie de lijst van je "Opgeslagen"-pagina las (het oude lijst-adres gaf 404 op 2 dec 2026);
      // dan loopt de collectie altijd helemaal door en telt wat Instagram teruggaf als referentie.
      const byName = new Map();
      for (const c of collections) {
        if (sync.stop) break;
        if (!db.collections.includes(c.name)) db.collections.push(c.name);
        await politePause();
        // Alleen Instagram-posts tellen: een gelijknamige TikTok-collectie zit in dezelfde inspo-collectie.
        const have = () => Object.values(db.posts).filter(p => !p.src && p.collections.includes(c.name)).length;
        const g = byName.get(c.name) || { name: c.name, ig: 0, seen: new Set(), full: true, skipped: false };
        byName.set(c.name, g);
        const seen = new Set();
        let full = false;
        try {
          await walk(async (maxId) => {
            const r = sameAcct(await extCall('collectionPage', { id: c.id, maxId }));
            for (const m of r.items || []) seen.add(m.code);
            if (!r.next) full = true;
            return r;
          }, c.name, `collectie ${c.name}`, () => c.count > 0 && have() >= g.ig + c.count);
        } catch (e) {
          // Een collectie die Instagram niet (meer) teruggeeft, slaan we over; de rest gaat door.
          if (e.code !== 'gone' && e.code !== 'http') throw e;
          skipped.push(c.name);
          g.skipped = true;
          continue;
        }
        g.ig += c.count || (full ? seen.size : 0);
        g.full = g.full && full;
        seen.forEach(x => g.seen.add(x));
      }
      for (const g of byName.values()) {
        if (g.skipped) { check.colls.push({ name: g.name, skipped: true }); continue; }
        const local = Object.values(db.posts).filter(p => !p.src && p.collections.includes(g.name));
        const row = { name: g.name, ig: g.ig, local: local.length };
        if (g.full) {
          row.seen = g.seen.size;
          const extra = local.filter(p => !g.seen.has(p.code));
          // Alleen weghalen met een verse lijst: in de vorige kan een tweede collectie met dezelfde naam ontbreken.
          if (!sync.stop && !igCollWhy && acctOk && !db.igAcct.mixed && safeToRemove(extra.length, local.length, g.seen.size, g.ig)) {
            extra.forEach(p => setColl(p, g.name, false));
            row.removed = extra.map(p => p.code);
            row.local -= extra.length;
            row.extra = [];
          } else row.extra = extra.map(p => p.code);
        }
        check.colls.push(row);
      }
      check.complete = !sync.stop;
      if (igCollWhy) check.why = igCollWhy;
    }
    times.step('Instagram: losse posts');
    // Posts die niet (meer) in je saved-feed staan: los opvragen, maximaal 120 per sync.
    const rest = sync.stop ? [] : Object.values(db.posts).filter(p => !p.src && !p.thumb && !p.gone && !p.hidden).slice(0, deep ? 120 : 20);
    let i = 0;
    for (const p of rest) {
      if (sync.stop) break;
      progress(i++ / rest.length, `losse posts ${i} van ${rest.length}`);
      await politePause();
      try {
        const m = (await extCall('media', { code: p.code })).media;
        applyMeta(p, m);
        if (m.thumb) await makeThumb(p, m.thumb);
      } catch (e) {
        if (e.code === 'gone') { p.gone = true; continue; }
        if (e.code === 'http') continue;   // losse post die nu niet lukt: volgende sync opnieuw
        throw e;
      }
    }
    await drain();
    times.step('Instagram: carrousels');
    // Carousels: alle slides bewaren, zodat bladeren ook op mobiel en zonder extensie werkt. Hooguit 40 per sync.
    // Alleen Instagram: TikTok-fotoposts hebben hun eigen stap (gaf "Ongeldige post-code: tt:…", 11 dec 2026).
    const carousels = sync.stop ? [] : Object.values(db.posts).filter(p => !p.src && needsSlides(p)).slice(0, deep ? 40 : 20);
    let ci = 0;
    for (const p of carousels) {
      if (sync.stop) break;
      progress(ci++ / carousels.length, `carousel ${ci} van ${carousels.length}`);
      await politePause();
      try {
        const m = (await extCall('media', { code: p.code })).media;
        applyMeta(p, m);
        await makeSlides(p, (m.items || []).map(it => ({ url: it.image || it.thumb, w: it.w, h: it.h, video: !!it.video })).filter(x => x.url));
      } catch (e) {
        if (e.code === 'gone') { p.gone = true; continue; }
        if (e.code === 'http') continue;
        throw e;
      }
    }
   } catch (e) {
    // 'gone' hoort bij één losse post (die vangen de collecties en de losse posts zelf af). Komt hij hier, dan gaf
    // Instagram de saved-feed of de collectielijst niet terug: in de praktijk niet (goed) ingelogd in deze browser.
    if (e.limit || e.upload) throw e;   // GitHub neemt niets aan: ook niet aan TikTok beginnen
    igError = e.code === 'gone'
      ? Object.assign(new Error('Instagram gaf je opgeslagen posts of collecties niet terug. Herlaad de inspo-extensie (versie 1.5.0) en controleer of je in deze browser bent ingelogd op instagram.com.'), { code: 'login' })
      : e;
   }
    // TikTok: na Instagram, met dezelfde thumbnail-batches. Een TikTok-fout laat het Instagram-werk staan.
    if (!sync.stop && ttSupported() && doTt && (ttDue || opts.only === 'tt')) {
      try {
        const r = await syncTikTok({ makeThumb, makeSlides, drain, check, incremental: ttIncremental, deep });
        added += r.added;
      } catch (e) {
        if (e.limit || e.upload) throw e;
        ttNote = 'tiktok: ' + e.message;
      } finally {
        extCall('ttClose', {}, 15000).catch(() => {});
      }
    }
    times.step('afronden');
    await drain().catch((e) => { if (e.limit) throw e; });   // restje van een onderbroken stap; lukt het niet, dan de volgende sync
    await flush();
    if (igError) {
      // Instagram niet als klaar markeren: syncStartedAt blijft staan, zodat de volgende sync hervat.
      throw Object.assign(new Error(['instagram: ' + igError.message, ttNote].filter(Boolean).join(' ')), { code: igError.code });
    }
    if (ttNote) sync.lastError = ttNote;
    if (!sync.stop && doIg) { db.syncedAt = Date.now(); delete db.syncStartedAt; if (deep) db.deepAt = db.syncedAt; else if (igCollBack) db.deepAt = 0; }
    markDirty();
    const left = missingThumbs();
    toast(sync.stop
      ? `Sync gestopt na ${made} thumbnails. De volgende sync gaat verder.`
      : `${opts.only === 'tt' ? 'TikTok' : opts.only === 'ig' ? 'Instagram' : 'Sync'} klaar: ${added} nieuwe posts, ${made} thumbnails${left ? `, ${left} posts nog zonder` : ''}.`
        + (skipped.length ? ` Overgeslagen collectie${skipped.length > 1 ? 's' : ''}: ${skipped.join(', ')}.` : '') + (ttNote ? ' ' + ttNote : '')
        + (sync.ttPhotoNote ? ` (${sync.ttPhotoNote}.)` : '') + (sync.ttCollNote ? ` (${sync.ttCollNote})` : ''),
      skipped.length || ttNote || sync.ttPhotoNote || sync.ttCollNote ? 9000 : 3800);
  } catch (e) {
    sync.lastError = e.message;
    try { if (e.limit) throw e; await flush(); } catch (e2) {
      if (e2.message !== e.message) sync.lastError += ` (opslaan mislukte ook: ${e2.message})`;
      // Deze beelden staan niet op GitHub: niet als bewaard noemen, dan haalt de volgende sync ze opnieuw op.
      const clean = withoutPending(db).posts;
      for (const [c, p] of Object.entries(db.posts)) { p.thumb = clean[c].thumb; if (!clean[c].slides) delete p.slides; }
      pendingImgs.clear();
    }
    markDirty();
    toast('Sync gestopt: ' + sync.lastError, 9000);
  } finally {
    progress(null);
    times.finish(sync.lastError ? 'fout' : sync.stop ? 'gestopt' : 'klaar');
    sync.running = false; sync.stop = false;
    updateSyncUi();
    if (sync.lastError) setStatus('sync gestopt: ' + sync.lastError, 'err');
    showSynced(true);
    runColorAnalysis().then(runEmbedding);
  }
}

/* ---------- Eigen speler ----------
 * Met de extensie spelen we de video zelf af, met een tijdlijn. Zonder extensie: de Instagram-embed. */
let stageToken = 0, player = null;
const mediaCache = new Map();
async function getMedia(code) {
  const c = mediaCache.get(code);
  if (c && Date.now() - c.at < 20 * 60e3) return c.media;
  const { media } = await extCall('media', { code });
  mediaCache.set(code, { media, at: Date.now() });
  return media;
}
function setupStage(p) {
  const crop = $('#sCrop');
  destroyPlayer(); unmountEmbed(crop);
  delete crop.dataset.why; embedNote(p, '');
  crop.dataset.code = p.code;
  crop.className = 'crop big';
  crop.style.setProperty('--r', p.w && p.h ? p.w / p.h : (p.type === 'p' ? 0.8 : 9 / 16));
  crop.innerHTML = `<span class="ph">${esc(who(p))}</span>`;
  $('#sKeys').hidden = true;
  if (p.thumb) {
    const img = document.createElement('img');
    img.className = 'poster'; img.alt = '';
    const cached = thumbMem.get(p.thumb);
    if (cached) { img.src = cached; img.classList.add('in'); }
    crop.append(img);
    if (!cached) thumbUrl(p.thumb).then(u => { img.src = u; img.classList.add('in'); }).catch(() => img.remove());
  }
  const token = ++stageToken;
  // Bewaarde carousel-slides: TikTok-fotoposts altijd, Instagram zonder extensie (met extensie de live media,
  // dan spelen video-slides echt af).
  if (p.slides && p.slides.length > 1 && (p.src === 'tt' || !ext.ready)) {
    mountPlayer(crop, p, { items: p.slides.map(s => ({ tname: s.t, w: s.w, h: s.h, still: !!s.v })) }, 0);
    return;
  }
  if (p.src === 'yt' || p.src === 'tt') {
    mountPlayer(crop, p, { items: [{ frame: p.src, vid: p.vid, video: 'frame', w: p.w, h: p.h, dur: p.dur }] }, 0);
    return;
  }
  if (!ext.ready) {
    if (preview && location.protocol === 'http:' && (p.type === 'reel' || p.mt === 2)) {
      const video = '/__inspo/reel/' + encodeURIComponent(p.code);
      mountPlayer(crop, p, { items: [{ video, dur: p.dur, previewReel: true }] }, 0);
    } else {
      mountEmbed(crop, p, true);
      embedNote(p, 'de inspo-extensie is niet actief in deze browser of dit profiel', true);
    }
    return;
  }
  crop.classList.add('loading');
  getMedia(p.code).then((m) => {
    if (token !== stageToken) return;
    if (applyMeta(p, m)) markDirty();
    // Soms krijgt de extensie voor een reel alleen de cover terug.
    if (m.items.length <= 1 && !m.items[0]?.video && (p.type === 'reel' || p.mt === 2)) {
      mediaCache.delete(p.code);
      crop.classList.remove('loading');
      embedNote(p, 'instagram gaf geen video terug');
      return mountEmbed(crop, p, true);
    }
    mountPlayer(crop, p, m, 0);
  }).catch((e) => {
    if (token !== stageToken) return;
    crop.classList.remove('loading');
    if (e.code === 'gone') { crop.querySelector('.poster')?.remove(); markGone(crop, p); return; }
    // Thumbnail laten staan; de embed probeert het nog. Lukt die ook niet, dan de echte reden in beeld
    // (eerst stond er "niet meer beschikbaar", ook als de post er gewoon nog was; 11 dec 2026).
    crop.dataset.why = whyNoVideo(e);
    embedNote(p, crop.dataset.why);
    mountEmbed(crop, p, true);
    if (e.code === 'login' || e.code === 'rate') toast(e.message);
  });
}

function mountPlayer(crop, p, m, idx) {
  destroyPlayer();
  const it = m.items[idx] || m.items[0];
  crop.classList.remove('loading');
  if (it.w && it.h) crop.style.setProperty('--r', it.w / it.h);
  const wrap = document.createElement('div');
  wrap.className = 'vp' + (it.frame ? ' frame' : '');
  if (it.video) {
    wrap.innerHTML = `${it.frame ? '<div class="vp-host"></div><div class="vp-shield"></div>' : '<video autoplay playsinline loop preload="auto"></video>'}
      <div class="vp-ui">
        <div class="vp-row">
          <button class="vp-b" data-act="play"></button>
          <span class="vp-t vp-cur">0:00</span>
          <span class="vp-gap"></span>
          <button class="vp-b vp-loop" data-act="loop" title="Lus tussen in- en uitpunt (p)" hidden>lus</button>
          <button class="vp-b vp-gifb" data-act="gif" title="Gif van het stuk tussen in- en uitpunt (g)" hidden>gif</button>
          <button class="vp-b" data-act="rate" title="Snelheid (- en =)"${it.frame === 'tt' ? ' hidden' : ''}>1×</button>
          <button class="vp-b" data-act="mute"></button>
          <span class="vp-t vp-left"></span>
        </div>
        <div class="vp-bar" aria-label="Tijdlijn"><i class="vp-track"></i><i class="vp-buf"></i><i class="vp-range"></i><i class="vp-fill"></i><b class="vp-mk vp-in"></b><b class="vp-mk vp-out"></b><span class="vp-tip"></span></div>
      </div>
      <div class="vp-gifmenu" hidden></div>`;
  } else {
    wrap.innerHTML = `<img class="full" alt="">`;
  }
  const n = m.items.length;
  if (n > 1) {
    wrap.insertAdjacentHTML('beforeend', `
      <div class="vp-dots">${m.items.map((_, k) =>
        `<button data-k="${k}" class="${k === idx ? 'on' : ''}" aria-label="Slide ${k + 1} van ${n}"></button>`).join('')}</div>
      <span class="vp-count">${idx + 1}/${n}</span>
      ${idx > 0 ? '<button class="vp-side prev" data-slide="-1" aria-label="Vorige slide (pijl omhoog)"><span>‹</span></button>' : ''}
      ${idx < n - 1 ? '<button class="vp-side next" data-slide="1" aria-label="Volgende slide (pijl omlaag)"><span>›</span></button>' : ''}`);
  }
  crop.append(wrap);
  // Ingesloten speler (YouTube/TikTok): de thumbnail blijft boven het zwarte kader tot het beeld echt speelt.
  if (it.frame) { const po = crop.querySelector('.poster'); if (po) wrap.querySelector('.vp-host').after(po); }

  // Naar een slide springen; buren alvast laden zodat wisselen direct gaat.
  const go = (k) => {
    if (k < 0 || k >= n || k === idx) return false;
    mountPlayer(crop, p, m, k);
    return true;
  };
  const slide = (d) => go(idx + d);
  for (const k of [idx + 1, idx - 1, idx + 2]) {
    const nb = m.items[k];
    if (nb && nb.tname) thumbUrl(nb.tname).catch(() => {});
    else if (nb && !nb.video && nb.image) { const pre = new Image(); pre.referrerPolicy = 'no-referrer'; pre.src = nb.image; }
  }
  wrap.addEventListener('click', (e) => {
    const dot = e.target.closest('[data-k]');
    const side = e.target.closest('[data-slide]');
    if (dot) { e.stopPropagation(); go(+dot.dataset.k); }
    else if (side) { e.stopPropagation(); slide(+side.dataset.slide); }
  });
  // Vegen op touchscreens
  let sx = null, sy = null;
  wrap.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse' && !e.target.closest('.vp-bar')) { sx = e.clientX; sy = e.clientY; } });
  wrap.addEventListener('pointerup', (e) => {
    if (sx == null) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    sx = sy = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) slide(dx < 0 ? 1 : -1);
  });
  setKeysHint(!!it.video, n);

  if (!it.video) {
    const img = wrap.querySelector('img');
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('load', () => crop.querySelector('.poster')?.remove(), { once: true });
    if (it.tname) {
      // Bewaarde slide (versleuteld in de repo of uit de lokale cache).
      const u = thumbMem.get(it.tname);
      if (u) img.src = u;
      else thumbUrl(it.tname).then((x) => { if (player && player.wrap === wrap) img.src = x; }).catch(() => {});
      if (it.still) wrap.insertAdjacentHTML('beforeend', `<a class="vp-still" href="${esc(postUrl(p))}" target="_blank" rel="noopener">video, speel af in ${SRC_NAME[srcOf(p)]}</a>`);
    } else img.src = it.image || it.thumb;
    player = { wrap, slide, go };
    return;
  }

  const v = it.frame ? new FrameMedia(it.frame, it.vid, wrap.querySelector('.vp-host')) : wrap.querySelector('video');
  player = { wrap, v, slide, go };
  // De afmetingen van de Instagram-cover kunnen afwijken van de videostream.
  if (!it.frame) {
    v.addEventListener('loadedmetadata', () => {
      if (player?.v === v && v.videoWidth && v.videoHeight) {
        crop.style.setProperty('--r', v.videoWidth / v.videoHeight);
      }
    });
  }
  wrap.querySelector('.vp-shield')?.addEventListener('click', togglePlay);
  // Reageert de TikTok-speler niet (bijv. door zijn cookiemelding), dan mag je direct in het kader klikken.
  if (it.frame === 'tt') setTimeout(() => { if (player && player.v === v && !v.ready) wrap.classList.add('native'); }, 5000);
  if (it.frame) v.addEventListener('loadedmetadata', () => { if (!p.dur && v.duration > 0) { p.dur = Math.round(v.duration); markDirty(); } });
  const ui = {
    cur: $('.vp-cur', wrap), left: $('.vp-left', wrap), fill: $('.vp-fill', wrap), buf: $('.vp-buf', wrap),
    bar: $('.vp-bar', wrap), tip: $('.vp-tip', wrap),
    play: $('[data-act=play]', wrap), mute: $('[data-act=mute]', wrap), rate: $('[data-act=rate]', wrap),
    loop: $('[data-act=loop]', wrap), range: $('.vp-range', wrap), mkIn: $('.vp-in', wrap), mkOut: $('.vp-out', wrap),
  };
  const fmt = (t) => { t = Math.max(0, t || 0); return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`; };
  const dur = () => (isFinite(v.duration) && v.duration) || it.dur || 0;
  // In/uit-punten en lus, zoals in een montageprogramma. Per post en slide bewaard zolang de pagina open is.
  const ioKey = p.code + '#' + idx;
  const io = loopMem.get(ioKey) || { i: null, o: null, on: false };
  loopMem.set(ioKey, io);
  const span = () => {
    const d = dur(), lo = io.i ?? 0, hi = io.o ?? d;
    return hi > lo ? [lo, hi] : [0, d];
  };
  const paintIo = () => {
    const d = dur(), has = io.i != null || io.o != null;
    ui.loop.hidden = !has;
    ui.loop.classList.toggle('on', has && io.on);
    ui.loop.textContent = io.on && has ? 'lus aan' : 'lus';
    const pos = (t) => d ? Math.min(100, t / d * 100) + '%' : '0%';
    ui.mkIn.hidden = io.i == null; ui.mkOut.hidden = io.o == null;
    if (io.i != null) ui.mkIn.style.left = pos(io.i);
    if (io.o != null) ui.mkOut.style.left = pos(io.o);
    ui.range.hidden = !has || !d;
    if (has && d) { const [lo, hi] = span(); ui.range.style.left = pos(lo); ui.range.style.width = ((hi - lo) / d * 100) + '%'; }
    wrap.classList.toggle('looping', has && io.on);
    if (player?.gif && !player.gif.wrap.querySelector('.vp-gifmenu').hidden) player.gif.openMenu();   // bereik in het gif-menu bijwerken
  };
  // Tijdens afspelen: voorbij het uitpunt (of het einde) terug naar het inpunt.
  const keepInLoop = () => {
    if (!io.on || (io.i == null && io.o == null)) return;
    const [lo, hi] = span();
    if (v.currentTime >= hi - 0.02 || v.currentTime < lo - 0.25) v.currentTime = lo;
  };
  const setIo = (k) => {
    const t = v.currentTime;
    io[k] = t;
    if (io.i != null && io.o != null && io.o <= io.i) io[k === 'i' ? 'o' : 'i'] = null;   // uit vóór in: de andere vervalt
    io.on = true;
    paintIo();
    toast(`${k === 'i' ? 'inpunt' : 'uitpunt'} ${fmtTc(t)}`, 1200);
  };
  player.io = {
    set: setIo,
    toggle: () => { if (io.i == null && io.o == null) { toast('Zet eerst een in- of uitpunt (i of o).', 1800); return; } io.on = !io.on; paintIo(); if (io.on && !v.paused) keepInLoop(); toast(io.on ? 'lus aan' : 'lus uit', 1000); },
    clear: () => { io.i = io.o = null; io.on = false; paintIo(); toast('in- en uitpunt gewist', 1200); },
    jump: (k) => { if (io[k] != null) { v.currentTime = io[k]; paint(); } },
    state: io,
  };
  // GIF-export (blok "GIF-export"): knop alleen waar het kan (desktop; YouTube/TikTok alleen met tabbladopname).
  const gm = $('.vp-gifmenu', wrap), gifBtn = $('[data-act=gif]', wrap);
  player.gif = {
    route: gifRoute(it), p, it, v, wrap, crop, io, span,
    openMenu() { gm.innerHTML = gifMenuHtml(player.gif); gm.hidden = false; gifBtn.classList.add('on'); },
    closeMenu() { gm.hidden = true; gifBtn.classList.remove('on'); },
  };
  gifBtn.hidden = !player.gif.route;
  gm.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.act === 'gifgo') { exportGif(); return; }
    const o = gifOpts();
    if (b.dataset.gfps) o.fps = +b.dataset.gfps;
    if (b.dataset.gw) o.w = +b.dataset.gw;
    store.set('gif', o);
    player.gif.openMenu();
  });
  const paint = () => {
    const d = dur();
    ui.cur.textContent = fmt(v.currentTime);
    ui.left.textContent = '−' + fmt(d - v.currentTime);
    ui.fill.style.transform = `scaleX(${d ? Math.min(1, v.currentTime / d) : 0})`;
    if (v.buffered.length && d) ui.buf.style.transform = `scaleX(${Math.min(1, v.buffered.end(v.buffered.length - 1) / d)})`;
  };
  const syncUi = () => {
    ui.play.textContent = v.paused ? 'speel' : 'pauze';
    ui.mute.textContent = v.muted ? 'geluid aan' : 'geluid uit';
    wrap.classList.toggle('paused', v.paused);
  };
  let raf = 0;
  const loop = () => { keepInLoop(); paint(); raf = requestAnimationFrame(loop); };
  player.stop = () => { cancelAnimationFrame(raf); player.stopRev?.(); };
  v.addEventListener('play', () => { syncUi(); cancelAnimationFrame(raf); loop(); });
  v.addEventListener('loadedmetadata', paintIo);
  v.addEventListener('pause', () => { syncUi(); cancelAnimationFrame(raf); paint(); });
  v.addEventListener('volumechange', syncUi);
  for (const ev of ['loadedmetadata', 'progress', 'seeked']) v.addEventListener(ev, paint);
  v.addEventListener('playing', () => crop.querySelector('.poster')?.remove(), { once: true });
  v.addEventListener('error', () => {
    if (!player || player.v !== v) return;
    destroyPlayer();
    if (it.frame) { frameBlocked(crop, p, v.errorCode); return; }
    $('#sKeys').hidden = true;
    mediaCache.delete(p.code);
    embedNote(p, 'de video laden lukte niet');
    mountEmbed(crop, p, true);
    toast('De video laden lukte niet. Je ziet nu de Instagram-embed.');
  }, { once: true });

  v.addEventListener('click', togglePlay);
  wrap.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act !== 'gif') player.gif?.closeMenu();
    if (act === 'play') togglePlay();
    else if (act === 'mute') { v.muted = !v.muted; rememberSound(v.muted); }
    else if (act === 'loop') player.io.toggle();
    else if (act === 'gif') gm.hidden ? player.gif.openMenu() : player.gif.closeMenu();
    else if (act === 'rate') {
      const rates = [1, 0.5, 0.25, 2];
      setRate(rates[(rates.indexOf(v.playbackRate) + 1) % rates.length]);
    }
  });
  const setRate = (r) => { v.playbackRate = r; ui.rate.textContent = String(r).replace('.', ',') + '×'; };
  player.setRate = setRate;
  // JKL zoals in een montageprogramma: l vooruit (nog eens = 2×, 4×, 8×), j achteruit (idem), k pauze/afspelen.
  // Achteruit kan een <video> niet zelf: we zoeken stap voor stap terug. YouTube kan hooguit 2×, TikTok alleen 1×.
  const SPEEDS = [1, 2, 4, 8];
  const maxRate = it.frame === 'yt' ? 2 : it.frame === 'tt' ? 1 : 8;
  const sp = (r) => String(r).replace('.', ',') + '×';
  let rev = 0, revRaf = 0, revLast = 0, revSeek = 0, revT = 0;
  const stopRev = () => {
    if (!rev) return false;
    rev = 0; cancelAnimationFrame(revRaf); wrap.classList.remove('rev'); setRate(v.playbackRate);
    return true;
  };
  const revTick = (now) => {
    if (!rev) return;
    revT -= Math.min(0.25, (now - revLast) / 1000) * rev; revLast = now;
    const has = io.on && (io.i != null || io.o != null);
    const [lo, hi] = span();
    if (has && revT <= lo) revT = hi;
    if (revT <= 0) { revT = 0; v.currentTime = 0; paint(); stopRev(); return; }
    // Niet sneller zoeken dan de speler bijhoudt (ingesloten spelers: hooguit ±8 keer per seconde).
    if (!v.seeking && now - revSeek > (it.frame ? 120 : 30)) { revSeek = now; v.currentTime = revT; paint(); }
    revRaf = requestAnimationFrame(revTick);
  };
  player.stopRev = stopRev;
  player.reversing = () => rev > 0;
  player.shuttle = (dir) => {
    if (dir > 0) {
      if (stopRev() || v.paused) { setRate(1); v.play().catch(() => {}); toast('▶ 1×', 700); return; }
      const next = SPEEDS.find(x => x > v.playbackRate);
      if (!next || next > maxRate) { toast(maxRate === 1 ? 'TikTok kan niet sneller afspelen.' : `Sneller dan ${sp(maxRate)} kan hier niet.`, 1500); return; }
      setRate(next); toast('▶ ' + sp(next), 700);
      return;
    }
    if (rev) {
      const next = SPEEDS.find(x => x > rev);
      if (!next) return;
      rev = next;
    } else {
      v.pause(); rev = 1; revT = v.currentTime; revLast = performance.now(); revSeek = 0;
      wrap.classList.add('rev');
      revRaf = requestAnimationFrame(revTick);
    }
    ui.rate.textContent = '◀ ' + sp(rev);
    toast('◀ ' + sp(rev), 700);
  };
  // Snelheid in stappen (- en =); TikTok kent geen snelheid.
  player.rate = (d) => {
    if (it.frame === 'tt') { toast('TikTok kan niet langzamer afspelen.', 1800); return; }
    const steps = [0.25, 0.5, 1, 2];
    let k = steps.indexOf(v.playbackRate);
    if (k < 0) k = 2;
    const r = steps[Math.max(0, Math.min(steps.length - 1, k + d))];
    setRate(r);
    toast(String(r).replace('.', ',') + '×', 900);
  };
  paintIo();

  const frac = (x) => { const r = ui.bar.getBoundingClientRect(); return Math.min(1, Math.max(0, (x - r.left) / r.width)); };
  const seek = (x) => { const d = dur(); if (d) { v.currentTime = frac(x) * d; paint(); } };
  ui.bar.addEventListener('pointerdown', (e) => { player.stopRev?.(); ui.bar.setPointerCapture(e.pointerId); wrap.classList.add('scrub'); seek(e.clientX); });
  ui.bar.addEventListener('pointermove', (e) => {
    const f = frac(e.clientX);
    ui.tip.textContent = fmt(f * dur());
    ui.tip.style.left = (f * 100) + '%';
    if (ui.bar.hasPointerCapture(e.pointerId)) seek(e.clientX);
  });
  const endScrub = (e) => { if (ui.bar.hasPointerCapture(e.pointerId)) ui.bar.releasePointerCapture(e.pointerId); wrap.classList.remove('scrub'); };
  ui.bar.addEventListener('pointerup', endScrub);
  ui.bar.addEventListener('pointercancel', endScrub);

  let idle = 0;
  const wake = () => {
    wrap.classList.remove('idle');
    clearTimeout(idle);
    idle = setTimeout(() => { if (!v.paused && !wrap.classList.contains('scrub')) wrap.classList.add('idle'); }, 1800);
  };
  player.wake = wake;
  wrap.addEventListener('pointermove', wake);
  wake();

  // Desktop: keuze bewaard in insp.muted. Mobiel: gedempt tot je in deze sessie geluid aanzet, dan houden
  // volgende video's het geluid. Blokkeert de browser afspelen met geluid, dan gedempt verder (automuted).
  v.muted = isMobile() ? !mobileSound : store.get('muted', false);
  v.addEventListener('automuted', () => { if (isMobile()) mobileSound = false; });
  if (!it.frame) v.defaultMuted = v.muted;
  v.src = it.video;
  syncUi();
  v.play().catch(async err => {
    // Tijdens een wissel of handmatige pauze mag een oude play() niet opnieuw starten.
    if (player?.v !== v || err.name !== 'NotAllowedError') return;
    if (!v.muted) {
      v.defaultMuted = v.muted = true;
      if (isMobile()) mobileSound = false;
      try { await v.play(); return; } catch (retry) {
        if (player?.v !== v || retry.name !== 'NotAllowedError') return;
      }
    }
    // Ook stil afspelen geweigerd (bijvoorbeeld energiebesparing).
    if (!v.paused) return;
    const start = document.createElement('button');
    start.className = 'vp-start';
    start.textContent = '▶ afspelen';
    start.onclick = togglePlay;
    wrap.append(start);
    v.addEventListener('playing', () => start.remove(), { once: true });
    syncUi();
  });
}
// In/uit-punten per post en slide (alleen zolang de pagina open is).
const loopMem = new Map();
const fmtTc = (t) => { t = Math.max(0, t || 0); const f = Math.floor((t % 1) * 30); return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}:${String(f).padStart(2, '0')}`; };
// Geluidskeuze: desktop bewaart hem, mobiel onthoudt hem alleen in deze sessie (autoplay met geluid vraagt een tik).
let mobileSound = false;
function rememberSound(muted) { if (isMobile()) mobileSound = !muted; else store.set('muted', muted); }
function setKeysHint(video, n) {
  const parts = [];
  if (n > 1) parts.push('pijl omhoog en omlaag vorige of volgende slide', `1 tot ${Math.min(n, 9)} direct naar een slide`);
  if (video) parts.push('k of spatie afspelen of pauze', 'l vooruit en j achteruit (nog eens = sneller)', '3 en 4 frame terug of vooruit', '1 en 2 tien frames terug of vooruit', 'm geluid',
    'i en o in- en uitpunt (shift springt erheen)', 'p lus aan of uit', 'x punten wissen', 'g gif van het stuk', '- en = langzamer of sneller');
  parts.push('pijl links en rechts vorige of volgende post');
  const el = $('#sKeys');
  el.textContent = parts.join(', ');
  el.hidden = false;
}
function slideKey(e) {
  if (!player || !player.slide) return false;
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { player.slide(e.key === 'ArrowDown' ? 1 : -1); return true; }
  if (/^[1-9]$/.test(e.key)) { player.go(+e.key - 1); return true; }
  return false;
}
function togglePlay() {
  const v = player && player.v;
  if (!v) return;
  if (player.stopRev?.()) return;   // achteruit afspelen: stoppen
  if (v.paused) {
    if (v.playbackRate > 1 && player.setRate) player.setRate(1);   // na snel vooruit weer gewoon afspelen
    v.play().catch(() => {});
  } else v.pause();
}
function destroyPlayer() {
  if (!player) return;
  if (player.v) {
    player.stop?.();
    player.v.pause();
    player.v.removeAttribute('src');
    player.v.load();
  }
  player.wrap.remove();
  player = null;
}
function playerKey(e) {
  const v = player && player.v;
  if (!v) return false;
  const k = e.key.toLowerCase();
  if (k === ' ' || k === 'k') togglePlay();
  else if (k === 'j' && player.shuttle) player.shuttle(-1);
  else if (k === 'l' && player.shuttle) player.shuttle(1);
  else if (k === '3' || k === ',') { player.stopRev?.(); v.pause(); v.currentTime = Math.max(0, v.currentTime - 1 / 30); }
  else if (k === '4' || k === '.') { player.stopRev?.(); v.pause(); v.currentTime = v.currentTime + 1 / 30; }
  else if (k === '1') { player.stopRev?.(); v.pause(); v.currentTime = Math.max(0, v.currentTime - 10 / 30); }
  else if (k === '2') { player.stopRev?.(); v.pause(); v.currentTime = v.currentTime + 10 / 30; }
  else if (k === 'm') { v.muted = !v.muted; rememberSound(v.muted); }
  else if (k === 'i' && player.io) e.shiftKey ? player.io.jump('i') : player.io.set('i');
  else if (k === 'o' && player.io) e.shiftKey ? player.io.jump('o') : player.io.set('o');
  else if (k === 'p' && player.io) player.io.toggle();
  else if (k === 'x' && player.io) player.io.clear();
  else if ((k === '-' || k === '_') && player.rate) player.rate(-1);
  else if ((k === '=' || k === '+') && player.rate) player.rate(1);
  else if (k === 'g' && !e.metaKey && !e.ctrlKey && player.gif) exportGif();
  else return false;
  e.preventDefault();
  player.wake?.();
  return true;
}

/* ---------- GIF-export ----------
 * Knop "gif" in de speler (of toets g): het stuk tussen in- en uitpunt als GIF, om in Google Presentaties te zetten of
 * in Google Chat te sturen (daar speelt een GIF vanzelf af, een video niet). Gebouwd 16 dec 2026. Eén knop, twee routes:
 * - Instagram (eigen <video>): de CDN geeft geen CORS, dus de pixels zijn niet leesbaar. De extensie haalt het bestand
 *   op (`bytes`, zoals de thumbnails), daarna zoeken we frame voor frame. Exact en sneller dan realtime.
 * - YouTube/TikTok (iframe van een ander domein, pixels nooit leesbaar): Chrome neemt dit tabblad op (getDisplayMedia,
 *   één keer toestemming per export), bijgesneden tot de speler (Region Capture, cropTo), terwijl het stuk één keer
 *   in realtime afspeelt. Alleen desktop-Chrome.
 * Coderen met gifenc: één palet voor alle frames uit een steekproef van 8 frames (geen flikkerende kleuren, kleiner). */
const GIFENC = 'https://cdn.jsdelivr.net/npm/gifenc@1.0.3/+esm';
const GIF_MAX = 20;                        // seconden
const GIF_MEM = 450e6;                     // bytes aan losse frames bij tabbladopname (die kunnen niet gestreamd worden)
const GIF_FPS = [12, 15, 24], GIF_W = [320, 480, 640];
// Aanloop bij tabbladopname: YouTube toont na elke start of sprong ±4,5 s zijn titel, knoppen en "More videos" over het
// beeld (17 dec 2026 gemeten in de pane). Dus starten we 6 s vóór het inpunt en nemen pas op vanaf het inpunt, zonder sprong.
const GIF_PREROLL = 6;
const gifState = { busy: false, lib: null };
const gifOpts = () => ({ fps: 15, w: 480, ...store.get('gif', {}) });
const canTabCapture = () => !!navigator.mediaDevices?.getDisplayMedia && typeof CropTarget !== 'undefined';
function gifRoute(it) {
  if (isMobile() || !it.video) return null;
  if (it.frame || it.previewReel) return canTabCapture() ? 'tab' : null;
  return 'file';
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function gifRange(g) {
  let [lo, hi] = g.span();
  if (!(hi > lo)) return { err: 'Zet eerst een in- en uitpunt (i en o).' };
  if (hi - lo > GIF_MAX) {
    if (g.io.i == null && g.io.o == null) return { err: `Zet eerst een in- en uitpunt (i en o); een gif is hooguit ${GIF_MAX} seconden.` };
    hi = lo + GIF_MAX;
    return { lo, hi, cut: true };
  }
  return { lo, hi };
}
function gifName(p, lo, hi) {
  const t = (s) => fmtTc(s).replace(/:/g, '.');
  const base = `${who(p)}-${p.code}`.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${base}_${t(lo)}-${t(hi)}.gif`;
}
function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const gifSize = (W, vw, vh) => { const w = Math.max(2, Math.min(W, vw) & ~1); return [w, Math.max(2, Math.round(w * vh / vw / 2) * 2)]; };

async function exportGif(opts = gifOpts()) {
  const g = player && player.gif;
  if (!g) return;
  if (gifState.busy) { toast('Er loopt al een gif-export.', 1500); return; }
  if (!g.route) { toast('Een gif maken kan hier niet (alleen op de desktop, en YouTube/TikTok alleen in Chrome).', 3000); return; }
  const r = gifRange(g);
  if (r.err) { toast(r.err, 3000); return; }
  const { lo, hi } = r;
  gifState.busy = true; g.wrap.classList.add('gifbusy'); g.closeMenu?.();
  let src = null;
  try {
    progress(-1, 'gif: voorbereiden');
    // Tabbladopname eerst: Chrome vraagt alleen toestemming direct na een klik of toets.
    if (g.route === 'tab') src = await gifTabFrames(g, lo, hi, opts.fps, opts.w);
    const lib = gifState.lib || (gifState.lib = await import(GIFENC).catch((e) => { throw new Error('gif-bibliotheek laden lukte niet (' + e.message + ')'); }));
    if (g.route === 'file') src = await gifFileFrames(g, lo, hi, opts.fps, opts.w);
    const bytes = await gifEncode(lib, src);
    const name = gifName(g.p, lo, hi);
    downloadBlob(new Blob([bytes], { type: 'image/gif' }), name);
    progress(1, 'gif klaar');
    const mb = bytes.length / 1e6;
    const size = mb < 1 ? Math.max(1, Math.round(bytes.length / 1e3)) + ' KB' : mb.toFixed(1).replace('.', ',') + ' MB';
    toast(`gif klaar: ${size}, ${src.n} frames${r.cut || src.cut ? ', ingekort' : ''}.` +
      (mb > 10 ? ' Te groot? Kies 320 px of 12 fps.' : '') +
      (src.early ? ' Het inpunt ligt vlak na de start, dus de YouTube-balk kan in het begin zichtbaar zijn.' : ''), src.early ? 8000 : 5000);
    gifState.last = { name, size: bytes.length, n: src.n, W: src.W, H: src.H };
  } catch (e) {
    progress(null);
    if (e.name === 'NotAllowedError' || e.name === 'AbortError') toast('Opnemen niet toegestaan; er is geen gif gemaakt.', 3000);
    else toast('gif mislukt: ' + e.message, 6000);
    gifState.last = { error: e.message };
  } finally {
    src?.close?.();
    gifState.busy = false; g.wrap.classList.remove('gifbusy');
  }
}

// Route 1: een videobestand dat we zelf mogen lezen. Elke frame apart opzoeken: exact, en sneller dan afspelen.
async function gifFileFrames(g, lo, hi, fps, maxW) {
  const url = g.it.video;
  let blob;
  if (/^(blob|data):/.test(url) || new URL(url, location.href).origin === location.origin) blob = await (await fetch(url)).blob();
  else {
    progress(-1, 'gif: video ophalen');
    const { b64, mime } = await extCall('bytes', { url }, 180000);
    const s = atob(b64), b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    blob = new Blob([b], { type: /^video\//.test(mime || '') ? mime : 'video/mp4' });
  }
  const objUrl = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = objUrl;
  await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('de video is niet te lezen')); });
  const [W, H] = gifSize(maxW, v.videoWidth, v.videoHeight);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const n = Math.max(1, Math.round((hi - lo) * fps));
  const seekTo = (t) => new Promise((res) => {
    const done = () => { clearTimeout(to); res(); };
    const to = setTimeout(done, 4000);
    v.addEventListener('seeked', done, { once: true });
    v.currentTime = t;
  });
  const end = isFinite(v.duration) ? v.duration - 0.001 : Infinity;
  return {
    n, W, H, times: Array.from({ length: n + 1 }, (_, k) => k / fps),
    async get(k) { await seekTo(Math.min(lo + k / fps + 0.001, end)); ctx.drawImage(v, 0, 0, W, H); return ctx.getImageData(0, 0, W, H).data; },
    close() { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(objUrl); },
  };
}

// Route 2: dit tabblad opnemen, bijgesneden tot de speler, terwijl het stuk één keer in realtime afspeelt.
async function gifTabFrames(g, lo, hi, fps, maxW) {
  const v = g.v;
  player.stopRev?.(); v.pause();
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: { ideal: 30 }, cursor: 'never' }, audio: false,
    preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude',
  });
  const track = stream.getVideoTracks()[0];
  const sv = document.createElement('video');
  sv.muted = true; sv.playsInline = true;
  const frames = [], times = [];
  const loopWas = g.io.on, rateWas = v.playbackRate;
  let W = 0, H = 0, maxN = Infinity, ctx = null, cut = false, short = false;
  try {
    const surf = track.getSettings().displaySurface;
    if (surf && surf !== 'browser') throw new Error('kies „dit tabblad” om op te nemen');
    await track.cropTo(await CropTarget.fromElement(g.crop));
    document.body.classList.add('gif-rec');
    sv.srcObject = stream;
    await sv.play();
    g.io.on = false;                         // de lus niet laten terugspringen tijdens het opnemen
    player.setRate?.(1);
    const pre = Math.max(0, lo - GIF_PREROLL);
    short = lo - pre < GIF_PREROLL - 0.05;
    v.currentTime = pre;
    await sleep(700);                        // ingesloten spelers hebben even nodig om te zoeken; de bijsnijding ook
    // YouTube meldt zijn tijd met vertraging: een oud bericht kan de sprong overschrijven. Dan nog één keer.
    if (Math.abs(v.currentTime - pre) > 1) { v.currentTime = pre; await sleep(700); }
    progress(-1, lo > pre ? 'gif: aanloop' : 'gif: opnemen');
    v.play().catch(() => {});
    const t1 = performance.now(), need = (lo - pre) * 1000 - 250;
    // Pas opnemen als de speler het inpunt meldt én de aanloop echt verstreken is (een verouderde tijd telt niet).
    while (v.paused || v.currentTime < lo || performance.now() - t1 < need) {
      if (performance.now() - t1 > (lo - pre + 8) * 1000) throw new Error('de speler start niet');
      await sleep(15);
    }
    progress(0, 'gif: opnemen');
    const t0 = performance.now(), len = Math.max(0.05, hi - v.currentTime);
    await new Promise((res) => {
      const tick = () => {
        const el = (performance.now() - t0) / 1000;
        if (el >= len || v.currentTime >= hi) return res();
        if (frames.length >= maxN) { cut = true; return res(); }
        if (el >= frames.length / fps && sv.videoWidth) {
          if (!ctx) {
            [W, H] = gifSize(maxW, sv.videoWidth, sv.videoHeight);
            const c = document.createElement('canvas'); c.width = W; c.height = H;
            ctx = c.getContext('2d', { willReadFrequently: true });
            maxN = Math.max(1, Math.floor(GIF_MEM / (W * H * 4)));
          }
          ctx.drawImage(sv, 0, 0, W, H);
          frames.push(ctx.getImageData(0, 0, W, H).data);
          times.push(el);
          progress(el / len);
        }
        requestAnimationFrame(tick);
      };
      tick();
    });
    times.push((performance.now() - t0) / 1000);
    v.pause();
  } finally {
    track.stop(); sv.srcObject = null;
    document.body.classList.remove('gif-rec');
    g.io.on = loopWas; player?.setRate?.(rateWas);
  }
  if (!frames.length) throw new Error('er is geen beeld opgenomen');
  // Zwarte balken eraf (en daarmee TikToks kop en tellers, die erin staan).
  const [x0, y0, x1, y1] = gifContentBox(frames, W, H);
  if (x1 - x0 < W || y1 - y0 < H) {
    const w = x1 - x0, h = y1 - y0;
    for (let k = 0; k < frames.length; k++) {
      const d = frames[k], o = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) o.set(d.subarray(((y0 + y) * W + x0) * 4, ((y0 + y) * W + x1) * 4), y * w * 4);
      frames[k] = o;
    }
    W = w; H = h;
  }
  const t0 = times[0];
  return { n: frames.length, W, H, cut, early: short && g.it.frame === 'yt', times: times.map(t => t - t0), get: async (k) => frames[k], close() { frames.length = 0; } };
}

// Beeld binnen zwarte balken (staande TikTok met een liggende video): van het midden naar buiten tot de eerste rij of
// kolom die in alle steekproef-frames donker is. Kop en tellers van TikTok staan in die balken en vallen zo weg. Alleen
// als de balken aan beide kanten ongeveer even dik zijn; anders is het een donkere scène en blijft alles staan.
function gifContentBox(frames, W, H) {
  const m = Math.min(6, frames.length);
  const pick = Array.from({ length: m }, (_, k) => frames[Math.floor(k * frames.length / m)]);
  const dk = (d, i) => d[i] < 28 && d[i + 1] < 28 && d[i + 2] < 28;
  const line = (n, at) => pick.every(d => { let k = 0, c = 0; for (let j = 0; j < n; j += 2, c++) k += dk(d, at(j) * 4); return k / c >= 0.92; });
  const span = (len, dark) => {
    let a = len >> 1, b = a;
    while (a > 0 && !dark(a - 1)) a--;
    while (b < len && !dark(b)) b++;
    const lo = a, hi = len - b;
    if (!lo && !hi) return [0, len];
    if (b - a < len * 0.3 || Math.min(lo, hi) < 0.6 * Math.max(lo, hi)) return [0, len];
    return [a + (a & 1), b - ((b - a - (a & 1)) & 1)];   // even maten
  };
  const [y0, y1] = span(H, (y) => line(W, (x) => y * W + x));
  const [x0, x1] = span(W, (x) => line(y1 - y0, (y) => (y0 + y) * W + x));
  return [x0, y0, x1, y1];
}

async function gifEncode({ GIFEncoder, quantize, applyPalette }, src) {
  const { n, W, H } = src, px = W * H;
  // Eén palet voor alles, uit een steekproef van hooguit 8 frames (elke derde pixel).
  const m = Math.min(8, n), pick = [...new Set(Array.from({ length: m }, (_, k) => Math.floor(k * n / m)))];
  const sample = new Uint8ClampedArray(pick.length * Math.ceil(px / 3) * 4);
  let o = 0;
  for (const k of pick) {
    const d = await src.get(k);
    for (let i = 0; i < px; i += 3) { const j = i * 4; sample[o++] = d[j]; sample[o++] = d[j + 1]; sample[o++] = d[j + 2]; sample[o++] = 255; }
  }
  const palette = quantize(sample.subarray(0, o), 256);
  const enc = GIFEncoder();
  let cs = 0;
  for (let k = 0; k < n; k++) {
    const d = await src.get(k);
    // Vertraging in honderdsten, opgeteld afgerond zodat de totale duur klopt; onder 2 maken browsers er 10 van.
    const next = Math.max(cs + 2, Math.round(src.times[k + 1] * 100));
    enc.writeFrame(applyPalette(d, palette), W, H, k === 0 ? { palette, delay: (next - cs) * 10, repeat: 0 } : { delay: (next - cs) * 10 });
    cs = next;
    progress((k + 1) / n, `gif: frame ${k + 1} van ${n}`);
    if (k % 4 === 3) await sleep(0);
  }
  enc.finish();
  return enc.bytes();
}

// Klein menu boven de knop: fps en breedte (bewaard in insp.gif), en de knop om te maken.
function gifMenuHtml(g) {
  const o = gifOpts(), r = gifRange(g);
  const opt = (k, vals, cur, unit) => vals.map(x => `<button type="button" data-g${k}="${x}" class="${x === cur ? 'on' : ''}">${x}${unit}</button>`).join('');
  return `<div class="gm-row"><span>fps</span>${opt('fps', GIF_FPS, o.fps, '')}</div>
    <div class="gm-row"><span>breedte</span>${opt('w', GIF_W, o.w, '')}</div>
    ${r.err ? `<p class="gm-note">${esc(r.err)}</p>` : `<button type="button" class="gm-go" data-act="gifgo">maak gif <span>${fmtTc(r.lo)} – ${fmtTc(r.hi)}${r.cut ? ' (ingekort)' : ''}</span></button>`}
    ${g.route === 'tab' ? '<p class="gm-note">Chrome vraagt of je dit tabblad deelt. Het stuk speelt daarna één keer af.</p>' : ''}`;
}

/* ---------- Zoekindex ----------
 * Per post één kleine-letterstring met alles waarop je kunt zoeken. Wordt leeggemaakt bij elke wijziging. */
let hayCache = new Map();
function invalidateHay() { hayCache = new Map(); }
function hayOf(p) {
  let h = hayCache.get(p.code);
  if (h == null) {
    const a = p.ai || {};
    h = [p.owner, p.caption, p.note, p.code, typeLabel[p.type], SRC_NAME[srcOf(p)], ...p.tags, ...p.collections, ...autoColls(p), ...(p.cl || []),
      p.audio && p.audio.artist, p.audio && p.audio.title, p.audio && p.audio.original ? 'original audio' : '',
      ...(a.f || []), ...(a.t || []), ...(a.m || []), ...(a.l || []), ...(a.s || [])]
      .filter(Boolean).join(' ').toLowerCase();
    hayCache.set(p.code, h);
  }
  return h;
}

/* ---------- Kleur ----------
 * Uit elke thumbnail: kleurnamen, toon (warm/koel/donker/licht/kleurrijk/accent/zwart-wit), een palet van maximaal
 * 5 duidelijk verschillende kleuren en een sorteersleutel (ck). Alles lokaal in de browser.
 * Versie 2 (9 dec 2026): rekent in OKLab/OKLCH (tinten zoals het oog ze ziet), weegt pixels op verzadiging (een felle
 * jas wint van een flauwe achtergrond), telt huid nauwelijks mee voor 'warm' en snijdt zwarte balken eraf. */
const COLOR_V = 2;
// Tintgrenzen in OKLCH-graden. Puur rood ligt op 29°, oranje rond 60°, geel 110°, groen 142°, cyaan 195°, blauw 264°.
const HUES = [['rood', 10, 45], ['oranje', 45, 80], ['geel', 80, 120], ['groen', 120, 175], ['cyaan', 175, 230],
  ['blauw', 230, 285], ['paars', 285, 330], ['roze', 330, 10]];
const SWATCH = {
  rood: '#d64a3b', oranje: '#e88a35', geel: '#e3c440', groen: '#5d9b55', cyaan: '#43aebc', blauw: '#3b67cf',
  paars: '#7953c4', roze: '#d867a5', zwart: '#000000', grijs: '#8a8a86', wit: '#f4f3ee',
};
const COLOR_ORDER = ['rood', 'oranje', 'geel', 'groen', 'cyaan', 'blauw', 'paars', 'roze', 'zwart', 'grijs', 'wit'];
const NEUTRALS = ['zwart', 'grijs', 'wit'];
const TONES = ['warm', 'koel', 'donker', 'licht', 'kleurrijk', 'accent', 'zwart-wit'];
function hueName(h) {
  for (const [n, a, b] of HUES) if (a > b ? (h >= a || h < b) : (h >= a && h < b)) return n;
  return 'rood';
}
const SRGB_LIN = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
function oklab(r, g, b) {
  const R = SRGB_LIN[r], G = SRGB_LIN[g], B = SRGB_LIN[b];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
// Rand van zwarte balken (letterbox/pillarbox). Alleen als beide kanten ongeveer even dik zijn: een donkere lucht
// bovenin is geen balk.
function trimBars(dark, len, across) {
  let a = 0, b = len;
  while (b - a > len * 0.3 && across(a) >= 0.95) a++;
  while (b - a > len * 0.3 && across(b - 1) >= 0.95) b--;
  const top = a, bot = len - b;
  if (!top || !bot || Math.min(top, bot) < 0.5 * Math.max(top, bot)) return [0, len];
  return [a, b];
}
function colorStats(rgba, W, H) {
  const N = W * H, Ls = new Float32Array(N), As = new Float32Array(N), Bs = new Float32Array(N);
  for (let i = 0; i < N; i++) [Ls[i], As[i], Bs[i]] = oklab(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  const dark = (i) => Ls[i] < 0.16 && Math.hypot(As[i], Bs[i]) < 0.03;
  const [y0, y1] = trimBars(dark, H, (y) => { let k = 0; for (let x = 0; x < W; x++) k += dark(y * W + x); return k / W; });
  const [x0, x1] = trimBars(dark, W, (x) => { let k = 0; for (let y = y0; y < y1; y++) k += dark(y * W + x); return k / (y1 - y0); });

  const share = {}, strong = {}, hueSum = {};
  const bins = new Map();
  let n = 0, sumL = 0, chromaW = 0, warmS = 0, coolS = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * W + x, L = Ls[i], a = As[i], b = Bs[i], C = Math.hypot(a, b);
    n++; sumL += L;
    let name;
    if (L < 0.25) name = 'zwart';
    else if (C < 0.03) name = L > 0.9 ? 'wit' : 'grijs';
    if (name) share[name] = (share[name] || 0) + 1;
    else {
      const h = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
      name = hueName(h);
      const w = Math.min(1, C / 0.12);
      share[name] = (share[name] || 0) + w;
      chromaW += w;
      // Huid (licht, gedempt oranje) telt nauwelijks mee: anders is elk beeld met een gezicht 'warm'.
      const skin = h >= 35 && h < 80 && C < 0.1 && L > 0.45 && L < 0.88;
      const warmth = name === 'rood' || name === 'oranje' ? 1 : name === 'geel' ? 0.8 : name === 'roze' ? 0.5 : 0;
      warmS += w * warmth * (skin ? 0.25 : 1);
      coolS += w * (name === 'cyaan' || name === 'blauw' ? 1 : name === 'paars' ? 0.5 : 0);
      if (C > 0.13) strong[name] = (strong[name] || 0) + 1;
      const hs = hueSum[name] || (hueSum[name] = [0, 0, 0, 0]);
      hs[0] += a * w; hs[1] += b * w; hs[2] += L * w; hs[3] += w;
    }
    const o = i * 4, key = (rgba[o] >> 5) << 6 | (rgba[o + 1] >> 5) << 3 | (rgba[o + 2] >> 5);
    const bb = bins.get(key) || [0, 0, 0, 0];
    bb[0]++; bb[1] += rgba[o]; bb[2] += rgba[o + 1]; bb[3] += rgba[o + 2];
    bins.set(key, bb);
  }
  const sh = (k) => (share[k] || 0) / n;
  const cl = COLOR_ORDER.filter(k => NEUTRALS.includes(k) ? sh(k) > 0.3 : sh(k) > 0.08);
  const tones = [];
  if (warmS / n > 0.2 && warmS > coolS * 2) tones.push('warm');
  if (coolS / n > 0.12 && coolS > warmS * 1.5) tones.push('koel');
  const meanL = sumL / n;
  if (meanL < 0.38) tones.push('donker');
  if (meanL > 0.75) tones.push('licht');
  if (HUES.filter(([k]) => sh(k) > 0.06).length >= 3) tones.push('kleurrijk');
  // Accent: een rustig beeld met één kleine, felle kleur (de rode jas).
  if (chromaW / n < 0.15) {
    const pop = HUES.map(([k]) => k).filter(k => (strong[k] || 0) / n >= 0.008);
    if (pop.length) { tones.push('accent'); for (const k of pop) if (!cl.includes(k)) cl.push(k); }
  }
  if (chromaW / n < 0.02 && !tones.includes('accent')) tones.push('zwart-wit');
  cl.sort((a, b) => COLOR_ORDER.indexOf(a) - COLOR_ORDER.indexOf(b));

  // Sorteersleutel: de sterkste tint [graden, L×100, C×1000]; zonder kleur [-1, L×100, 0].
  let best = null;
  for (const [k] of HUES) if (sh(k) > 0.03 && (!best || sh(k) > sh(best))) best = k;
  let ck;
  if (best) {
    const [sa, sb, sl, sw] = hueSum[best];
    ck = [Math.round((Math.atan2(sb, sa) * 180 / Math.PI + 360) % 360), Math.round(sl / sw * 100), Math.round(Math.hypot(sa, sb) / sw * 1000)];
  } else ck = [-1, Math.round(meanL * 100), 0];

  // Palet: veelvoorkomende kleuren, verzadigde iets voorgetrokken, onderling duidelijk verschillend (OKLab-afstand).
  const cand = [...bins.values()].filter(bb => bb[0] >= 2).map(bb => {
    const rgb = [bb[1] / bb[0], bb[2] / bb[0], bb[3] / bb[0]].map(Math.round);
    const lab = oklab(...rgb);
    return { rgb, lab, score: bb[0] * (0.5 + Math.min(1, Math.hypot(lab[1], lab[2]) / 0.12)) };
  }).sort((a, b) => b.score - a.score);
  const pal = [];
  for (const c of cand) {
    if (pal.every(p => Math.hypot(p.lab[0] - c.lab[0], p.lab[1] - c.lab[1], p.lab[2] - c.lab[2]) > 0.1)) pal.push(c);
    if (pal.length === 5) break;
  }
  return { cl: [...cl, ...tones], ck, pal: pal.map(c => '#' + c.rgb.map(x => x.toString(16).padStart(2, '0')).join('')) };
}
async function analyzeColor(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const W = 40, H = Math.max(24, Math.min(96, Math.round(W * (img.naturalHeight || 16) / (img.naturalWidth || 9))));
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, W, H);
  return colorStats(g.getImageData(0, 0, W, H).data, W, H);
}
// Sorteren op kleur: door het kleurenwiel vanaf rood, daarna de kleurloze posts van licht naar donker.
function colorKey(p) {
  const k = p.ck;
  if (!k) return 2000;
  if (k[0] < 0) return 1000 + (100 - k[1]);
  return (k[0] - 10 + 360) % 360;
}

const colorJob = { running: false };
async function runColorAnalysis() {
  if (colorJob.running || !state.db) return;
  const todo = Object.values(state.db.posts).filter(p => p.thumb && p.cv !== COLOR_V);
  if (!todo.length) return;
  colorJob.running = true;
  const total = todo.length;
  let done = 0, sinceSave = 0;
  const worker = async () => {
    while (todo.length) {
      const p = todo.shift();
      try {
        const r = await analyzeColor(await thumbUrl(p.thumb));
        p.cl = r.cl; p.pal = r.pal; p.ck = r.ck; p.cv = COLOR_V;
      } catch { /* thumbnail nu niet bereikbaar: volgende keer opnieuw */ }
      done++;
      if (!sync.running && !labeling.running) progress(done / total, `kleuren analyseren ${done} van ${total}`);
      if (++sinceSave >= 250) { sinceSave = 0; markDirty(); }
    }
  };
  try {
    await Promise.all([worker(), worker(), worker(), worker()]);
  } finally {
    colorJob.running = false;
    if (!sync.running && !labeling.running) progress(null);
    markDirty();
    renderFacetsOnly();
  }
}

/* ---------- Lijkt op: beeldmodel (CLIP) + kleur ----------
 * Een CLIP-model draait in de browser (Transformers.js, WebGPU of anders WASM) en maakt van elke thumbnail een
 * vingerafdruk van 512 getallen. Lijken twee vingerafdrukken op elkaar (cosinus), dan lijken de beelden op elkaar.
 * Het palet telt licht mee. Het tekstdeel van hetzelfde model maakt zoeken in (Engelse) woorden mogelijk.
 * Opslag: versleutelde pakketten in thumbs/ (zelfde sleutel als de thumbnails), int8 per post. Niet in data.enc:
 * dat zou ruim 1 MB groter worden, te veel voor localStorage. db.emb = {m, packs: [{n, t}], base}: een pakket ouder
 * dan `base` zit al in het samengevoegde pakket van dat moment. Het model downloaden (eenmalig, ±300 MB, daarna
 * in de cache van de browser) gebeurt alleen na inschakelen per browser (insp.clip); de pakketten lezen kan overal. */
const CLIP_LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
const CLIP_ID = 'Xenova/clip-vit-base-patch32';
const CLIP_M = 'clip-b32-fp16';   // ander model of andere precisie = alle vingerafdrukken opnieuw
const EMB_PACK = 200;             // posts per pakket (en per commit)
const EMB_MAX_PACKS = 20;         // daarboven worden de pakketten samengevoegd
const LIKE_N = 60;                // zoveel posts toont "meer zoals dit"
const vis = { T: null, proc: null, vision: null, tok: null, text: null, vecs: new Map(), loaded: false, loading: null, running: false, stop: false, tq: new Map() };
const clipOn = () => !!store.get('clip', false);
async function clipLib() { return vis.T || (vis.T = await import(CLIP_LIB)); }
async function clipModel(cls) {
  const T = await clipLib();
  const opts = { dtype: 'fp16', device: navigator.gpu ? 'webgpu' : 'wasm' };
  try { return await T[cls].from_pretrained(CLIP_ID, opts); }
  catch (e) { if (opts.device === 'wasm') throw e; return T[cls].from_pretrained(CLIP_ID, { ...opts, device: 'wasm' }); }
}
async function clipVision() {
  if (!vis.vision) {
    vis.proc = await (await clipLib()).AutoProcessor.from_pretrained(CLIP_ID);
    vis.vision = await clipModel('CLIPVisionModelWithProjection');
  }
  return vis.vision;
}
function clipQuant(f) {
  let mx = 0;
  for (const x of f) mx = Math.max(mx, Math.abs(x));
  return Int8Array.from(f, x => Math.round(x / (mx || 1) * 127));
}
function clipDeq(q) {
  let s = 0;
  for (const x of q) s += x * x;
  s = Math.sqrt(s) || 1;
  return Float32Array.from(q, x => x / s);
}
const clipCos = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const packName = () => [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
async function fetchEnc(name) {
  const local = await thumbCacheGet(name);
  if (local) return local;
  const c = gh() || DEFAULT_GH;
  const branch = c.branch || 'main';
  let r = await fetch(preview && location.protocol !== 'file:' ? `thumbs/${name}.bin` : `https://raw.githubusercontent.com/${c.owner}/${c.repo}/${branch}/thumbs/${name}.bin`);
  if (!r.ok && ghOk()) r = await fetch(`${ghUrl(c, `thumbs/${name}.bin`)}?ref=${encodeURIComponent(branch)}`, { headers: ghHeaders(c, 'application/vnd.github.raw+json') });
  if (!r.ok) { const e = new Error('pakket ' + r.status); e.status = r.status; throw e; }
  const enc = await r.arrayBuffer();
  thumbCachePut(name, enc);
  return enc;
}
// Alle pakketten lezen (uit de cache van de browser waar dat kan). Geen model nodig.
function clipLoad() {
  if (vis.loaded) return Promise.resolve();
  if (vis.loading) return vis.loading;
  vis.loading = (async () => {
    const e = state.db && state.db.emb;
    if (e && e.m === CLIP_M) {
      const gone = new Set();
      await Promise.all(e.packs.map(async (pk) => {
        try {
          const obj = JSON.parse(td.decode(await decThumb(await fetchEnc(pk.n))));
          if (obj.m !== CLIP_M) return;
          for (const [code, b] of Object.entries(obj.e)) if (!vis.vecs.has(code)) vis.vecs.set(code, clipDeq(new Int8Array(unb64(b).buffer)));
        } catch (err) { if (err.status === 404) gone.add(pk.n); }
      }));
      if (gone.size) e.packs = e.packs.filter(pk => !gone.has(pk.n));
    }
    vis.loaded = true;
  })().finally(() => { vis.loading = null; });
  return vis.loading;
}
async function saveEmbPack(entries, { base = false } = {}) {
  const n = Object.keys(entries).length;
  const enc = await encThumb(te.encode(JSON.stringify({ m: CLIP_M, e: entries })));
  const name = packName();
  await thumbCachePut(name, enc);
  if (ghOk()) await ghLocked(() => ghCommitFiles([{ path: `thumbs/${name}.bin`, b64: b64(enc) }], `Beeldmodel: ${n} posts`));
  const t = Date.now();
  const e = state.db.emb;
  if (base) { e.base = t; e.packs = []; }
  e.packs.push({ n: name, t });
  markDirty();
}
async function runEmbedding() {
  if (vis.running || !state.db || !clipOn()) return;
  vis.running = true; vis.stop = false;
  const busy = () => sync.running || labeling.running || colorJob.running;
  try {
    if (!state.db.emb || state.db.emb.m !== CLIP_M) { state.db.emb = { m: CLIP_M, packs: [], base: 0 }; vis.vecs.clear(); vis.loaded = false; }
    await clipLoad();
    const todo = Object.values(state.db.posts).filter(p => p.thumb && !p.hidden && !vis.vecs.has(p.code));
    if (todo.length) {
      if (!busy()) progress(-1, 'beeldmodel laden (eenmalig ±300 MB)');
      const vm = await clipVision();
      let fresh = {}, done = 0;
      const flush = async () => { if (Object.keys(fresh).length) { const f = fresh; fresh = {}; await saveEmbPack(f); } };
      for (const p of todo) {
        if (vis.stop || !clipOn()) break;
        try {
          const img = await vis.T.RawImage.fromURL(await thumbUrl(p.thumb));
          const { image_embeds } = await vm(await vis.proc(img));
          const q = clipQuant(image_embeds.data);
          vis.vecs.set(p.code, clipDeq(q));
          fresh[p.code] = b64(new Uint8Array(q.buffer));
        } catch { /* thumbnail nu niet bereikbaar: volgende keer opnieuw */ }
        done++;
        if (!busy()) progress(done / todo.length, `beeldmodel ${done} van ${todo.length}`);
        if (Object.keys(fresh).length >= EMB_PACK) await flush();
      }
      await flush();
    }
    // Te veel kleine pakketten: alles in één nieuw pakket (de oude bestanden blijven in de repo staan).
    if (state.db.emb.packs.length > EMB_MAX_PACKS) {
      const all = {};
      for (const [code, v] of vis.vecs) if (state.db.posts[code]) all[code] = b64(new Uint8Array(clipQuant(v).buffer));
      await saveEmbPack(all, { base: true });
    }
  } catch (e) {
    toast('Beeldmodel: ' + e.message, 8000);
  } finally {
    vis.running = false;
    if (!busy()) progress(null);
    updateClipUi();
    runAuto();
    if (state.like || state.vq) render();
    else if (!$('#screen').hidden && state.list[state.openIdx]) renderScreenExtras(state.list[state.openIdx]);
  }
}
// Tekstzoekopdracht (Engels) als vingerafdruk; het tekstmodel wordt pas bij de eerste zoekopdracht geladen.
async function clipTextVec(q) {
  if (vis.tq.has(q)) return vis.tq.get(q);
  if (!vis.text) {
    progress(-1, 'tekstmodel laden (eenmalig)');
    try {
      vis.tok = await (await clipLib()).AutoTokenizer.from_pretrained(CLIP_ID);
      vis.text = await clipModel('CLIPTextModelWithProjection');
    } finally { progress(null); }
  }
  const { text_embeds } = await vis.text(vis.tok([q], { padding: true, truncation: true }));
  const v = clipDeq(Array.from(text_embeds.data));
  vis.tq.set(q, v);
  return v;
}
// Kleur: gemiddeld kleinste OKLab-afstand tussen de paletten, als 0..1.
const palLab = new Map();
function labsOf(p) {
  let l = palLab.get(p.code);
  if (!l) { l = (p.pal || []).map(h => oklab(parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16))); palLab.set(p.code, l); }
  return l;
}
function palSim(a, b) {
  const A = labsOf(a), B = labsOf(b);
  if (!A.length || !B.length) return 0;
  const near = (X, Y) => X.reduce((s, x) => s + Math.min(...Y.map(y => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]))), 0) / X.length;
  return Math.max(0, 1 - (near(A, B) + near(B, A)) / 2 / 0.25);
}
// Score per post: beeld (cosinus) plus een beetje kleur. Bron bovenaan.
function rankLike(arr) {
  const src = state.db.posts[state.like], v = vis.vecs.get(state.like);
  if (!src || !v) return [];
  return arr.filter(p => p.code !== state.like && vis.vecs.has(p.code))
    .map(p => [p, clipCos(v, vis.vecs.get(p.code)) + 0.12 * palSim(src, p)])
    .sort((a, b) => b[1] - a[1]).slice(0, LIKE_N).map(x => x[0])
    .reduce((out, p) => (out.push(p), out), [src]);
}
function rankText(arr) {
  const v = vis.tq.get(state.vq);
  if (!v) return [];
  return arr.filter(p => vis.vecs.has(p.code)).map(p => [p, clipCos(v, vis.vecs.get(p.code))])
    .sort((a, b) => b[1] - a[1]).slice(0, LIKE_N).map(x => x[0]);
}
function needClip() {
  // Na herladen met ?s= of ?v= in de URL: eerst de pakketten (en het tekstmodel) laden, dan opnieuw tekenen.
  if ((state.like || state.vq) && !vis.loaded) { clipLoad().then(render); return true; }
  if (state.vq && !vis.tq.has(state.vq)) { clipTextVec(state.vq).then(render, (e) => toast('Zoeken op beeld: ' + e.message)); return true; }
  return false;
}
function likeFromScreen(code) {
  fromHistory = true; closeScreen(false); fromHistory = false;
  history.replaceState(navState(), '', navUrl(navState()));
  state.like = code; state.vq = null;
  pushNav(); render(); scrollTo({ top: 0 });
}
async function searchByImage(q) {
  try { await clipLoad(); await clipTextVec(q); }
  catch (e) { toast('Zoeken op beeld: ' + e.message); return; }
  state.vq = q; state.like = null; state.q = ''; $('#q').value = '';
  pushNav(); render(); scrollTo({ top: 0 });
}
function updateClipUi() {
  const el = $('#clipStatus');
  if (!el || !state.db) return;
  const all = Object.values(state.db.posts).filter(p => p.thumb && !p.hidden).length;
  const have = Object.values(state.db.posts).filter(p => p.thumb && !p.hidden && vis.vecs.has(p.code)).length;
  el.textContent = (clipOn() ? 'Aan in deze browser. ' : 'Uit in deze browser. ')
    + (vis.loaded ? `${have} van ${all} posts hebben een vingerafdruk.` : '') + (vis.running ? ' Bezig…' : '');
  $('#clipToggle').textContent = clipOn() ? 'zet uit in deze browser' : 'schakel in';
}

/* ---------- Automatisch indelen: YouTube-video's in je eigen collecties ----------
 * Elke YouTube-video komt in de collectie(s) waar de meest gelijkende Instagram- en TikTok-posts in staan (beeldmodel,
 * k dichtstbijzijnde buren, stemmen gewogen naar gelijkenis). De grens stelt zichzelf af: we doen hetzelfde met een
 * steekproef van je eigen, al ingedeelde posts (zonder de post zelf) en kiezen de laagste grens waarbij ±80% klopt.
 * Niets gaat terug naar YouTube en p.collections blijft onaangeroerd; de uitkomst wordt per apparaat berekend.
 * p.acNo = collecties die je met × hebt weggehaald (telt als bewerking, editedAt). */
const AUTO_K = 15, AUTO_MIN_COLL = 8, AUTO_MAX = 2, AUTO_PREC = 0.8, AUTO_SAMPLE = 400;
const auto = { pred: new Map(), thr: Infinity, prec: null, cover: null, n: 0, key: '', busy: null };
function autoColls(p) {
  const pr = p.src === 'yt' && auto.pred.get(p.code);
  if (!pr) return [];
  return pr.filter(([c, x]) => x >= auto.thr && !p.collections.includes(c) && !(p.acNo || []).includes(c)).map(([c]) => c);
}
const inColl = (p, c) => p.collections.includes(c) || autoColls(p).includes(c);
function autoVote(v, refs, self, eligible) {
  const top = [];   // [gelijkenis, post], oplopend
  for (const r of refs) {
    if (r === self) continue;
    const x = clipCos(v, r.v);
    if (top.length < AUTO_K || x > top[0][0]) {
      if (top.length >= AUTO_K) top.shift();
      let i = 0;
      while (i < top.length && top[i][0] < x) i++;
      top.splice(i, 0, [x, r.p]);
    }
  }
  let tot = 0;
  const sc = new Map();
  for (const [x, q] of top) {
    const w = Math.max(0, x);
    tot += w;
    for (const c of q.collections) if (eligible.has(c)) sc.set(c, (sc.get(c) || 0) + w);
  }
  return [...sc].map(([c, x]) => [c, x / (tot || 1)]).sort((a, b) => b[1] - a[1]).slice(0, AUTO_MAX);
}
const yieldUi = () => new Promise(r => setTimeout(r, 0));
function runAuto() {
  if (auto.busy) return auto.busy;
  auto.busy = (async () => {
    if (!state.db || !vis.vecs.size) return;
    const all = visiblePosts();
    const yts = all.filter(p => p.src === 'yt' && vis.vecs.has(p.code));
    const refs = all.filter(p => p.src !== 'yt' && p.collections.length && vis.vecs.has(p.code)).map(p => ({ p, v: vis.vecs.get(p.code) }));
    const size = new Map();
    for (const r of refs) for (const c of r.p.collections) size.set(c, (size.get(c) || 0) + 1);
    const eligible = new Set([...size].filter(([, n]) => n >= AUTO_MIN_COLL).map(([c]) => c));
    const key = [vis.vecs.size, yts.length, refs.length, refs.reduce((n, r) => n + r.p.collections.length, 0), [...eligible].sort().join('|')].join(';');
    if (key === auto.key) return;
    // Zelfafstemming op een vaste steekproef van je eigen posts.
    const step = Math.max(1, Math.ceil(refs.length / AUTO_SAMPLE));
    const recs = [], hits = [];
    for (let i = 0; i < refs.length; i += step) {
      const r = refs[i];
      if (!r.p.collections.some(c => eligible.has(c))) continue;
      const pr = autoVote(r.v, refs, r, eligible);
      hits.push(pr);
      for (const [c, x] of pr) recs.push([x, r.p.collections.includes(c)]);
      if (recs.length % 60 === 0) await yieldUi();
    }
    let thr = Infinity, prec = null;
    for (let t = 0.25; t <= 0.951; t += 0.05) {
      const sel = recs.filter(([x]) => x >= t);
      if (sel.length < 15) break;
      const pr = sel.filter(([, ok]) => ok).length / sel.length;
      if (prec == null || pr > prec) prec = pr;
      if (pr >= AUTO_PREC) { thr = t; prec = pr; break; }
    }
    const pred = new Map();
    let k = 0;
    for (const p of yts) {
      pred.set(p.code, autoVote(vis.vecs.get(p.code), refs, null, eligible));
      if (++k % 30 === 0) await yieldUi();
    }
    Object.assign(auto, { pred, thr, prec, key, cover: hits.length ? hits.filter(h => h.some(([, x]) => x >= thr)).length / hits.length : null });
    auto.n = yts.filter(p => autoColls(p).length).length;
    invalidateHay();
    updateSyncUi();
    if ($('#screen').hidden) { const y = scrollY; render(); scrollTo(0, y); }
    else { state.viewEdited = true; renderScreenColls(state.list[state.openIdx]); }
  })().finally(() => { auto.busy = null; });
  return auto.busy;
}
function autoStatus() {
  if (!state.db || !auto.key) return '';
  const n = Object.values(state.db.posts).filter(p => p.src === 'yt' && !p.hidden).length;
  if (auto.thr === Infinity) return ' Automatisch indelen staat stil: op je eigen posts klopte het te weinig.';
  return ` Automatisch ingedeeld: ${auto.n} van ${n} in je collecties (getest op je eigen posts: ${Math.round(auto.prec * 100)}% klopt).`;
}
function renderScreenColls(p) {
  if (!p) return;
  $('#sColls').innerHTML = p.collections.map(c => `<button class="text" data-view="${esc(c)}">${esc(c)}</button>`).join('')
    + autoColls(p).map(c => `<span class="auto-coll"><button class="text" data-view="${esc(c)}" title="automatisch ingedeeld (lijkt op posts in deze collectie)">${esc(c)}<sup>auto</sup></button><button class="text ax" data-acno="${esc(c)}" title="niet in deze collectie" aria-label="haal uit ${esc(c)}">×</button></span>`).join('');
}

/* ---------- AI-labels (Claude) ----------
 * Vaste woordenlijst zodat de filters schoon blijven. Engels, omdat dit de vaktaal is. */
const AI_V = 1;
const AI_MODEL = 'claude-opus-5-5';
const ANTHROPIC_SDK = 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.6.0/+esm';
const TAXO = {
  f: ['commercial', 'music video', 'documentary', 'travel film', 'short film', 'fashion', 'sports', 'food', 'product',
    'tutorial', 'behind the scenes', 'vlog', 'motion graphics', '3d', 'animation', 'typography', 'ai generated',
    'photography', 'title sequence', 'vfx breakdown', 'color grading', 'event', 'architecture', 'nature'],
  t: ['drone', 'fpv', 'timelapse', 'hyperlapse', 'slow motion', 'macro', 'handheld', 'gimbal', 'static shot', 'pov',
    'underwater', 'split screen', 'transition', 'speed ramp', 'stop motion', 'mixed media', 'text animation',
    'match cut', 'whip pan', 'long take', 'glitch', 'film grain', 'anamorphic', 'before after', 'screen recording',
    'talking head', 'collage', 'freeze frame'],
  m: ['cinematic', 'moody', 'dreamy', 'energetic', 'calm', 'nostalgic', 'playful', 'dark', 'minimal', 'epic',
    'intimate', 'gritty', 'romantic', 'surreal', 'funny', 'melancholic', 'luxurious', 'raw', 'informative'],
  l: ['golden hour', 'blue hour', 'night', 'neon', 'natural light', 'studio light', 'high contrast', 'low key',
    'high key', 'backlit', 'overcast', 'harsh sun', 'practical lights', 'soft light'],
};
const GROUPS = [
  ['b', 'bron'], ['f', 'soort'], ['t', 'techniek'], ['m', 'sfeer'], ['l', 'licht'], ['s', 'onderwerp'], ['a', 'muziek'],
];
const AI_SYSTEM = `You label saved Instagram posts for a video editor and animator who uses them as creative reference.
For each numbered image (a still or the cover frame of a video) you get the account name, the audio if known and the caption.
Pick labels only from the allowed lists in the schema:
- format: what kind of piece it is (1-2 labels).
- technique: camera or editing techniques that are visible or clearly stated in the caption (0-3 labels). Do not guess techniques you cannot see.
- mood: the overall feel (1-2 labels).
- light: the lighting (0-2 labels).
- subject: 1-4 short lowercase English nouns for what is shown (for example "ocean", "city street", "portrait", "car").
Return exactly one item per image, with i set to the image number. Be precise rather than generous: fewer correct labels beat many vague ones.`;
const arr = (list) => ({ type: 'array', items: { type: 'string', enum: list } });
const AI_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          i: { type: 'integer' },
          format: arr(TAXO.f), technique: arr(TAXO.t), mood: arr(TAXO.m), light: arr(TAXO.l),
          subject: { type: 'array', items: { type: 'string' } },
        },
        required: ['i', 'format', 'technique', 'mood', 'light', 'subject'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
};
// Prijzen Claude Opus 5.5 per miljoen tokens (input / output)
const AI_PRICE = { in: 4, out: 20 };
const AI_EST_PER_POST = 0.005;   // ruwe schatting in dollar: ~520 input- en ~120 outputtokens per beeld

const labeling = { running: false, stop: false, inTok: 0, outTok: 0, done: 0, lastError: '' };
let anthropicCtor = null;
async function anthropicClient() {
  if (!anthropicCtor) {
    const mod = await import(ANTHROPIC_SDK);
    anthropicCtor = mod.default || mod.Anthropic;
  }
  return new anthropicCtor({ apiKey: store.get('ak', ''), dangerouslyAllowBrowser: true, maxRetries: 4 });
}
const aiTodo = () => Object.values(state.db.posts).filter(p => p.thumb && !p.hidden && !p.gone && p.aiv !== AI_V);
const aiCost = () => (labeling.inTok * AI_PRICE.in + labeling.outTok * AI_PRICE.out) / 1e6;
const clip = (s, n) => { s = (s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

async function labelBatch(client, posts) {
  const content = [];
  for (let k = 0; k < posts.length; k++) {
    const p = posts[k];
    const buf = new Uint8Array(await (await fetch(await thumbUrl(p.thumb))).arrayBuffer());
    const audio = p.audio ? `${p.audio.original ? 'original audio' : 'music'}: ${[p.audio.artist, p.audio.title].filter(Boolean).join(' - ')}` : 'unknown';
    content.push({ type: 'text', text: `Image ${k}. Source: ${SRC_NAME[srcOf(p)]}. Account: ${p.owner || 'unknown'}. Audio: ${audio}. Caption: ${clip(p.caption, 300) || '(none)'}` });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64(buf) } });
  }
  content.push({ type: 'text', text: `Label all ${posts.length} images.` });
  const res = await client.beta.messages.create({
    model: AI_MODEL,
    max_tokens: 8000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: AI_SYSTEM,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: AI_SCHEMA } },
    messages: [{ role: 'user', content }],
  });
  const u = res.usage || {};
  labeling.inTok += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
  labeling.outTok += u.output_tokens || 0;
  if (res.stop_reason === 'refusal') {
    // Geweigerd: niet opnieuw proberen, wel markeren zodat de rest doorgaat.
    for (const p of posts) { p.ai = { f: [], t: [], m: [], l: [], s: [] }; p.aiv = AI_V; }
    return;
  }
  const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('');
  const data = JSON.parse(text);
  const pick = (list, g) => [...new Set((list || []).filter(x => TAXO[g].includes(x)))];
  for (const it of data.items || []) {
    const p = posts[it.i];
    if (!p) continue;
    p.ai = {
      f: pick(it.format, 'f'), t: pick(it.technique, 't'), m: pick(it.mood, 'm'), l: pick(it.light, 'l'),
      s: [...new Set((it.subject || []).map(x => String(x).toLowerCase().trim()).filter(Boolean))].slice(0, 4),
    };
    p.aiv = AI_V;
  }
}

async function runLabeling() {
  if (labeling.running) { labeling.stop = true; progress(-1, 'labelen stopt na deze ronde…'); return; }
  if (!store.get('ak', '')) { toast('Vul eerst je Claude API-sleutel in bij instellingen.'); openSettings(); return; }
  const todo = aiTodo();
  if (!todo.length) { toast('Alle posts met een thumbnail hebben al labels.'); return; }
  const est = (todo.length * AI_EST_PER_POST).toFixed(2);
  if (!confirm(`${todo.length} posts labelen met Claude (${AI_MODEL}).\nGeschatte kosten: ongeveer $${est}.\nDe thumbnails, accountnamen en captions gaan daarvoor naar Anthropic.\n\nDoorgaan?`)) return;
  labeling.running = true; labeling.stop = false; labeling.lastError = ''; labeling.done = 0;
  updateLabelUi();
  const total = todo.length;
  let client;
  try {
    client = await anthropicClient();
  } catch (e) {
    labeling.running = false; labeling.lastError = 'Claude-SDK laden lukte niet: ' + e.message; updateLabelUi(); toast(labeling.lastError); return;
  }
  const BATCH = 6;
  let sinceSave = 0;
  const worker = async () => {
    while (todo.length && !labeling.stop) {
      const batch = todo.splice(0, BATCH);
      try {
        await labelBatch(client, batch);
      } catch (e) {
        const status = e && e.status;
        if (status === 401 || status === 403) { labeling.lastError = 'API-sleutel geweigerd. Controleer de sleutel in instellingen.'; labeling.stop = true; return; }
        if (status === 400 && /credit|billing|balance/i.test(e.message || '')) { labeling.lastError = 'Geen API-tegoed: ' + e.message; labeling.stop = true; return; }
        labeling.lastError = e.message || String(e);   // deze batch overslaan; volgende keer opnieuw
      }
      labeling.done += batch.length;
      progress(labeling.done / total, `labelen ${labeling.done} van ${total}, $${aiCost().toFixed(2)}`);
      if ((sinceSave += batch.length) >= 60) { sinceSave = 0; markDirty(); renderFacetsOnly(); }
    }
  };
  try {
    await Promise.all([worker(), worker(), worker()]);
  } finally {
    labeling.running = false;
    progress(null);
    markDirty();
    updateLabelUi();
    const y = scrollY; render(); scrollTo(0, y);
    toast(labeling.lastError
      ? `Labelen gestopt: ${labeling.lastError}`
      : `${labeling.done} posts gelabeld voor $${aiCost().toFixed(2)}.`, labeling.lastError ? 9000 : 4000);
  }
}
function updateLabelUi() {
  const el = $('#aiStatus');
  if (!el || !state.db) return;
  const left = aiTodo().length;
  const labeled = Object.values(state.db.posts).filter(p => p.aiv === AI_V).length;
  el.textContent = `${labeled} posts hebben labels, ${left} nog niet`
    + (left ? ` (geschat $${(left * AI_EST_PER_POST).toFixed(2)})` : '') + '.'
    + (labeling.inTok ? ` Deze sessie: $${aiCost().toFixed(2)}.` : '')
    + (labeling.lastError ? ` Laatste fout: ${labeling.lastError}` : '');
  $('#aiRun').textContent = labeling.running ? 'stop labelen' : 'label posts';
}

/* ---------- Filters (kleur, labels, muziek) ---------- */
function postLabels(p, g) {
  if (g === 'b') return [srcOf(p)];
  if (g === 'a') {
    if (!p.audio || p.audio.original || !p.audio.artist) return [];
    const v = p.audio.artist.toLowerCase();
    if (!labelName.has('a:' + v)) labelName.set('a:' + v, p.audio.artist);
    return [v];
  }
  return (p.ai && p.ai[g]) || [];
}
const labelName = new Map();   // 'a:khruangbin' -> 'Khruangbin'
function displayLabel(key) { return labelName.get(key) || (key[0] === 'b' ? SRC_NAME[key.slice(2)] : key.slice(2)); }
function passesFacets(p) {
  for (const c of state.cf) if (!(p.cl || []).includes(c)) return false;
  for (const key of state.lf) {
    const g = key[0], v = key.slice(2);
    if (!postLabels(p, g).includes(v)) return false;
  }
  return true;
}
const MORE = 8;
const facetOpen = new Set(store.get('fopen', ['kleur', 'f', 'm']));
facetOpen.add('b');
const facetMore = new Set();
function renderFacetsOnly() { if (state.db) renderFacets(); }
function renderFacets() {
  const list = state.list || [];
  const box = $('#facets');
  // Kleuren
  const cc = new Map();
  for (const p of list) for (const c of p.cl || []) cc.set(c, (cc.get(c) || 0) + 1);
  const analysed = Object.values(state.db.posts).some(p => p.cv === COLOR_V);
  let html = '';
  if (analysed) {
    const sw = COLOR_ORDER.filter(c => cc.get(c) || state.cf.includes(c)).map(c =>
      `<button class="sw${state.cf.includes(c) ? ' on' : ''}" data-cf="${c}" style="--c:${SWATCH[c]}" title="${c} (${cc.get(c) || 0})" aria-label="${c}, ${cc.get(c) || 0} posts" aria-pressed="${state.cf.includes(c)}"></button>`).join('');
    const tones = TONES.filter(t => cc.get(t) || state.cf.includes(t)).map(t =>
      `<button class="${state.cf.includes(t) ? 'on' : ''}" data-cf="${t}" aria-pressed="${state.cf.includes(t)}"><span>${t}</span><span class="n">${cc.get(t) || 0}</span></button>`).join('');
    html += facetGroup('kleur', 'kleur', `<div class="swatches">${sw}</div><nav class="list small tones">${tones}</nav>`, false);
  }
  for (const [g, name] of GROUPS) {
    const counts = new Map();
    for (const p of list) for (const v of postLabels(p, g)) counts.set(v, (counts.get(v) || 0) + 1);
    for (const key of state.lf) if (key[0] === g && !counts.has(key.slice(2))) counts.set(key.slice(2), 0);
    if (!counts.size) continue;
    if (g === 'b' && counts.size < 2 && !state.lf.some(k => k[0] === 'b')) continue;   // bron alleen tonen als er meer dan één is
    const rows = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const showAll = facetMore.has(g);
    const shown = rows.filter((r, i) => showAll || i < MORE || state.lf.includes(`${g}:${r[0]}`));
    const buttons = shown.map(([v, n]) => {
      const key = `${g}:${v}`, on = state.lf.includes(key);
      return `<button class="${on ? 'on' : ''}" data-lf="${esc(key)}" aria-pressed="${on}"><span>${esc(displayLabel(key))}</span><span class="n">${n}</span></button>`;
    }).join('');
    const more = rows.length > MORE ? `<button class="more" data-more="${g}">${showAll ? 'minder' : `alle ${rows.length}`}</button>` : '';
    html += facetGroup(g, name, `<nav class="list small">${buttons}</nav>${more}`, true);
  }
  box.innerHTML = html;
  renderActive();
}
function facetGroup(id, name, inner, collapsible) {
  const open = facetOpen.has(id);
  return `<section class="fg${open ? ' open' : ''}" data-g="${id}">
    <button class="rail-h fg-h" data-toggle="${id}" aria-expanded="${open}">${name}</button>
    <div class="fg-body">${inner}</div></section>`;
}
function renderActive() {
  const el = $('#active');
  const chips = [
    ...(state.q.trim() ? [[`„${state.q.trim()}”`, 'q', '1']] : []),
    ...(state.tag ? [[`#${state.tag}`, 'tag', state.tag]] : []),
    ...state.cf.map(c => [c, 'cf', c]),
    ...state.lf.map(k => [displayLabel(k), 'lf', k]),
    ...(state.like ? [[`lijkt op ${state.db.posts[state.like] ? who(state.db.posts[state.like]) : state.like}`, 'like', '1']] : []),
    ...(state.vq ? [[`beeld: „${state.vq}”`, 'vq', '1']] : []),
  ];
  // Zoekterm en beeldmodel aanwezig: aanbieden om op beeld te zoeken (CLIP verstaat Engels).
  const offer = state.q.trim() && !state.vq && (vis.vecs.size || clipOn())
    ? `<button class="text" data-vq-go="1" title="zoekt in de beelden zelf; werkt het best in het Engels">zoek „${esc(state.q.trim())}” op beeld</button>` : '';
  el.hidden = !chips.length && !offer;
  $('#btnFilters').textContent = chips.length ? `filters (${chips.length})` : 'filters';
  el.innerHTML = chips.map(([label, kind, val]) =>
    `<button class="chip-x" data-rm-${kind}="${esc(val)}" title="filter weghalen">${kind === 'cf' && SWATCH[val] ? `<i style="--c:${SWATCH[val]}"></i>` : ''}${esc(label)} <span aria-hidden="true">×</span></button>`).join('')
    + (chips.length > 1 ? '<button class="text" data-clear="1">wis alles</button>' : '') + offer;
}
function toggleIn(arr, v) { const i = arr.indexOf(v); if (i >= 0) arr.splice(i, 1); else arr.push(v); }
function onFacetClick(e) {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.toggle) {
    const id = t.dataset.toggle;
    if (facetOpen.has(id)) facetOpen.delete(id); else facetOpen.add(id);
    store.set('fopen', [...facetOpen]);
    t.closest('.fg').classList.toggle('open', facetOpen.has(id));
    t.setAttribute('aria-expanded', facetOpen.has(id));
    return;
  }
  if (t.dataset.more) { const g = t.dataset.more; if (facetMore.has(g)) facetMore.delete(g); else facetMore.add(g); renderFacets(); return; }
  if (t.dataset.cf) toggleIn(state.cf, t.dataset.cf);
  else if (t.dataset.lf) toggleIn(state.lf, t.dataset.lf);
  else return;
  pushNav(); render(); scrollTo({ top: 0 });
}
function onActiveClick(e) {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.vqGo) { searchByImage(state.q.trim()); return; }
  if (t.dataset.everywhere) {
    state.view = 'all';
    store.set('view', 'all');
  } else if (t.dataset.rmQ) setQuery('');
  else if (t.dataset.clear) { setQuery(''); state.cf = []; state.lf = []; state.tag = null; state.like = null; state.vq = null; }
  else if (t.dataset.rmTag != null) state.tag = null;
  else if (t.dataset.rmLike) state.like = null;
  else if (t.dataset.rmVq) state.vq = null;
  else if (t.dataset.rmCf) toggleIn(state.cf, t.dataset.rmCf);
  else if (t.dataset.rmLf) toggleIn(state.lf, t.dataset.rmLf);
  else return;
  pushNav(); render(); scrollTo({ top: 0 });
}
// Filter kiezen vanuit de speler: speler sluiten, filter aan, terug naar de wall.
function filterFromScreen(kind, val) {
  fromHistory = true; closeScreen(false); fromHistory = false;
  history.replaceState(navState(), '', navUrl(navState()));
  if (kind === 'cf' && !state.cf.includes(val)) state.cf.push(val);
  if (kind === 'lf' && !state.lf.includes(val)) state.lf.push(val);
  pushNav(); render(); scrollTo({ top: 0 });
}
function renderScreenExtras(p) {
  const a = p.audio;
  $('#sAudio').innerHTML = a
    ? `<span class="dim">${a.original ? 'audio' : 'muziek'}</span> ${!a.original && a.artist
      ? `<button class="text" data-sf="lf" data-v="${esc('a:' + a.artist.toLowerCase())}">${esc(a.artist)}</button>${a.title ? ', ' + esc(a.title) : ''}`
      : esc([a.artist && '@' + a.artist, a.title].filter(Boolean).join(', ') || 'original audio')}`
    : '';
  $('#sPal').innerHTML = (p.pal || []).map(h => `<button class="pal-sw" style="--c:${h}" data-hex="${h}" title="kopieer ${h}" aria-label="kopieer kleur ${h}"></button>`).join('')
    + (p.cl || []).filter(c => SWATCH[c] || TONES.includes(c)).map(c => `<button class="text" data-sf="cf" data-v="${c}">${c}</button>`).join('');
  $('#sLike').innerHTML = vis.vecs.has(p.code)
    ? `<button class="text" data-like="${esc(p.code)}">meer zoals dit <kbd>s</kbd></button>` : '';
  const ai = p.ai || {};
  $('#sLabels').innerHTML = GROUPS.filter(([g]) => g !== 'a').map(([g]) => (ai[g] || []).map(v =>
    `<button class="text" data-sf="lf" data-v="${esc(g + ':' + v)}">${esc(v)}</button>`).join('')).join('');
}

/* ---------- Bronnen: YouTube en TikTok ----------
 * Instagram-posts hebben geen `src`. YouTube-video's krijgen sleutel `yt:<id>`, TikToks `tt:<id>`.
 * YouTube: officiële Data API (OAuth in de browser), thumbnails direct van i.ytimg.com, speler via de
 * IFrame-API (eigen tijdlijn). TikTok: favorieten uit de data-export, afspelen via de officiële player/v1. */
const SRC_NAME = { ig: 'instagram', yt: 'youtube', tt: 'tiktok' };
const srcOf = (p) => p.src || 'ig';
function who(p) {
  if (p.owner) return srcOf(p) === 'yt' ? p.owner : '@' + p.owner;
  return srcOf(p) === 'ig' ? p.code : SRC_NAME[srcOf(p)];
}
function ownerUrl(p) {
  if (p.src === 'yt') return p.ch ? `https://www.youtube.com/channel/${encodeURIComponent(p.ch)}` : postUrl(p);
  if (p.src === 'tt') return p.owner ? `https://www.tiktok.com/@${encodeURIComponent(p.owner)}` : postUrl(p);
  return p.owner ? `https://www.instagram.com/${encodeURIComponent(p.owner)}/` : postUrl(p);
}

/* YouTube-thumbnail: hqdefault is 4:3 met zwarte balken. We snijden het echte beeld eruit
 * (16:9, of 9:16 voor een short). Een verwijderde video geeft 404 of een grijs plaatje van 120 px. */
async function ytThumbUrl(name) {
  const [kind, id] = name.split(':');
  const r = await fetch(`https://i.ytimg.com/vi/${encodeURIComponent(id)}/hqdefault.jpg`);
  if (!r.ok) throw Object.assign(new Error('thumbnail ' + r.status), { code: 'gone' });
  const bmp = await createImageBitmap(await r.blob());
  if (bmp.width <= 120) throw Object.assign(new Error('video niet meer beschikbaar'), { code: 'gone' });
  const ar = kind === 'yts' ? 9 / 16 : 16 / 9;
  let sw = bmp.width, sh = bmp.height;
  if (sw / sh > ar) sw = sh * ar; else sh = sw / ar;
  const c = new OffscreenCanvas(Math.round(sw), Math.round(sh));
  c.getContext('2d').drawImage(bmp, (bmp.width - sw) / 2, (bmp.height - sh) / 2, sw, sh, 0, 0, c.width, c.height);
  return URL.createObjectURL(await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 }));
}

/* Speler in een iframe (YouTube of TikTok) die zich gedraagt als een <video>-element,
 * zodat de bestaande tijdlijn, sneltoetsen en knoppen er zonder aanpassing mee werken. */
const FRAME_ORIGIN = { yt: 'https://www.youtube-nocookie.com', tt: 'https://www.tiktok.com' };
class FrameMedia extends EventTarget {
  constructor(kind, vid, host) {
    super();
    Object.assign(this, { kind, vid, host, frame: null, ready: false, played: false, want: false });
    this._t = 0; this._at = 0; this._d = 0; this._paused = true; this._muted = false; this._wantSound = true; this._rate = 1; this._loaded = 0;
    this._onMsg = (e) => this._msg(e);
    window.addEventListener('message', this._onMsg);
  }
  get src() { return this.frame ? this.frame.src : ''; }
  set src(v) {
    if (!v || this.frame) return;
    const f = this.frame = document.createElement('iframe');
    f.className = 'vp-if';
    f.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
    f.title = this.kind === 'yt' ? 'YouTube-speler' : 'TikTok-speler';
    if (this.kind === 'yt') {
      f.src = `${FRAME_ORIGIN.yt}/embed/${encodeURIComponent(this.vid)}?enablejsapi=1&autoplay=1&mute=${this._muted ? 1 : 0}&controls=0&rel=0&playsinline=1`
        + `&iv_load_policy=3&cc_load_policy=0&disablekb=1&fs=0&loop=1&playlist=${encodeURIComponent(this.vid)}&origin=${encodeURIComponent(location.origin)}`;
      // Handdruk: blijf 'listening' sturen tot de speler 'onReady' meldt.
      f.addEventListener('load', () => {
        let n = 0;
        clearInterval(this._hs);
        this._hs = setInterval(() => {
          if (this.ready || ++n > 40) return clearInterval(this._hs);
          f.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), FRAME_ORIGIN.yt);
        }, 250);
      });
    } else {
      // TikTok zonder eigen bediening: onze tijdlijn en sneltoetsen sturen de speler via postMessage.
      f.src = `${FRAME_ORIGIN.tt}/player/v1/${encodeURIComponent(this.vid)}?autoplay=1&muted=${this._muted ? 1 : 0}&loop=1&controls=0&progress_bar=0&play_button=0`
        + '&volume_control=0&fullscreen_button=0&timestamp=0&music_info=0&description=0&rel=0&native_context_menu=0&closed_caption=0';
    }
    this.host.append(f);
  }
  _cmd(what, arg) {
    const w = this.frame && this.frame.contentWindow;
    if (!w) return;
    if (this.kind === 'yt') {
      const map = { play: ['playVideo', []], pause: ['pauseVideo', []], seek: ['seekTo', [arg, true]], mute: ['mute', []], unmute: ['unMute', []], rate: ['setPlaybackRate', [arg]] };
      const [func, args] = map[what] || [];
      if (func) w.postMessage(JSON.stringify({ event: 'command', func, args, id: 1, channel: 'widget' }), FRAME_ORIGIN.yt);
    } else {
      const map = { play: 'play', pause: 'pause', seek: 'seekTo', mute: 'mute', unmute: 'unMute' };
      if (map[what]) w.postMessage({ type: map[what], value: arg ?? null, 'x-tiktok-player': true }, FRAME_ORIGIN.tt);
    }
  }
  _fire(type) { this.dispatchEvent(new Event(type)); }
  _setState(s) {
    // YouTube en TikTok: 1 = speelt, 2 = pauze, 0 = einde, 3 = laden
    if (s === 1) {
      this._at = performance.now();
      if (this._paused) { this._paused = false; this._noCaptions(); this._fire('play'); }
      if (!this.played) {
        this.played = true;
        // TikTok start soms zelf gedempt, ook met muted=0: zet het geluid alsnog aan als dat de keuze was.
        if (this._wantSound && this._muted) this._cmd('unmute');
        this._fire('playing');
      }
    } else if ((s === 2 || s === 0) && !this._paused) {
      this._paused = true; this._fire('pause');
    }
  }
  // Ondertitels uit: cc_load_policy=0 alleen is niet genoeg als de video ze standaard aanzet.
  _noCaptions() {
    if (this.kind !== 'yt') return;
    const w = this.frame && this.frame.contentWindow;
    if (w) w.postMessage(JSON.stringify({ event: 'command', func: 'unloadModule', args: ['captions'], id: 1, channel: 'widget' }), FRAME_ORIGIN.yt);
  }
  _onReady() {
    if (this.ready) return;
    this.ready = true;
    clearInterval(this._hs);
    this._noCaptions();
    this._cmd(this._muted ? 'mute' : 'unmute');
    if (this._rate !== 1) this._cmd('rate', this._rate);
    if (this.want) {
      this._cmd('play');
      // Autoplay met geluid geblokkeerd? Dan gedempt starten, zoals bij de gewone speler.
      // TikTok laadt na onPlayerReady nog een tijd; te vroeg dempen zette elke TikTok op stil.
      setTimeout(() => {
        if (!this.frame || !this._paused || this.played || !this.want) return;
        if (!this._muted) { this.muted = true; this._fire('automuted'); }
        this._cmd('play');
      }, this.kind === 'tt' ? 6000 : 1500);
    }
  }
  _msg(e) {
    if (!this.frame || e.source !== this.frame.contentWindow) return;
    let d = e.data;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
    if (!d || typeof d !== 'object') return;
    if (this.kind === 'yt') {
      if (d.event === 'onReady') this._onReady();
      if (d.event === 'onError') { this._fire('error'); return; }
      const i = d.info;
      if (!i || typeof i !== 'object') return;
      if (!this.ready && d.event === 'infoDelivery') this._onReady();
      if (typeof i.currentTime === 'number') { this._t = i.currentTime; this._at = performance.now(); }
      if (i.duration && i.duration !== this._d) { const first = !this._d; this._d = i.duration; if (first) this._fire('loadedmetadata'); }
      if (typeof i.muted === 'boolean' && i.muted !== this._muted) { this._muted = i.muted; this._fire('volumechange'); }
      if (typeof i.playbackRate === 'number') this._rate = i.playbackRate;
      if (typeof i.videoLoadedFraction === 'number') { this._loaded = i.videoLoadedFraction; this._fire('progress'); }
      if (typeof i.playerState === 'number') this._setState(i.playerState);
    } else {
      const v = d.value;
      if (d.type === 'onPlayerReady') this._onReady();
      else if (d.type === 'onStateChange') this._setState(v);
      else if (d.type === 'onCurrentTime' && v) {
        this._t = v.currentTime || 0; this._at = performance.now();
        if (v.duration && !this._d) { this._d = v.duration; this._fire('loadedmetadata'); }
      } else if (d.type === 'onMute' && typeof v === 'boolean' && v !== this._muted) { this._muted = v; this._fire('volumechange'); }
      else if (d.type === 'onPlayerError') { this.errorCode = v && v.errorCode; this._fire('error'); }
    }
  }
  get currentTime() {
    const t = this._paused ? this._t : this._t + (performance.now() - this._at) / 1000 * this._rate;
    return this._d ? Math.min(t, this._d) : t;
  }
  set currentTime(t) { this._t = Math.max(0, t); this._at = performance.now(); this._cmd('seek', this._t); this._fire('seeked'); }
  get duration() { return this._d || NaN; }
  get paused() { return this._paused; }
  get muted() { return this._muted; }
  set muted(v) { this._muted = !!v; this._wantSound = !v; this._cmd(v ? 'mute' : 'unmute'); this._fire('volumechange'); }
  get playbackRate() { return this._rate; }
  set playbackRate(r) { if (this.kind !== 'yt') return; this._rate = r; this._cmd('rate', r); }
  get buffered() { const d = this._d, f = this._loaded; return { length: f && d ? 1 : 0, end: () => f * d }; }
  play() { this.want = true; this._cmd('play'); return Promise.resolve(); }
  pause() { this.want = false; this._cmd('pause'); if (!this._paused) { this._t = this.currentTime; this._paused = true; this._fire('pause'); } }
  removeAttribute() {}
  load() {
    window.removeEventListener('message', this._onMsg);
    clearInterval(this._hs);
    this.frame?.remove();
    this.frame = null;
  }
}

/* Afspelen kan niet in het dashboard (bijv. insluiten uitgezet door de maker): link naar de bron. */
function frameBlocked(crop, p, code) {
  crop.classList.remove('loading');
  crop.querySelector('.blocked')?.remove();
  // Thumbnail laten staan, zodat je ziet welke post het is.
  const u = p.thumb && thumbMem.get(p.thumb);
  if (u && !crop.querySelector('img')) crop.insertAdjacentHTML('afterbegin', `<img class="still" alt="" src="${esc(u)}">`);
  // 2005 = TikTok weigert tijdelijk (te veel spelers geladen vanaf dit adres).
  const why = typeof code === 'string' ? code : code === 2005 ? 'tiktok blokkeert even, te veel verzoeken' : 'afspelen kan hier niet';
  crop.insertAdjacentHTML('beforeend', `<a class="blocked" href="${esc(postUrl(p))}" target="_blank" rel="noopener">
    <span>${why}</span><b>open in ${SRC_NAME[srcOf(p)]}</b></a>`);
}

/* ---------- YouTube-sync (officiële Data API v3) ----------
 * Inloggen via Google Identity Services in een pop-up; het toegangstoken blijft alleen in het geheugen. */
const YT_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
const ytAuthState = { token: '', exp: 0 };
const ytClientId = () => (state.db && state.db.ytClient) || '';
const scriptCache = new Map();
function loadScript(src) {
  if (!scriptCache.has(src)) {
    scriptCache.set(src, new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.async = true;
      s.onload = resolve;
      s.onerror = () => { scriptCache.delete(src); reject(new Error('script laden lukte niet')); };
      document.head.append(s);
    }));
  }
  return scriptCache.get(src);
}
function preloadYt() { if (ytClientId()) loadScript('https://accounts.google.com/gsi/client').catch(() => {}); }
async function ytAuth() {
  if (ytAuthState.token && Date.now() < ytAuthState.exp - 60e3) return ytAuthState.token;
  await loadScript('https://accounts.google.com/gsi/client');
  return new Promise((resolve, reject) => {
    const tc = google.accounts.oauth2.initTokenClient({
      client_id: ytClientId(),
      scope: YT_SCOPE,
      callback: (r) => {
        if (r.error) return reject(new Error(r.error_description || r.error));
        ytAuthState.token = r.access_token;
        ytAuthState.exp = Date.now() + (r.expires_in || 3600) * 1000;
        resolve(r.access_token);
      },
      error_callback: (e) => reject(new Error(e && e.type === 'popup_closed' ? 'inlogvenster gesloten' : (e && (e.message || e.type)) || 'inloggen mislukt')),
    });
    tc.requestAccessToken({ prompt: '' });
  });
}
async function ytApi(path, params) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null));
  const r = await fetch(`https://www.googleapis.com/youtube/v3/${path}?${q}`, { headers: { Authorization: 'Bearer ' + ytAuthState.token } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401) ytAuthState.token = '';
    throw Object.assign(new Error((j.error && j.error.message) || `YouTube ${r.status}`), { status: r.status });
  }
  return j;
}
function isoDur(s) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(s || '');
  return m ? (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+(m[3] || 0)) * 60 + (+(m[4] || 0)) : 0;
}
// Een short herken je aan de oEmbed van de /shorts/-link: die is staand (113x200) in plaats van liggend.
async function ytIsShort(vid) {
  try {
    const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/shorts/' + vid));
    if (!r.ok) return false;
    const j = await r.json();
    return j.height > j.width;
  } catch { return false; }
}
async function ytDetails(posts) {
  for (let i = 0; i < posts.length; i += 50) {
    const chunk = posts.slice(i, i + 50);
    const j = await ytApi('videos', { part: 'contentDetails', id: chunk.map(p => p.vid).join(','), maxResults: 50 });
    for (const v of j.items || []) {
      const p = state.db.posts['yt:' + v.id];
      if (p) p.dur = isoDur(v.contentDetails && v.contentDetails.duration);
    }
  }
  const todo = posts.filter(p => !p.dur || p.dur <= 180);
  const worker = async () => {
    while (todo.length) {
      const p = todo.shift();
      if (await ytIsShort(p.vid)) { p.type = 'short'; p.w = 9; p.h = 16; p.thumb = 'yts:' + p.vid; }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}
function addYt(db, vid, sn, savedAt, takenAt, owner, ch) {
  const code = 'yt:' + vid;
  if (db.posts[code]) return null;
  const title = sn.title || '';
  const desc = (sn.description || '').trim();
  addPost(db, { code, type: 'video', owner, caption: desc ? `${title}\n\n${desc.slice(0, 600)}` : title, savedAt });
  const p = db.posts[code];
  Object.assign(p, { src: 'yt', vid, ch: ch || '', takenAt: takenAt || 0, w: 16, h: 9, thumb: 'yt:' + vid });
  return p;
}
async function syncYouTube() {
  if (sync.running) return;
  if (!ytClientId()) { toast('Vul eerst je Google client-ID in bij instellingen, onder YouTube.'); return; }
  sync.running = true; sync.stop = false; sync.lastError = '';
  updateSyncUi();
  const db = state.db;
  const start = Date.now();
  let added = 0, order = 0, page = '', n = 0, byRating = false;
  try {
    progress(-1, 'youtube: inloggen…');
    await ytAuth();
    const incremental = !!db.ytSyncedAt;
    for (;;) {
      if (sync.stop) break;
      let j;
      try {
        j = byRating
          ? await ytApi('videos', { part: 'snippet,contentDetails', myRating: 'like', maxResults: 50, pageToken: page })
          : await ytApi('playlistItems', { part: 'snippet,contentDetails', playlistId: 'LL', maxResults: 50, pageToken: page });
      } catch (e) {
        // Sommige accounts geven de LL-playlist niet vrij; dan via myRating=like (zonder like-datum).
        if (!byRating && !page && (e.status === 403 || e.status === 404)) { byRating = true; continue; }
        throw e;
      }
      progress(-1, `youtube: pagina ${++n}${added ? `, ${added} nieuw` : ''}`);
      const fresh = [];
      for (const it of j.items || []) {
        const sn = it.snippet || {};
        if (/^(Deleted|Private) video$/.test(sn.title || '')) continue;
        const p = byRating
          ? addYt(db, it.id, sn, start - (order++) * 1000, Date.parse(sn.publishedAt), sn.channelTitle, sn.channelId)
          : addYt(db, it.contentDetails && it.contentDetails.videoId, sn, Date.parse(sn.publishedAt) || start - (order++) * 1000,
            Date.parse(it.contentDetails && it.contentDetails.videoPublishedAt), sn.videoOwnerChannelTitle, sn.videoOwnerChannelId);
        if (p) { fresh.push(p); added++; }
      }
      if (fresh.length) await ytDetails(fresh);
      page = j.nextPageToken || '';
      if (!page || (incremental && !fresh.length)) break;   // klaar, of alles hierna kennen we al
    }
    if (!sync.stop) db.ytSyncedAt = Date.now();
    markDirty();
    toast(sync.stop ? `YouTube-sync gestopt na ${added} video's.` : `YouTube: ${added} nieuwe video's.`);
  } catch (e) {
    sync.lastError = 'youtube: ' + e.message;
    if (added) markDirty();
    toast('YouTube-sync gestopt: ' + e.message, 9000);
  } finally {
    progress(null);
    sync.running = false; sync.stop = false;
    updateSyncUi();
    if (sync.lastError) setStatus('sync gestopt: ' + sync.lastError, 'err');
    showSynced(true);
    runColorAnalysis().then(runEmbedding);
  }
}
/* ---------- Syncmenu ----------
 * De knop "sync" opent een klein menu: alles, of één platform, met per platform wanneer het laatst gesynct is.
 * Grondig loopt alle collecties na (anders wekelijks vanzelf). Tijdens een sync stopt dezelfde knop hem. */
function ago(ms) {
  if (!ms) return 'nog nooit';
  const m = (Date.now() - ms) / 60e3;
  if (m < 2) return 'net';
  if (m < 60) return `${Math.round(m)} min geleden`;
  const h = m / 60;
  if (h < 20) return `${Math.round(h)} uur geleden`;
  const d = Math.max(1, Math.round(h / 24));
  return d === 1 ? 'gisteren' : d < 14 ? `${d} dagen geleden` : fmtDate(ms, true);
}
function renderSyncMenu() {
  const el = $('#syncMenu');
  if (!el || !state.db) return;
  const db = state.db;
  const row = (key, name, sub, off) =>
    `<button type="button" data-sync="${key}"${off ? ' disabled' : ''}><span>${name}</span><span class="sm-sub" title="${esc(sub)}">${esc(sub)}</span></button>`;
  const errOf = (src) => { const m = (sync.lastError || '').match(new RegExp(src + ': (.*?)(?= (?:instagram|tiktok|youtube):|$)')); return m ? m[1] : ''; };
  const sub = (at, src, off) => off || (errOf(src) ? 'mislukt: ' + errOf(src) : ago(at));
  const ig = !ext.ready && 'extensie nodig', tt = !ttSupported() && 'extensie nodig', yt = !ytClientId() && 'koppel in instellingen';
  el.innerHTML = row('all', 'alles', 'alle platforms na elkaar', ig && tt && yt)
    + row('ig', 'instagram', sub(db.syncedAt, 'instagram', ig), ig)
    + row('tt', 'tiktok', sub(db.ttSyncedAt, 'tiktok', tt), tt)
    + row('yt', 'youtube', sub(db.ytSyncedAt, 'youtube', yt), yt)
    + `<hr>` + row('deep', 'grondig', ig || `alle collecties · ${ago(db.deepAt)}`, ig);
}
function toggleSyncMenu(open) {
  const el = $('#syncMenu');
  if (!el) return;
  open = open ?? el.hidden;
  if (open) renderSyncMenu();
  el.hidden = !open;
  $('#btnSync').setAttribute('aria-expanded', String(open));
}
function onSyncButton() {
  if (sync.running) return runAllSync();   // stopt de lopende sync
  toggleSyncMenu();
}
function startSync(key) {
  toggleSyncMenu(false);
  if (key === 'all') return runAllSync();
  if (key === 'yt') return syncYouTube();   // direct na de klik, dus de Google-pop-up mag
  if (key === 'deep') return runSync({ deep: true, only: 'ig' });
  return runSync({ only: key });
}

// Eén knop voor alles: eerst YouTube-inloggen (moet direct na de klik, anders blokkeert de browser de pop-up).
let syncHalt = false;
async function runAllSync() {
  if (sync.running) { syncHalt = true; sync.stop = true; progress(-1, 'sync stopt na deze stap…'); return; }
  syncHalt = false;
  let ytOk = false;
  if (ytClientId()) {
    try { await ytAuth(); ytOk = true; } catch (e) { toast('YouTube-inloggen: ' + e.message, 7000); }
  }
  if (ext.ready) await runSync();
  if (ytOk && !syncHalt) await syncYouTube();
}

/* ---------- TikTok-export ----------
 * TikTok: Instellingen → Account → Je gegevens downloaden → JSON. In user_data_tiktok.json staat
 * een lijst "Favorite Videos" met Date en Link. Likes (ItemFavoriteList onder "Like List") slaan we over. */
function parseTikTok(json) {
  const out = [], seen = new Set();
  walk(json, (o, path) => {
    for (const [k, v] of Object.entries(o)) {
      if (!Array.isArray(v) || !/favou?rite/i.test(k)) continue;
      // Likes ('Like List' → ItemFavoriteList) overslaan. Niet op het hele pad testen: de
      // hoofdsectie heet 'Likes and Favorites'.
      if (/like/i.test(path[path.length - 1] || '') || /^item/i.test(k)) continue;
      for (const e of v) {
        if (!e || typeof e !== 'object') continue;
        const link = String(e.Link || e.link || e.URL || e.url || '');
        const m = link.match(/\/video\/(\d{6,})/);
        if (!m || seen.has(m[1])) continue;
        seen.add(m[1]);
        const d = String(e.Date || e.date || '');
        const t = d ? Date.parse(/Z|[+-]\d\d:?\d\d$/.test(d) ? d : d.replace(' ', 'T') + 'Z') : 0;
        out.push({ vid: m[1], url: link, savedAt: t || 0 });
      }
    }
  });
  return out;
}
function addTikToks(db, list) {
  let added = 0;
  const now = Date.now();
  list.forEach((it, i) => {
    const code = 'tt:' + it.vid;
    const isNew = addPost(db, { code, type: 'tiktok', savedAt: it.savedAt || now - i * 1000, sr: it.savedAt || 0 });
    const p = db.posts[code];
    Object.assign(p, { src: 'tt', vid: it.vid, w: 9, h: 16 });
    if (!p.url && /^https:\/\/(www\.|m\.|vm\.)?tiktok(v)?\.com\//.test(it.url)) p.url = it.url;
    if (isNew) added++;
  });
  return added;
}

/* ---------- TikTok-sync (extensie 1.3.0+) ----------
 * De extensie leest je eigen favorieten- en collectiepagina's op tiktok.com (zie extension/tiktok.js).
 * Zelfde patroon als Instagram: posts aanvullen, collecties koppelen, thumbnails meteen per tegel,
 * en een collectiecontrole. Gelijknamige collecties (TikTok en Instagram, of twee keer "Colombia")
 * zijn in inspo één collectie; elke bron telt alleen zijn eigen posts. */
const TT_LONG = 20 * 60e3;   // één lijst doorscrollen kan minuten duren
function verGte(v, min) {
  const a = String(v || '0').split('.').map(Number), b = min.split('.').map(Number);
  for (let i = 0; i < b.length; i++) { if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i]; }
  return true;
}
const ttSupported = () => ext.ready && verGte(ext.version, '1.3.0');

async function syncTikTok({ makeThumb, makeSlides, drain, check, incremental, deep = true }) {
  const db = state.db;
  const start = Date.now();
  let order = 0, added = 0, done = 0;
  times.step('TikTok: lijst van collecties');
  // Toont TikTok het collectie-overzicht niet, dan toch de favorieten (eerder stopte dan de hele TikTok-sync).
  // Extensie ≥ 1.5.0 geeft collectionsError; een oudere gooit een fout, dan het profiel van de vorige keer.
  let profile, collections, collsPartial = false;
  try {
    const r = await extCall('ttCollections', {}, TT_LONG);
    collsPartial = !!r.partial;
    profile = r.profile; collections = r.collectionsError ? null : r.collections;
    if (r.collectionsError) sync.ttCollNote = 'tiktok-collecties niet gelezen: ' + r.collectionsError;
  } catch (e) {
    if (e.code !== 'http' || !db.ttProfile) throw e;
    profile = db.ttProfile; collections = null;
    sync.ttCollNote = 'tiktok-collecties niet gelezen: ' + e.message;
  }
  db.ttProfile = profile;

  // Eén tegel verwerken: post aanmaken of aanvullen, collectie koppelen, thumbnail maken.
  const take = async (t, collection) => {
    const code = 'tt:' + t.vid;
    let p = db.posts[code];
    if (!p) {
      addPost(db, { code, type: 'tiktok', owner: t.owner, caption: t.caption, savedAt: start - (order++) * 1000 });
      p = db.posts[code];
      Object.assign(p, { src: 'tt', vid: t.vid, w: 9, h: 16, url: `https://www.tiktok.com/@${t.owner}/${t.kind === 'photo' ? 'photo' : 'video'}/${t.vid}` });
      added++;
    } else {
      if (!p.owner && t.owner) p.owner = t.owner;
      if (!p.caption && t.caption) p.caption = t.caption;
    }
    p.ttSeen = 1;   // gezien op TikTok (export-posts die geen favoriet meer zijn, krijgen dit niet)
    if (t.kind === 'photo' && !p.photo) {
      p.photo = 1;
      if (t.owner) p.url = `https://www.tiktok.com/@${t.owner}/photo/${t.vid}`;
    }
    if (t.kind) p.ttk = 1;   // soort (video/foto) bekend
    if (collection) setColl(p, collection, true);
    if (!p.thumb && !p.hidden && t.cover) await makeThumb(p, t.cover);
    if (++done % 10 === 0) progress(-1, `tiktok, ${done} posts`);
  };
  const ttPosts = () => Object.values(db.posts).filter(p => p.src === 'tt');

  // Favorieten: incrementeel stopt de extensie na 12 bekende op rij. Mist er nog een thumbnail bij een post die
  // we op TikTok zagen, dan lopen we de favorieten helemaal door, want die post kan diep in de lijst staan.
  times.step('TikTok: favorieten');
  progress(-1, 'tiktok-favorieten');
  // Ook helemaal doorlopen zolang van eerder gesyncte posts niet bekend is of het een fotopost is (extensie < 1.4.0).
  const missing = ttPosts().some(p => p.ttSeen && ((!p.thumb && !p.hidden && !p.gone) || !p.ttk));
  // ttPartial: de vorige keer niet alles gelezen. Dan niet stoppen bij bekende posts, want daaronder kan nog nieuw staan.
  const known = incremental && !missing && !db.ttPartial ? ttPosts().filter(p => p.thumb || p.hidden).map(p => p.vid) : [];
  const fav = await extCall('ttList', { url: profile + '?tab=favorites', known }, TT_LONG);
  const favOk = fav.complete || fav.reason === 'known';
  if (!favOk) db.ttPartial = 1;
  // Niets gelezen terwijl er wel favorieten waren: de rest heeft dan ook geen zin.
  if (!fav.tiles.length && (!favOk || ttPosts().some(p => p.ttSeen))) throw new Error(`favorieten niet gelezen: ${fav.why || 'TikTok toonde niets'}.`);
  for (const t of fav.tiles) { if (sync.stop) return { added }; await take(t, null); }
  await drain();
  if (fav.reason === 'hidden') throw new Error(`favorieten niet helemaal gelezen (${fav.tiles.length} gezien): ${fav.why}.`);
  if (favOk) delete db.ttPartial;   // pas als alles ook verwerkt is
  // Favorieten helemaal gelezen: wat niet langs kwam is geen favoriet meer; niet elke sync opnieuw alles doorlopen.
  if (fav.complete) for (const p of ttPosts()) if (p.ttSeen && !p.ttk) p.ttk = 1;

  times.step('TikTok: collecties');
  // Collecties, gegroepeerd op naam.
  const byName = new Map();
  for (const c of collections || []) {
    const g = byName.get(c.name) || { name: c.name, count: 0, list: [] };
    g.count += c.count || 0; g.list.push(c);
    byName.set(c.name, g);
  }
  const rows = [];
  let blind = 0;
  for (const g of byName.values()) {
    if (sync.stop) break;
    if (!db.collections.includes(g.name)) db.collections.push(g.name);
    const mine = () => ttPosts().filter(p => p.collections.includes(g.name));
    // Aantal klopt al: alleen de bovenkant lezen (nieuwste eerst) tot 12 bekende op rij. Niet helemaal overslaan:
    // een video eruit en een andere erin houdt het aantal gelijk, en dan miste de nieuwe (Food, 8 dec 2026).
    const quick = incremental && g.count && mine().length === g.count && mine().every(p => p.thumb || p.hidden);
    // Snelle sync: collectie met hetzelfde aantal helemaal overslaan (geen pagina openen); de grondige leest de bovenkant.
    if (quick && !deep) continue;
    const known = quick ? mine().map(p => p.vid) : null;
    let seen = new Set(), complete = true;
    const readAll = async (known) => {
      seen = new Set(); complete = true;
      for (const c of g.list) {
        if (sync.stop) break;
        await politePause();
        progress(-1, `tiktok-collectie ${g.name}`);
        const url = c.url || `${profile}/collection/${encodeURIComponent(c.name)}-${c.id}`;
        const r = await extCall('ttList', known ? { url, known } : { url }, TT_LONG);
        complete = complete && r.complete;
        // Twee keer vastgelopen of drie keer achter elkaar leeg: dan lukt de rest ook niet, en elke poging kost een minuut.
        blind = !r.tiles.length && (r.reason === 'stuck' || c.count > 0) ? blind + (r.reason === 'stuck' ? 1.5 : 1) : 0;
        if (blind >= 3) throw new Error(`collecties niet gelezen: ${r.why || 'TikTok toonde niets'}.`);
        for (const t of r.tiles) { if (sync.stop) break; seen.add('tt:' + t.vid); await take(t, g.name); }
        await drain();
      }
    };
    await readAll(known);
    // Snelle check vond iets nieuws, maar het aantal klopt nu niet meer: er is ook iets uit. Dan alsnog helemaal lezen.
    if (known && !complete && !sync.stop && mine().length !== g.count) await readAll(null);
    const row = { name: g.name, src: 'tt', ig: g.count, local: mine().length };
    if (complete && !collsPartial && !sync.stop) {   // lijst half gelezen: een tweede collectie met deze naam kan ontbreken
      row.seen = seen.size;
      const extra = mine().filter(p => !seen.has(p.code));
      if (safeToRemove(extra.length, row.local, seen.size, g.count)) {
        extra.forEach(p => setColl(p, g.name, false));
        row.removed = extra.map(p => p.vid);
        row.local -= extra.length;
        row.extra = [];
      } else row.extra = extra.map(p => p.vid);
    }
    rows.push(row);
  }
  if (check) check.colls.push(...rows);
  if (sync.stop) return { added };
  times.step('TikTok: fotoposts');
  // Fotoposts (carousels): de afbeeldingen van hun eigen pagina, hooguit 30 per sync.
  let photoFail = 0;
  const photos = ttPosts().filter(needsSlides).slice(0, 30);
  for (const p of photos) {
    if (sync.stop) break;
    await politePause();
    progress(-1, `tiktok-fotopost ${p.owner || p.vid}`);
    try {
      const r = await extCall('ttPhotos', { url: `https://www.tiktok.com/@${p.owner}/photo/${p.vid}` }, TT_LONG);
      if (!(await makeSlides(p, r.images || []))) photoFail++;
    } catch (e) {
      if (e.limit || e.upload || ['hidden', 'stuck'].includes(e.code) || e.code === 'closed' || e.code === 'login') throw e;
      photoFail++;
    }
  }
  if (photoFail) sync.ttPhotoNote = `${photoFail} tiktok-fotoposts zonder slides`;
  // Niet tot het einde van de favorieten gekomen: niet als klaar markeren, dan loopt de volgende sync alles door.
  if (!favOk) throw new Error(`favorieten niet helemaal gelezen (${fav.tiles.length} gezien${fav.why ? ', ' + fav.why : ''}); de volgende sync probeert het opnieuw.`);
  db.ttSyncedAt = Date.now();
  return { added };
}

/* ---------- Render ---------- */
const MONTHS = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
function fmtDate(ms, long = false) {
  if (!ms) return '';
  const d = new Date(ms);
  if (long) return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  return d.getFullYear() === new Date().getFullYear() ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const typeLabel = { reel: 'reel', p: 'post', tv: 'video', video: 'video', short: 'short', tiktok: 'video' };
const seg = (p) => p.type === 'reel' ? 'reel' : p.type === 'tv' ? 'tv' : 'p';
const postUrl = (p) => p.src === 'yt' ? (p.type === 'short' ? `https://www.youtube.com/shorts/${p.vid}` : `https://www.youtube.com/watch?v=${p.vid}`)
  : p.src === 'tt' ? (p.url || `https://www.tiktok.com/@/video/${p.vid}`)
  : `https://www.instagram.com/${seg(p)}/${p.code}/`;
const embedUrl = (p) => postUrl(p) + 'embed/';
const firstLine = (s) => (s || '').split('\n').map(x => x.trim()).find(Boolean) || '';

function visiblePosts() { return Object.values(state.db.posts).filter(p => !p.hidden); }
function inView(p) {
  if (state.view === 'all') return true;
  if (state.view === '__none') return !p.collections.length && !p.src;
  return inColl(p, state.view);
}
// Eén willekeurige rang per post tot de gebruiker opnieuw schudt.
const shuffleRanks = new Map();
function matchesIn(scope) {
  const terms = state.q.toLowerCase().split(/\s+/).filter(Boolean).map(t => t.replace(/^[#@]/, ''));
  let arr = visiblePosts().filter(scope);
  if (state.tag) arr = arr.filter(p => p.tags.includes(state.tag));
  if (state.cf.length || state.lf.length) arr = arr.filter(passesFacets);
  if (terms.length) arr = arr.filter(p => { const hay = hayOf(p); return terms.every(t => hay.includes(t)); });
  if (state.like || state.vq) {
    if (needClip()) return [];
    return state.like ? rankLike(arr) : rankText(arr);
  }
  return arr;
}
function computeList() {
  feedPos = feedDates(state.db);
  const arr = matchesIn(inView);
  if (state.like || state.vq) return arr;
  if (state.sort === 'shuffle') {
    for (const p of arr) if (!shuffleRanks.has(p.code)) shuffleRanks.set(p.code, Math.random());
    return arr.sort((a, b) => shuffleRanks.get(a.code) - shuffleRanks.get(b.code));
  }
  const by = {
    new: byNew,
    old: (a, b) => byNew(b, a),
    owner: (a, b) => (a.owner || '~').localeCompare(b.owner || '~') || byNew(a, b),
    edited: (a, b) => (b.editedAt || 0) - (a.editedAt || 0) || byNew(a, b),
    color: (a, b) => colorKey(a) - colorKey(b) || byNew(a, b),
  }[state.sort];
  return arr.sort(by);
}
function viewName() {
  if (state.view === 'all') return 'alles';
  if (state.view === '__none') return 'zonder collectie';
  return state.view;
}

const pinned = new Set(store.get('pinned', []));
// Ook bestaande previews krijgen de snelkoppelingen één keer. Losmaken blijft mogelijk.
if (!store.get('initialPins', false)) {
  pinned.add('Video inspiratie');
  pinned.add('Animatie inspiratie');
  store.set('pinned', [...pinned]);
  store.set('initialPins', true);
}
let folded = store.get('folded', null);
function renderRail() {
  const posts = visiblePosts();
  const rows = [['all', 'alles', posts.length]];
  for (const c of state.db.collections) rows.push([c, c, posts.filter(p => inColl(p, c)).length]);
  const none = posts.filter(p => !p.collections.length && !p.src).length;
  if (none && state.db.collections.length) rows.push(['__none', 'zonder collectie', none]);
  if (!rows.some(r => r[0] === state.view)) state.view = 'all';
  const nav = $('#colls');
  const fixed = [], rest = [];
  for (const [id, label, n] of rows) {
    const current = id === state.view;
    const button = `<button class="${current ? 'on' : ''}" data-view="${esc(id)}" aria-current="${current}"><span>${esc(label)}</span><span class="n">${n}</span></button>`;
    if (id === 'all') { fixed.push(button); continue; }
    if (id === '__none') {
      rest.push(`<div class="coll-row">${button}</div>`);
      continue;
    }
    const pin = pinned.has(id);
    const action = esc(label + (pin ? ' losmaken' : ' vastzetten'));
    const row = `<div class="coll-row${pin || current ? ' keep' : ''}">${button}<button class="pin" data-pin="${esc(id)}" aria-pressed="${pin}" aria-label="${action}" title="${action}">${pin ? '★' : '☆'}</button></div>`;
    (pin ? fixed : rest).push(row);
  }
  const closed = folded ?? rest.length > 8;
  nav.classList.toggle('folded', closed);
  const remaining = rest.length - (none && state.db.collections.length ? 1 : 0);
  const toggle = rest.length ? `<button id="collToggle" aria-expanded="${!closed}"><span>collecties${remaining ? ` (${remaining})` : ''}</span><span>${closed ? '+' : '−'}</span></button>` : '';
  nav.innerHTML = fixed.join('') + toggle + rest.join('');
  requestAnimationFrame(revealActiveColl);

  const counts = new Map();
  for (const p of posts.filter(inView)) for (const t of p.tags) counts.set(t, (counts.get(t) || 0) + 1);
  if (state.tag && !counts.has(state.tag)) state.tag = null;
  const tags = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  $('#tags').innerHTML = tags.map(([t, n]) =>
    `<button class="${t === state.tag ? 'on' : ''}" data-tag="${esc(t)}"><span>#${esc(t)}</span><span class="n">${n}</span></button>`).join('');
  $('#tagList').innerHTML = [...allTags()].map(t => `<option value="${esc(t)}">`).join('');
}
function allTags() { const s = new Set(); for (const p of Object.values(state.db.posts)) p.tags.forEach(t => s.add(t)); return s; }

function tileHtml(p, i) {
  const name = who(p);
  return `<button class="tile" data-i="${i}" aria-label="${esc(name)}">
    ${cropHtml(p)}
    ${p.note ? '<i class="mark-note" title="heeft notitie"></i>' : ''}
    ${p.mt === 8 || p.n > 1 || p.photo ? `<span class="multi" title="carousel${p.n ? ' met ' + p.n + ' onderdelen' : ''}"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="4.5" width="10" height="10" rx="1"/><path d="M4.5 1.5h10v10"/></svg>${p.n || ''}</span>` : ''}
    ${p.src === 'yt' && p.w > p.h && !p.gone ? '<span class="land" title="liggende video">16:9</span>' : ''}
    <figcaption><b>${esc(name)}</b><span>${esc(firstLine(p.caption) || p.tags.map(t => '#' + t).join(' '))}</span></figcaption>
  </button>`;
}
function cropHtml(p) {
  const name = esc(who(p));
  if (p.gone) return `<div class="crop gone"><span class="ph">${name}<br>niet meer beschikbaar</span></div>`;
  // TikTok zonder thumbnail (nog niet gesynct): een kaart zonder iframe. Een speler per tegel laat TikTok (Akamai) blokkeren.
  if (p.src === 'tt' && !p.thumb) return `<div class="crop ttcard"><span class="ph">tiktok${savedOf(p) ? `<br>${fmtDate(savedOf(p))}` : ''}</span><i class="tt-play" aria-hidden="true"></i></div>`;
  if (p.thumb) {
    const u = thumbMem.get(p.thumb);
    return `<div class="crop thumb"><img alt=""${u ? ` class="in" src="${u}"` : ''} data-thumb="${esc(p.thumb)}"><span class="ph">${name}</span></div>`;
  }
  return `<div class="crop"><span class="ph">${name}</span></div>`;
}
function rowHtml(p, i) {
  const cap = firstLine(p.caption);
  return `<li tabindex="0" data-i="${i}">
    <span class="r-owner">${esc(who(p))}</span>
    <span class="r-cap">${p.tags.length ? `<span class="r-tags">${esc(p.tags.map(t => '#' + t).join(' '))}</span> ` : ''}${esc(cap)}</span>
    <span class="r-coll">${esc(p.collections.join(', '))}</span>
    <span class="r-date">${fmtDate(savedOf(p))}</span>
  </li>`;
}

/* ---------- Embeds als beeld ----------
 * De officiële Instagram-embed wordt bijgesneden tot alleen het beeld. De embed meldt zijn hoogte
 * via postMessage (MEASURE); daaruit leiden we de beeldverhouding af en passen de uitsnede aan.
 * Een embed die nooit meet, is een verwijderde of afgeschermde post. */
const HEAD = 57, FOOT = 151;
const arCache = store.get('ar', {});
const goneCache = new Set(store.get('gone', []));
const frames = new Map(); // contentWindow -> { iframe, crop, p, measured }
let arSaveTimer;
function persistFit() {
  clearTimeout(arSaveTimer);
  arSaveTimer = setTimeout(() => { store.set('ar', arCache); store.set('gone', [...goneCache]); }, 800);
}

window.addEventListener('message', (e) => {
  let host = '';
  try { host = new URL(e.origin).hostname; } catch { return; }
  if (!/(^|\.)instagram\.com$/.test(host)) return;
  let d = e.data;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return; } }
  if (!d || d.type !== 'MEASURE' || !d.details) return;
  const rec = frames.get(e.source);
  if (!rec || rec.measured) return;
  rec.measured = true;
  // Het beeld in de embed laadt nét na de meting: even wachten voorkomt een wit vlak.
  if (rec.cached) { setTimeout(() => rec.iframe.classList.add('in'), 1000); return; }
  const a = (d.details.height - HEAD - FOOT) / rec.iframe.offsetWidth;
  if (!(a > 0.3 && a < 2.2)) return;
  arCache[rec.p.code] = Math.round(a * 1000) / 1000;
  goneCache.delete(rec.p.code);
  persistFit();
  fitEmbed(rec.crop, rec.iframe, rec.p, a);
  setTimeout(() => rec.iframe.classList.add('in'), 1000);
});

function setFit(f, w, left, dy) {
  f.style.setProperty('--w', w + 'cqw');
  f.style.setProperty('--l', left + 'cqw');
  f.style.setProperty('--dy', dy + 'cqw');
}
function fitEmbed(crop, f, p, a) {
  // Staande reels staan in de embed als 9:16 binnen een 4:5-vlak (zwarte balken links en rechts).
  const letterbox = p.type !== 'p' && a > 1.18;
  if (crop.classList.contains('big')) {
    crop.style.setProperty('--r', letterbox ? 9 / 16 : 1 / a);
    return letterbox ? setFit(f, 142.22, -21.11, 0) : setFit(f, 100.6, -0.3, 0);
  }
  if (letterbox) return setFit(f, 144, -22, 0.6);
  const w = Math.max(100, 177.78 / a) * 1.03;      // vul de 9:16-tegel
  setFit(f, w, -(w - 100) / 2, Math.max(0, (a * w - 177.78) / 2));
}

function unmountEmbed(crop) {
  $$('.m-shield', crop).forEach(sh => sh.remove());
  const f = crop.querySelector('iframe');
  if (!f) return;
  for (const [win, rec] of frames) if (rec.iframe === f) frames.delete(win);
  f.remove();
}
// Een Instagram-embed start nooit vanzelf. Zeg bij een video waarom je de embed ziet in plaats van onze speler.
// Alleen op desktop (style.css): op de telefoon bestaat de extensie niet.
function embedNote(p, why, help = false) {
  const el = $('#sWhy');
  el.hidden = !why || !(p.type === 'reel' || p.type === 'tv' || p.mt === 2);
  el.textContent = el.hidden ? '' : `Start niet vanzelf: ${why}.`;
  if (el.hidden || !help) return;
  const b = Object.assign(document.createElement('button'), { className: 'text', textContent: 'zo zet je hem aan' });
  b.onclick = () => { openSettings(); $('#xHelp').scrollIntoView({ block: 'center' }); };
  el.append(' ', b);
}
function whyNoVideo(e) {
  if (e.code === 'ext') return 'de extensie is bijgewerkt, herlaad deze pagina';
  if (e.code === 'timeout' || e.code === 'noext') return 'de extensie reageert niet, herlaad deze pagina';
  if (e.code === 'login') return 'log in op instagram.com in deze browser';
  if (e.code === 'rate') return 'instagram weigert even, te veel verzoeken';
  return 'video laden lukt niet' + (e.message ? ': ' + e.message.toLowerCase() : '');
}
function markGone(crop, p) {
  unmountEmbed(crop);
  crop.classList.add('gone');
  const ph = crop.querySelector('.ph');
  if (ph) ph.innerHTML = `${esc(who(p))}<br>niet meer beschikbaar`;
}

function mountEmbed(crop, p, force = false) {
  if (!p || crop.querySelector('iframe')) return;
  if (p.src === 'yt') return crop.classList.contains('big') ? frameBlocked(crop, p) : markGone(crop, p);
  if (p.src === 'tt') return crop.classList.contains('big') ? frameBlocked(crop, p) : undefined;
  if (!force && goneCache.has(p.code)) return markGone(crop, p);
  const f = document.createElement('iframe');
  if (crop.classList.contains('big')) f.allow = 'autoplay; fullscreen; picture-in-picture';
  f.src = embedUrl(p);
  f.tabIndex = -1;
  f.title = who(p);
  f.setAttribute('scrolling', 'no');
  const cached = arCache[p.code];
  const rec = { iframe: f, crop, p, measured: false, cached: !!cached };
  if (cached) fitEmbed(crop, f, p, cached);
  crop.append(f);
  if (crop.classList.contains('big') && isMobile()) {
    // Laat het midden vrij voor de afspeelknop van Instagram, veeg langs de randen.
    for (const edge of ['left', 'right']) {
      const sh = document.createElement('div');
      sh.className = 'm-shield';
      sh.style[edge] = '0';
      crop.append(sh);
    }
  }
  frames.set(f.contentWindow, rec);
  f.addEventListener('load', () => {
    setTimeout(() => {
      if (rec.measured || !f.isConnected) return;
      // Grote viewer: niet als weg onthouden (kan ook netwerk of de extensie zijn), maar de reden tonen.
      if (crop.classList.contains('big')) { unmountEmbed(crop); embedNote(p, ''); frameBlocked(crop, p, crop.dataset.why || 'instagram laat deze post hier niet zien'); return; }
      goneCache.add(p.code); persistFit(); markGone(crop, p);
    }, 7000);
  }, { once: true });
}

const embedIO = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const crop = e.target;
    if (e.isIntersecting) mountEmbed(crop, state.list[+crop.closest('[data-i]').dataset.i]);
    else if (!crop.classList.contains('gone')) unmountEmbed(crop);
  }
}, { rootMargin: '900px 0px' });

function render() {
  if (!state.db) return;
  const ranked = !!(state.like || state.vq);
  $('#sort').hidden = ranked;
  $('#reshuffle').hidden = ranked || state.sort !== 'shuffle';
  $('.zoom').hidden = $('#mCols').hidden = state.mode === 'index';
  renderRail();
  state.list = computeList();
  renderFacets();
  $('#viewTitle').textContent = viewName();
  $('#viewCount').textContent = state.list.length;
  $('#modeWall').classList.toggle('on', state.mode === 'wall');
  $('#modeIndex').classList.toggle('on', state.mode === 'index');
  $('#modeWall').setAttribute('aria-selected', state.mode === 'wall');
  $('#modeIndex').setAttribute('aria-selected', state.mode === 'index');

  embedIO.disconnect();
  thumbIO.disconnect();
  for (const rec of frames.values()) if (!rec.crop.classList.contains('big')) frames.delete(rec.iframe.contentWindow);
  const wall = $('#wall'), index = $('#index');
  wall.hidden = state.mode !== 'wall';
  index.hidden = state.mode !== 'index';
  if (state.mode === 'wall') {
    wall.innerHTML = state.list.map(tileHtml).join('');
    index.innerHTML = '';
    $$('.crop', wall).forEach(c => { if (c.classList.contains('thumb')) thumbIO.observe(c); else if (!c.classList.contains('gone')) embedIO.observe(c); });
  } else {
    index.innerHTML = state.list.map(rowHtml).join('');
    wall.innerHTML = '';
  }

  const empty = $('#empty');
  if (!state.list.length) {
    empty.hidden = false;
    empty.innerHTML = Object.keys(state.db.posts).length
      ? (state.like || state.vq) && (vis.loading || !vis.loaded || (state.vq && !vis.tq.has(state.vq)))
        ? '<h2>Beeldmodel laden…</h2>'
      : state.like && !vis.vecs.has(state.like)
        ? '<h2>Nog geen vingerafdruk</h2><p>Deze post heeft nog geen vingerafdruk van het beeldmodel.</p>'
      : noResults()
      : `<h2>Nog leeg</h2><p>Sleep je Instagram-export (.zip) hierheen, of kies <b>importeer</b> linksonder.
         Vraag de export aan via Accountcentrum → Je informatie downloaden → Opgeslagen → JSON.</p>`;
  } else empty.hidden = true;
}
function noResults() {
  const other = state.view === 'all' ? 0 : matchesIn(() => true).length;
  const filters = state.cf.length || state.lf.length || state.tag || state.like || state.vq;
  const actions = [];
  if (other) actions.push(`<button class="text" data-everywhere="1">zoek in alles (${other})</button>`);
  if (state.q.trim()) actions.push('<button class="text" data-rm-q="1">wis zoekopdracht</button>');
  if (filters) actions.push('<button class="text" data-clear="1">wis alles</button>');
  if (!actions.length && state.view !== 'all') actions.push('<button class="text" data-everywhere="1">toon alles</button>');
  return `<h2>Niets gevonden</h2><p>Geen posts${state.q.trim() ? ' voor „' + esc(state.q.trim()) + '”' : ''}${filters ? ' met deze filters' : ''} in ${esc(viewName())}.</p><div class="row">${actions.join('')}</div>`;
}
function showEmptyHint() { render(); }

/* ---------- Peek (index) ---------- */
let peekTimer = null, peekCode = null;
function showPeek(i, x, y) {
  const p = state.list[i]; if (!p) return;
  const peek = $('#peek');
  peek.hidden = false;
  placePeek(x, y);
  if (peekCode === p.code) return;
  clearTimeout(peekTimer);
  peekTimer = setTimeout(() => {
    peekCode = p.code;
    const crop = $('.crop', peek);
    unmountEmbed(crop);
    crop.outerHTML = cropHtml(p);
    const fresh = $('.crop', peek);
    if (p.thumb) showThumb(fresh, p); else if (!p.gone) mountEmbed(fresh, p);
  }, 120);
}
function placePeek(x, y) {
  const peek = $('#peek'); const w = 190, h = w * 16 / 9;
  let left = x + 28, top = y - h / 2;
  if (left + w > innerWidth - 12) left = x - w - 28;
  top = Math.max(12, Math.min(innerHeight - h - 12, top));
  peek.style.left = left + 'px'; peek.style.top = top + 'px';
}
function hidePeek() { clearTimeout(peekTimer); $('#peek').hidden = true; }

/* ---------- Geschiedenis ----------
 * Elke collectie, tag of weergave is een stap in de browsergeschiedenis, net als een geopende post.
 * Zo gaat de terugknop (ook de veeggebaar op mobiel) naar de vorige stap in plaats van de site uit. */
let fromHistory = false;
const navState = () => ({ q: state.q, view: state.view, tag: state.tag, mode: state.mode, cf: [...state.cf], lf: [...state.lf], like: state.like, vq: state.vq });
const navKey = (st) => JSON.stringify([st.q || '', st.view || 'all', st.tag || null, st.mode || '', st.cf || [], st.lf || [], st.like || null, st.vq || null]);
function navUrl(st, code) {
  const q = new URLSearchParams();
  if (st.q) q.set('q', st.q);
  if (st.view && st.view !== 'all') q.set('c', st.view);
  if (st.tag) q.set('t', st.tag);
  if (st.mode === 'index') q.set('m', 'index');
  if (st.cf && st.cf.length) q.set('k', st.cf.join(','));
  if (st.lf && st.lf.length) q.set('l', st.lf.join('|'));
  if (st.like) q.set('s', st.like);
  if (st.vq) q.set('v', st.vq);
  const qs = q.toString();
  if (location.protocol === 'file:') return '#?' + qs + (code ? '#' + code : '');
  return location.pathname + (qs ? '?' + qs : '') + (code ? '#' + code : '');
}
function pushNav() {
  if (fromHistory) return;
  const st = navState();
  const cur = history.state || {};
  if (navKey(cur) === navKey(st) && !cur.post) return;
  history.pushState(st, '', navUrl(st));
}
function initNav() {
  const q = new URLSearchParams(location.protocol === 'file:' ? location.hash.slice(2).split('#')[0] : location.search);
  setQuery(q.get('q') || '');
  if (q.has('c')) state.view = q.get('c');
  if (q.has('t')) state.tag = q.get('t');
  if (q.get('m') === 'index') state.mode = 'index';
  if (q.get('k')) state.cf = q.get('k').split(',').filter(Boolean);
  if (q.get('l')) state.lf = q.get('l').split('|').filter(Boolean);
  state.like = q.get('s') || null;
  state.vq = q.get('v') || null;
  history.replaceState(navState(), '', navUrl(navState()));
}
window.addEventListener('popstate', (e) => {
  if (!state.db) return;
  const st = e.state || { view: 'all', tag: null, mode: state.mode };
  fromHistory = true;
  try {
    const changed = navKey({ ...st, mode: st.mode || state.mode }) !== navKey(navState());
    if (!$('#screen').hidden && !st.post) closeScreen(!changed);
    setQuery(st.q || '');
    state.view = st.view || 'all'; state.tag = st.tag || null;
    state.cf = [...(st.cf || [])]; state.lf = [...(st.lf || [])];
    state.like = st.like || null; state.vq = st.vq || null;
    if (st.mode) state.mode = st.mode;
    store.set('view', state.view);
    if (changed) { render(); scrollTo({ top: 0 }); }
    if (st.post) {
      if (changed || !state.list.length) state.list = computeList();
      const i = state.list.findIndex(p => p.code === st.post);
      if (i >= 0) openPost(i);
    }
  } finally { fromHistory = false; }
});

/* ---------- Screening ---------- */
function openPost(i) {
  const p = state.list[i];
  if (!p) return;
  if (!fromHistory) {
    const st = { ...navState(), post: p.code };
    if ((history.state || {}).post) history.replaceState(st, '', navUrl(st, p.code));
    else history.pushState(st, '', navUrl(st, p.code));
  }
  hidePeek();
  state.openIdx = i;
  const scr = $('#screen');
  const wasHidden = scr.hidden;
  scr.hidden = false;
  document.body.style.overflow = 'hidden';
  if (wasHidden) state.viewEdited = false;
  scr.classList.remove('sheet'); $('#sSheet').setAttribute('aria-expanded', 'false');
  const crop = $('#sCrop');
  if (crop.dataset.code !== p.code) setupStage(p);
  for (const n of [state.list[i + 1], state.list[i - 1]]) if (n && n.thumb) thumbUrl(n.thumb).catch(() => {});
  $('#sOwner').textContent = who(p);
  $('#sOwner').href = ownerUrl(p);
  $('#sMeta').textContent = `${p.src ? SRC_NAME[p.src] + ' ' : ''}${typeLabel[p.type] || 'post'}${p.dur ? ', ' + fmtDur(p.dur) : ''}${savedOf(p) ? ', opgeslagen ' + fmtDate(savedOf(p), true) : ''}`;
  renderScreenColls(p);
  renderScreenExtras(p);
  $('#sCaption').textContent = p.caption || '';
  $('#sNote').value = p.note || '';
  $('#sOpen').href = postUrl(p);
  $('#sOpen').textContent = `open in ${SRC_NAME[srcOf(p)]}`;
  $('#sPos').textContent = `${i + 1} van ${state.list.length}`;
  $('#sMPos').textContent = `${i + 1} / ${state.list.length}`;
  if (isMobile()) scr.style.setProperty('--peek', Math.ceil(38 + $('.s-head').offsetHeight) + 'px');
  $('#sPrev').disabled = i === 0;
  $('#sNext').disabled = i === state.list.length - 1;
  renderScreenTags(p);
  if (wasHidden) $('#sClose').focus({ preventScroll: true });
}
function renderScreenTags(p) {
  $('#sTags').innerHTML = p.tags.map(t => `<button class="text" data-rm="${esc(t)}" title="verwijder tag">#${esc(t)}</button>`).join('');
}
function closeScreen(rerender = true) {
  // Gesloten via knop of Esc: de geschiedenisstap van de post terugnemen.
  if (!fromHistory && (history.state || {}).post) { history.back(); return; }
  const i = state.openIdx;
  $('#screen').hidden = true;
  document.body.style.overflow = '';
  stageToken++; destroyPlayer();
  embedNote(null, '');
  const crop = $('#sCrop'); unmountEmbed(crop); crop.innerHTML = ''; crop.dataset.code = '';
  state.openIdx = -1;
  // Alleen opnieuw tekenen als er iets is bewerkt; anders blijft het grid staan (geen flits, geen sprong).
  if (rerender && state.viewEdited) {
    const y = scrollY; render(); scrollTo(0, y);
  }
  $(`[data-i="${i}"]`)?.focus({ preventScroll: true });
}
function currentPost() { return state.list[state.openIdx]; }
function editPost(fn) {
  const p = currentPost(); if (!p) return;
  fn(p); p.editedAt = Date.now(); state.viewEdited = true; markDirty();
}
const isMobile = () => matchMedia('(max-width: 900px)').matches;

/* Mobiel: de buurpost die tijdens het vegen meeschuift. Zelfde maat en thumbnail als de post straks heeft. */
function ghostFill(p) {
  const g = $('#sGhost');
  g.dataset.code = p ? p.code : '';
  if (!p) { g.innerHTML = ''; return; }
  const r = p.w && p.h ? p.w / p.h : (p.type === 'p' ? 0.8 : 9 / 16);
  const card = p.src === 'tt' && !p.thumb;
  g.innerHTML = `<div class="crop big${card ? ' ttcard' : ''}" style="--r:${r}">${card ? '<i class="tt-play"></i>' : ''}</div>`;
  if (!p.thumb) return;
  const put = (u) => { if (g.dataset.code !== p.code) return; const img = new Image(); img.alt = ''; img.src = u; g.firstElementChild?.append(img); };
  const u = thumbMem.get(p.thumb);
  if (u) put(u); else thumbUrl(p.thumb).then(put).catch(() => {});
}
/* Mobiel: horizontaal vegen over de wall of index = vorige of volgende collectie, in de volgorde van de strook.
 * touch-action: pan-y op .stage laat verticaal scrollen bij de browser; horizontaal komt hier binnen. */
function setupWallSwipe() {
  const stage = $('.stage');
  let d = null, swallow = false;
  const views = () => [...$('#colls').querySelectorAll('[data-view]')].map(b => b.dataset.view);
  const targets = () => [$('#wall'), $('#index')];
  const move = (x, anim) => targets().forEach(el => {
    el.style.transition = anim ? 'transform .22s cubic-bezier(.2, .7, .2, 1), opacity .22s' : 'none';
    el.style.transform = x ? `translateX(${x}px)` : '';
    el.style.opacity = x ? String(Math.max(.35, 1 - Math.abs(x) / innerWidth)) : '';
  });
  stage.addEventListener('pointerdown', (e) => {
    if (!isMobile() || e.pointerType === 'mouse' || !e.isPrimary || e.target.closest('.bar, .active')) return;
    d = { x: e.clientX, y: e.clientY, t: performance.now(), dx: 0, on: false, id: e.pointerId };
  });
  stage.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.on) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { d = null; return; }   // verticaal: gewoon scrollen
      if (Math.abs(dx) < 12) return;
      d.on = true;
    }
    const list = views(), i = list.indexOf(state.view);
    // Aan het begin of eind van de strook: weerstand, geen wissel.
    const edge = (dx > 0 && i <= 0) || (dx < 0 && i >= list.length - 1);
    d.dx = edge ? dx / 4 : dx;
    move(d.dx, false);
  });
  const end = (e) => {
    if (!d || e.pointerId !== d.id) return;
    const { dx, on, t } = d; d = null;
    if (!on) return;
    swallow = true; setTimeout(() => { swallow = false; }, 350);
    const list = views(), i = list.indexOf(state.view);
    const fast = Math.abs(dx) / (performance.now() - t) > 0.5 && Math.abs(dx) > 40;
    const j = (Math.abs(dx) > innerWidth * 0.25 || fast) ? i + (dx < 0 ? 1 : -1) : i;
    if (j === i || j < 0 || j >= list.length) { move(0, true); return; }
    const w = innerWidth * (dx < 0 ? -1 : 1);
    move(w, true);
    setTimeout(() => {
      setView(list[j]);
      move(-w * 0.4, false);
      requestAnimationFrame(() => requestAnimationFrame(() => move(0, true)));
    }, 180);
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', (e) => { if (d && e.pointerId === d.id) { d = null; move(0, true); } });
  // Na een veeg geen klik op de tegel waar je vinger losliet.
  stage.addEventListener('click', (e) => { if (swallow) { e.stopPropagation(); e.preventDefault(); swallow = false; } }, true);
}
// De actieve collectie in de strook in beeld houden (mobiel: de strook scrolt horizontaal).
function revealActiveColl() {
  if (!isMobile()) return;
  const b = $('#colls .on');
  if (!b) return;
  const strip = $('#colls');
  const left = b.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2;
  strip.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
}
function setupSwipe() {
  const scr = $('#screen'), frame = $('.screen-frame'), ghost = $('#sGhost');
  let drag = null, busy = false, swallow = false;
  const toggleSheet = (open) => {
    scr.classList.toggle('sheet', open);
    $('#sSheet').setAttribute('aria-expanded', String(open));
  };
  $('#sSheet').addEventListener('click', () => toggleSheet(!scr.classList.contains('sheet')));
  $('.s-head').addEventListener('click', (e) => { if (isMobile() && !e.target.closest('a, button')) toggleSheet(!scr.classList.contains('sheet')); });
  $('#sMClose').addEventListener('click', () => closeScreen());
  // Na een veeg geen klik doorlaten (anders start of pauzeert de video); met open vel sluit een tik het vel.
  frame.addEventListener('click', (e) => {
    if (swallow) { e.stopPropagation(); e.preventDefault(); return; }
    if (scr.classList.contains('sheet')) { e.stopPropagation(); e.preventDefault(); toggleSheet(false); }
  }, true);
  frame.addEventListener('pointerdown', (e) => {
    if (!isMobile() || e.pointerType === 'mouse' || busy || scr.classList.contains('sheet')) return;
    if (e.target.closest('.vp-bar, .vp-ui button')) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), axis: null, dir: 0, dy: 0, next: null };
  });
  frame.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.axis) {
      if (Math.hypot(dx, dy) < 8) return;
      drag.axis = Math.abs(dy) > Math.abs(dx) ? 'y' : 'x';
      if (drag.axis === 'y') try { frame.setPointerCapture(e.pointerId); } catch {}
    }
    if (drag.axis !== 'y') return;
    const dir = dy < 0 ? 1 : -1;
    if (dir !== drag.dir) {
      drag.dir = dir; drag.next = state.list[state.openIdx + dir] || null; ghostFill(drag.next);
      // Afstand tussen de middens: de buurpost sluit direct aan op de huidige, ook bij liggende video's.
      const nh = ghost.firstElementChild ? ghost.firstElementChild.offsetHeight : frame.offsetHeight;
      drag.D = Math.min(frame.offsetHeight, $('#sCrop').offsetHeight / 2 + nh / 2 + 28);
    }
    drag.dy = drag.next ? dy : dy * 0.25;   // aan het begin of eind van de lijst: veert terug
    frame.style.transform = `translateY(${drag.dy}px)`;
    ghost.classList.toggle('on', !!drag.next);
    ghost.style.transform = `translateY(${drag.dy + dir * drag.D}px)`;
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag; drag = null;
    if (d.axis !== 'y') return;
    swallow = true; setTimeout(() => { swallow = false; }, 400);
    const v = Math.abs(d.dy) / Math.max(1, performance.now() - d.t);
    const go = !!d.next && e.type !== 'pointercancel' && (Math.abs(d.dy) > d.D * 0.22 || (v > 0.5 && Math.abs(d.dy) > 48));
    busy = true;
    scr.classList.add('anim');
    frame.style.transform = go ? `translateY(${-d.dir * d.D}px)` : '';
    ghost.style.transform = go ? 'translateY(0)' : `translateY(${d.dir * d.D}px)`;
    setTimeout(() => {
      scr.classList.remove('anim');
      if (go) openPost(state.openIdx + d.dir);
      frame.style.transform = '';
      // Eén frame later de buurpost weghalen: dan staat de nieuwe post er al.
      requestAnimationFrame(() => requestAnimationFrame(() => { ghost.classList.remove('on'); ghost.style.transform = ''; busy = false; }));
    }, 270);
  };
  frame.addEventListener('pointerup', end);
  frame.addEventListener('pointercancel', end);
}

/* ---------- Toast ---------- */
let toastTimer;
function toast(msg, ms = 3800) {
  const el = $('#toast'); el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

/* ---------- Instellingen ---------- */
function openSettings() {
  const c = gh() || DEFAULT_GH;
  $('#gOwner').value = c.owner || ''; $('#gRepo').value = c.repo || ''; $('#gBranch').value = c.branch || 'main';
  $('#gToken').value = c.token || '';
  $('#gMsg').textContent = ''; $('#pMsg').textContent = '';
  if (state.db) {
    const all = Object.values(state.db.posts);
    $('#dStats').textContent = `${all.length} posts, ${state.db.collections.length} collecties, ${all.filter(p => p.hidden).length} verborgen.`;
  }
  $('#yClient').value = ytClientId();
  $('#yMsg').textContent = '';
  updateSyncUi();
  $('#aiKey').value = store.get('ak', '');
  $('#aiMsg').textContent = '';
  updateLabelUi();
  updateClipUi();
  $('#settings').showModal();
}
function readGhForm() {
  return { owner: $('#gOwner').value.trim(), repo: $('#gRepo').value.trim(), branch: $('#gBranch').value.trim() || 'main', token: $('#gToken').value.trim() };
}
function ghMsg(t, cls) { const el = $('#gMsg'); el.textContent = t; el.className = 'msg ' + (cls || ''); }

/* ---------- Events ---------- */
function setCols(n) {
  document.documentElement.style.setProperty('--cols', n);
  $('#cols').value = n;
}
// Telefoon: eigen aantal kolommen (2 tot 4), los van de schuifregelaar op desktop.
function setMCols(n) {
  document.documentElement.style.setProperty('--mcols', n);
  $('#mCols').textContent = n + ' kol';
}
// Mobiel: filters en menu klappen open onder de kopregel; er staat er steeds maar één open.
function toggleRailPanel(cls, force) {
  const on = force ?? !document.body.classList.contains(cls);
  for (const [c, id] of [['filters-open', '#btnFilters'], ['menu-open', '#btnMenu']]) {
    const v = c === cls ? on : (on ? false : document.body.classList.contains(c));
    document.body.classList.toggle(c, v);
    $(id).setAttribute('aria-expanded', String(v));
  }
}
function setView(v) { state.view = v; store.set('view', v); state.tag = null; pushNav(); render(); scrollTo({ top: 0 }); }

let qTimer, editingSearch = false;
function setQuery(value) {
  clearTimeout(qTimer);
  editingSearch = false;
  state.q = $('#q').value = value;
}
function commitSearch() {
  clearTimeout(qTimer);
  if (state.q === $('#q').value) return;
  state.q = $('#q').value;
  if (editingSearch) history.replaceState(navState(), '', navUrl(navState()));
  else pushNav();
  editingSearch = true;
  render();
  scrollTo({ top: 0 });
}
function bind() {
  setCols(store.get('cols', 6));
  setMCols(store.get('mcols', 3));
  $('#sort').value = state.sort;

  $('#lockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pw = $('#pw').value;
    if (!state.blob) {
      if (pw.length < 8) return lockMsg('Kies minimaal 8 tekens.', 'err');
      if (pw !== $('#pw2').value) return lockMsg('De wachtwoorden zijn niet gelijk.', 'err');
    }
    await unlock(pw, $('#remember').checked);
    $('#pw').value = ''; $('#pw2').value = '';
  });
  $('#lockSettings').addEventListener('click', openSettings);

  $('#colls').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.view) return setView(b.dataset.view);
    if (b.id === 'collToggle') {
      folded = !$('#colls').classList.contains('folded');
      store.set('folded', folded);
    } else if (b.dataset.pin) {
      const id = b.dataset.pin;
      if (pinned.has(id)) pinned.delete(id); else pinned.add(id);
      store.set('pinned', [...pinned]);
    } else return;
    renderRail();
    const next = b.id ? $('#collToggle') : $$('#colls [data-pin]').find(el => el.dataset.pin === b.dataset.pin);
    (next?.offsetWidth ? next : $('#collToggle'))?.focus({ preventScroll: true });
  });
  $('#tags').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tag]'); if (!b) return;
    state.tag = state.tag === b.dataset.tag ? null : b.dataset.tag; pushNav(); render(); scrollTo({ top: 0 });
  });
  $('#q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(commitSearch, 140); });
  $('#q').addEventListener('blur', () => { commitSearch(); editingSearch = false; });
  $('#q').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) $('#q').blur(); });
  $('#empty').addEventListener('click', onActiveClick);
  $('#help').onclick = () => $('#shortcuts').showModal();
  $('#reshuffle').onclick = () => { shuffleRanks.clear(); render(); scrollTo({ top: 0 }); };
  $('#sort').addEventListener('change', e => {
    state.sort = e.target.value;
    store.set('sort', state.sort);
    if (state.sort === 'shuffle') shuffleRanks.clear();
    render(); scrollTo({ top: 0 });
  });
  $('#cols').addEventListener('input', (e) => { setCols(+e.target.value); store.set('cols', +e.target.value); });
  $('#modeWall').addEventListener('click', () => { state.mode = 'wall'; store.set('mode', 'wall'); pushNav(); render(); });
  $('#modeIndex').addEventListener('click', () => { state.mode = 'index'; store.set('mode', 'index'); pushNav(); render(); });

  $('#wall').addEventListener('click', (e) => { const t = e.target.closest('.tile'); if (t) openPost(+t.dataset.i); });
  const idx = $('#index');
  idx.addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) openPost(+li.dataset.i); });
  idx.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const li = e.target.closest('li'); if (li) openPost(+li.dataset.i); } });
  idx.addEventListener('mousemove', (e) => {
    const li = e.target.closest('li');
    if (!li) return hidePeek();
    showPeek(+li.dataset.i, e.clientX, e.clientY);
  });
  idx.addEventListener('mouseleave', hidePeek);

  $('#sClose').addEventListener('click', () => closeScreen());
  setupSwipe();
  setupWallSwipe();
  $('#sPrev').addEventListener('click', () => openPost(state.openIdx - 1));
  $('#sNext').addEventListener('click', () => openPost(state.openIdx + 1));
  $('#sColls').addEventListener('click', (e) => {
    const no = e.target.closest('[data-acno]');
    if (no) {
      const c = no.dataset.acno;
      editPost(p => { p.acNo = [...new Set([...(p.acNo || []), c])]; });
      invalidateHay();
      renderScreenColls(currentPost());
      toast(`Niet meer automatisch in ${c}.`, 1800);
      return;
    }
    const b = e.target.closest('[data-view]');
    if (!b) return;
    fromHistory = true; closeScreen(false); fromHistory = false;
    history.replaceState(navState(), '', navUrl(navState()));
    setView(b.dataset.view);
  });
  $('#sNote').addEventListener('input', (e) => editPost(p => { p.note = e.target.value; }));
  $('#sTagIn').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ',') return;
    e.preventDefault();
    const t = e.target.value.trim().replace(/^#/, '').toLowerCase().replace(/\s+/g, '-');
    if (!t) return;
    editPost(p => { if (!p.tags.includes(t)) p.tags.push(t); });
    e.target.value = '';
    renderScreenTags(currentPost());
    renderRail();
  });
  $('#sTags').addEventListener('click', (e) => {
    const x = e.target.closest('[data-rm]'); if (!x) return;
    editPost(p => { p.tags = p.tags.filter(t => t !== x.dataset.rm); });
    renderScreenTags(currentPost());
    renderRail();
  });
  $('#sCopy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(postUrl(currentPost())); toast('Link gekopieerd.'); } catch { toast('Kopiëren lukte niet.'); }
  });
  $('#sHide').addEventListener('click', () => {
    editPost(p => { p.hidden = true; });
    const i = state.openIdx;
    state.list = computeList();
    if (state.list.length) { $('#sCrop').dataset.code = ''; openPost(Math.min(i, state.list.length - 1)); } else closeScreen();
    toast('Verborgen. Terugzetten kan in instellingen.');
  });

  document.addEventListener('keydown', (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
    if (e.key === '?' && !typing && state.db && !$('#settings').open && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      if (!e.repeat) $('#shortcuts').open ? $('#shortcuts').close() : $('#shortcuts').showModal();
      return;
    }
    if ($('#shortcuts').open) return;
    if (!$('#screen').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); if (typing) document.activeElement.blur(); else closeScreen(); }
      else if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && e.key === 's' && vis.vecs.has(state.list[state.openIdx]?.code)) { e.preventDefault(); likeFromScreen(state.list[state.openIdx].code); }
      else if (!typing && !e.metaKey && !e.ctrlKey && playerKey(e)) { /* afgehandeld door de speler */ }
      else if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && slideKey(e)) { e.preventDefault(); }
      else if (!typing && e.key === 'ArrowLeft' && state.openIdx > 0) openPost(state.openIdx - 1);
      else if (!typing && e.key === 'ArrowRight' && state.openIdx < state.list.length - 1) openPost(state.openIdx + 1);
      return;
    }
    if (e.key === '/' && !typing && state.db && !$('#settings').open) { e.preventDefault(); $('#q').focus(); }
    if (e.key === 'Escape' && document.activeElement === $('#q')) { e.preventDefault(); setQuery(''); pushNav(); render(); $('#q').blur(); }
  });

  // Import
  $('#btnImport').addEventListener('click', () => $('#file').click());
  $('#dImport').addEventListener('click', () => $('#file').click());
  $('#file').addEventListener('change', async (e) => { await importFiles(e.target.files); e.target.value = ''; });
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { if (!state.db || !e.dataTransfer?.types.includes('Files')) return; dragDepth++; $('#drop').hidden = false; });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').hidden = true; } });
  window.addEventListener('dragover', (e) => { if (state.db) e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (!state.db) return;
    e.preventDefault(); dragDepth = 0; $('#drop').hidden = true;
    await importFiles(e.dataTransfer.files);
  });

  // Filters
  $('#facets').addEventListener('click', onFacetClick);
  $('#active').addEventListener('click', onActiveClick);
  $('#btnFilters').addEventListener('click', () => toggleRailPanel('filters-open'));
  $('#btnMenu').addEventListener('click', () => toggleRailPanel('menu-open'));
  $('.rail-actions').addEventListener('click', (e) => { if (e.target.closest('button')) toggleRailPanel('menu-open', false); });
  $('#mCols').addEventListener('click', () => {
    const n = { 2: 3, 3: 4, 4: 2 }[store.get('mcols', 3)] || 3;
    store.set('mcols', n); setMCols(n);
  });
  $('#screen').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sf], [data-hex], [data-like]');
    if (!b) return;
    if (b.dataset.like) { likeFromScreen(b.dataset.like); return; }
    if (b.dataset.hex) {
      try { await navigator.clipboard.writeText(b.dataset.hex); toast(`${b.dataset.hex} gekopieerd.`); } catch { toast('Kopiëren lukte niet.'); }
      return;
    }
    filterFromScreen(b.dataset.sf, b.dataset.v);
  });
  // Beeldmodel
  $('#clipToggle').addEventListener('click', () => {
    if (clipOn()) { store.del('clip'); vis.stop = true; updateClipUi(); return; }
    store.set('clip', true); updateClipUi(); $('#settings').close(); runEmbedding();
  });
  // AI-labels
  $('#aiRun').addEventListener('click', () => { $('#settings').close(); runLabeling(); });
  $('#aiSave').addEventListener('click', () => {
    const k = $('#aiKey').value.trim();
    if (k) store.set('ak', k); else store.del('ak');
    $('#aiMsg').textContent = k ? 'Sleutel bewaard in deze browser.' : 'Sleutel verwijderd.';
    $('#aiMsg').className = 'msg ok';
  });

  // Sync
  $('#btnSync').addEventListener('click', onSyncButton);
  $('#syncMenu').addEventListener('click', (e) => { const b = e.target.closest('[data-sync]'); if (b && !b.disabled) startSync(b.dataset.sync); });
  document.addEventListener('click', (e) => { if (!$('#syncMenu').hidden && !e.target.closest('#syncMenu, #btnSync')) toggleSyncMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#syncMenu').hidden) toggleSyncMenu(false); }, true);
  $('#ySave').addEventListener('click', () => {
    const id = $('#yClient').value.trim();
    if (id && !/\.apps\.googleusercontent\.com$/.test(id)) { $('#yMsg').textContent = 'Dit lijkt geen client-ID. Die eindigt op .apps.googleusercontent.com.'; $('#yMsg').className = 'msg err'; return; }
    if (id) state.db.ytClient = id; else delete state.db.ytClient;
    ytAuthState.token = '';
    markDirty(); preloadYt(); updateSyncUi();
    $('#yMsg').textContent = id ? 'Bewaard. Dit geldt voor al je apparaten.' : 'Koppeling verwijderd.';
    $('#yMsg').className = 'msg ok';
  });
  $('#ySync').addEventListener('click', () => { $('#settings').close(); syncYouTube(); });
  $('#xSync').addEventListener('click', () => { $('#settings').close(); runSync(); });
  $('#xAcct').addEventListener('click', () => {
    const a = state.db.igAcct;
    if (sync.running || !a || !a.id) return toast('Bij de volgende Instagram-sync vraagt inspo welk account erbij hoort.');
    state.db.igAcct = { id: '', name: '', at: Date.now(), was: a.id, ...(a.mixed ? { mixed: 1 } : {}) };
    markDirty(); updateSyncUi(); toast('Losgekoppeld. Bij de volgende Instagram-sync vraagt inspo welk account erbij hoort.');
  });
  $('#cStatus').addEventListener('click', (e) => { const b = e.target.closest('[data-restore]'); if (b && !sync.running) restoreRemoved(+b.dataset.restore); });
  $('#xFull').addEventListener('click', () => { if (sync.running) return; delete state.db.syncedAt; delete state.db.ttSyncedAt; delete state.db.deepAt; $('#settings').close(); runSync({ deep: true }); });

  // Instellingen
  $('#btnSettings').addEventListener('click', openSettings);
  $('#gTest').addEventListener('click', async () => {
    const c = readGhForm();
    if (!c.owner || !c.repo || !c.token) return ghMsg('Vul eigenaar, repo en token in.', 'err');
    ghMsg('Bezig met testen…');
    try { const r = await ghTest(c); ghMsg(r.msg, r.ok ? 'ok' : 'err'); } catch (e) { ghMsg('Netwerkfout: ' + e.message, 'err'); }
  });
  $('#gSave').addEventListener('click', async () => {
    const c = readGhForm();
    if (!c.owner || !c.repo || !c.token) return ghMsg('Vul eigenaar, repo en token in.', 'err');
    store.set('gh', c);
    ghMsg('Koppeling bewaard.', 'ok');
    if (state.db) {
      try {
        await pullRemote();
        render(); save();
      } catch (e) { ghMsg('Bewaard, maar ophalen lukte niet: ' + e.message, 'err'); }
    } else {
      const err = await loadBlob();
      showLock(err ? 'Kon de data niet ophalen: ' + err.message : '', !!err);
    }
  });
  $('#dBackup').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(withoutPending(state.db), null, 2)], { type: 'application/json' }));
    a.download = `inspo-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  $('#dUnhide').addEventListener('click', () => {
    let n = 0;
    for (const p of Object.values(state.db.posts)) if (p.hidden) { p.hidden = false; p.editedAt = Date.now(); n++; }
    toast(`${n} posts teruggezet.`); render(); if (n) markDirty();
  });
  $('#pChange').addEventListener('click', () => {
    const pw = $('#pNew').value;
    const el = $('#pMsg');
    if (pw.length < 8) { el.textContent = 'Kies minimaal 8 tekens.'; el.className = 'msg err'; return; }
    state.password = pw;
    if (store.get('pw', null)) store.set('pw', pw);
    $('#pNew').value = '';
    el.textContent = 'Wachtwoord gewijzigd. De data wordt opnieuw versleuteld en opgeslagen.'; el.className = 'msg ok';
    markDirty();
  });
  $('#pLock').addEventListener('click', () => { store.del('pw'); location.reload(); });
}

/* ---------- Start ---------- */
(async function init() {
  bind();
  window.postMessage({ __inspo: 'req', cmd: 'hello' }, location.origin);
  if (preview) {
    $('#lockSettings').hidden = true;
    $('#gOwner').closest('section').hidden = true;
    $('#remember').checked = false;
    $('#lockIntro').after(Object.assign(document.createElement('p'), { className: 'dim small', textContent: 'Lokale preview · geen uploads naar GitHub' }));
  }
  if (!gh()) store.set('gh', { ...DEFAULT_GH });
  // Pas ontgrendelen als de bibliotheek binnen is: anders lijkt inspo een nieuw, leeg dashboard.
  $('#lockBtn').disabled = true;
  lockMsg('Bibliotheek laden…');
  const err = await loadBlob();
  showLock(err ? 'Kon de data niet ophalen: ' + err.message + (state.blob ? '. De lokale kopie wordt gebruikt.' : '.') : '', !!err);
  const pw = store.get('pw', null);
  if (pw && state.blob) await unlock(pw, true);
})();
