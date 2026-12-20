// Task 2: extension/background.js met een nagebootste chrome-API. executeScript voert de func écht uit
// in een headless pagina die TikTok nabootst: tabs die pas na een klik laden, oneindig scrollen en lazy covers.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { launch, test, eq, ok } from './lib.mjs';

const read = (f) => readFileSync(new URL('../extension/' + f, import.meta.url), 'utf8');

// Een nagebootste TikTok-pagina. n video's per lijst, 12 tegels per "pagina", covers pas na in beeld komen.
function fakeTikTok({ url, loggedIn = true, favs = 40, colls = [], collVids = {}, covered = false, locked = false, hang = 0, coverAtEnd = false }) {
  const u = new URL(url);
  const nav = loggedIn ? '<a data-e2e="nav-profile" href="/@me">Profiel</a>' : '<a data-e2e="nav-profile" href="/profile">Profiel</a><button data-e2e="top-login-button">Inloggen</button>';
  const cm = u.pathname.match(/\/collection\/.*-(\d+)$/);
  const list = cm ? (collVids[cm[1]] || []) : Array.from({ length: favs }, (_, i) => String(7700000000000000000n + BigInt(i)));
  const kind = cm ? 'collection' : 'favorites';
  return `<!doctype html><meta charset="utf-8"><body style="margin:0">${nav}<div id="root"></div>
<script>
// covered: venster bedekt, dus onzichtbaar en niets laadt tot het naar voren komt. locked: een melding blokkeert het scrollen.
const COVERED=${JSON.stringify(covered)};
Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>COVERED&&!window.__front?'hidden':'visible'});
if(${JSON.stringify(locked)}){document.documentElement.style.overflow='hidden';window.scrollBy=()=>{};}
const LIST=${JSON.stringify(list)}, COLLS=${JSON.stringify(colls)}, KIND=${JSON.stringify(kind)}, PROFILE=${JSON.stringify(u.pathname === '/@me')};
const root=document.getElementById('root');
let shown=0;
function tile(v,i){return '<div style="height:400px" data-e2e="'+KIND+'-item"><a href="https://www.tiktok.com/@acc'+(i%3)+'/video/'+v+'"><picture><img alt="cap '+v+'  gemaakt door x" src="data:image/gif;base64,R0lGOD" data-real="https://p16.tiktokcdn-eu.com/c/'+v+'~tplv-tiktokx-origin.image?x-expires=1"></picture></a></div>';}
const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){const im=e.target;im.src=im.dataset.real;io.unobserve(im);}}));
let halt=false;
if(${coverAtEnd})Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>halt&&!window.__front?'hidden':'visible'});
function more(){if(${coverAtEnd}&&shown>=24&&!window.__front){halt=true;setTimeout(more,200);return;}const box=document.getElementById('list');if(!box)return;const add=LIST.slice(shown,shown+12);add.forEach((v,j)=>box.insertAdjacentHTML('beforeend',tile(v,shown+j)));shown+=add.length;box.querySelectorAll('img[data-real]').forEach(im=>{if(im.src.startsWith('data:'))io.observe(im);});}
function showFavs(){root.innerHTML='<button data-e2e="sub-tab-posts">Berichten</button><button data-e2e="sub-tab-collections">Collecties</button><div id="list" data-e2e="favorites-item-list"></div>';shown=0;more();
  document.querySelector('[data-e2e="sub-tab-collections"]').onclick=()=>{root.innerHTML='<div data-e2e="collection-item-list">'+COLLS.map(c=>'<div style="height:300px" data-e2e="collection-item"><a href="https://www.tiktok.com/@me/collection/'+encodeURIComponent(c.name)+'-'+c.id+'"><p>'+c.name+'</p><p>'+c.count+(c.count===1?' video':" video's")+'</p></a></div>').join('')+'</div>';};}
if (KIND==='collection'){root.innerHTML='<div id="list" data-e2e="collection-item-list"></div>';more();}
else if (PROFILE){root.innerHTML='<button data-e2e="favorites-tab">Favorieten</button>';document.querySelector('[data-e2e="favorites-tab"]').onclick=()=>{const go=()=>document.visibilityState==='visible'?showFavs():setTimeout(go,100);setTimeout(go,300);};}
addEventListener('scroll',()=>{if(innerHeight+scrollY>=document.documentElement.scrollHeight-50)setTimeout(more,150);});
</script>`;
}

// Nagebootste Instagram: home met profiellink, "Opgeslagen" met een gevirtualiseerde lijst collecties
// (alleen de kaarten rond het scherm staan in de DOM, zoals op de echte pagina).
function fakeInstagram({ url, igColls = [], igLoggedIn = true, igEmpty = false, igCovered = false }) {
  const u = new URL(url);
  if (!igLoggedIn) return '<!doctype html><body><form id="loginForm"><input name="username"></form></body>';
  const nav = '<a href="/testuser/"><img alt="Profielfoto van testuser"></a><a href="/someone/"><img alt="story"></a>';
  if (igEmpty) igColls = [];
  if (!/\/saved\/$/.test(u.pathname)) return `<!doctype html><body>${nav}</body>`;
  return `<!doctype html><meta charset="utf-8"><body style="margin:0">${nav}<a href="/testuser/saved/all-posts/">Alle berichten</a><a href="/testuser/saved/audio/">Audio</a><div id="list"></div>
<script>
if(${igCovered})Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'hidden'});
const C=${JSON.stringify(igColls)}, H=300;
const list=document.getElementById('list'); list.style.height=(C.length*H)+'px'; list.style.position='relative';
function draw(){const a=Math.max(0,Math.floor(scrollY/H)-2), b=Math.min(C.length,Math.ceil((scrollY+innerHeight)/H)+2);
  list.innerHTML=C.slice(a,b).map((c,i)=>'<a style="position:absolute;top:'+((a+i)*H)+'px;height:'+H+'px" href="/testuser/saved/'+c.slug+'/'+c.id+'/"><div>'+c.name+'</div></a>').join('');}
draw(); addEventListener('scroll',draw);
</script>`;
}

// Nagebootste chrome-API rond één Playwright-pagina.
function fakeChrome(page, site) {
  const listeners = new Set();
  const calls = { windows: 0, removed: 0, front: 0, scrolls: 0, fetched: [] };
  const tab = { id: 7, url: '' };
  const load = async (url) => {
    tab.url = url;
    await page.goto('about:blank');   // verse document-context, zoals een echte navigatie
    await page.setContent(/instagram\.com/.test(url) ? fakeInstagram({ url, ...site }) : fakeTikTok({ url, ...site }));
    setTimeout(() => listeners.forEach(l => l(tab.id, { status: 'complete' })), 10);
  };
  const chrome = {
    runtime: { getManifest: () => JSON.parse(read('manifest.json')), onMessage: { addListener() {} } },
    tabs: {
      query: async () => [], get: async (id) => { if (id !== tab.id || calls.removed) throw new Error('weg'); return tab; },
      create: async ({ url }) => { await load(url); return tab; },
      update: async (id, { url }) => { if (url) await load(url); return tab; },
      onUpdated: { addListener: (l) => listeners.add(l), removeListener: (l) => listeners.delete(l) },
    },
    windows: {
      create: async ({ url }) => { calls.windows++; calls.removed = 0; await load(url); return { id: 99, tabs: [tab] }; },
      update: async () => { calls.front++; if (!site.stuck) await page.evaluate(() => { window.__front = true; }); return {}; },
      remove: async () => { calls.removed++; },
    },
    cookies: { get: async ({ name }) => name === 'ds_user_id' && site.igUser ? { value: site.igUser() } : null },
    scripting: {
      executeScript: async ({ func, args = [], world }) => {
        if (world === 'MAIN') {
          // Alleen de Instagram-terugval mag MAIN gebruiken; site.igPage bepaalt wat instagram.com teruggeeft.
          if (!site.igPage) throw new Error('MAIN-wereld is niet toegestaan op TikTok');
          return [{ result: site.igPage }];
        }
        if (site.hang && func.name === 'ttScrollStep' && ++calls.scrolls > site.hang) return new Promise(() => {});   // bevroren tabblad
        const result = await page.evaluate(`(${func.toString()})(...${JSON.stringify(args)})`);
        return [{ result }];
      },
    },
  };
  return { chrome, calls, tab };
}

async function loadBackground(page, site) {
  const { chrome, calls, tab } = fakeChrome(page, site);
  const ctx = { chrome, console, setTimeout, clearTimeout, URL, fetch: async (u) => { calls.fetched.push(u); if (site.igPage && /instagram\.com/.test(u)) return new Response(site.igPage.text, { status: site.igPage.status }); return new Response(new Uint8Array([255, 216, 255]), { headers: { 'content-type': 'image/jpeg' } }); }, btoa, atob, Response };
  ctx.self = ctx;
  ctx.importScripts = (...files) => files.forEach(f => vm.runInContext(read(f), ctx, { filename: f }));
  vm.createContext(ctx);
  vm.runInContext(read('background.js'), ctx, { filename: 'background.js' });
  if (site.hang) { const real = ctx.inTime; ctx.inTime = (p) => real(p, 1500); }   // sneller dan echt (30 s)
  ctx.ttPause = () => new Promise(r => setTimeout(r, 250));   // sneller dan echt (1,2–2,5 s), trager dan het laden in de nep-pagina
  return { h: vm.runInContext('handlers', ctx), calls, tab };
}

export async function run() {
  const browser = await launch();
  const fresh = async (site = {}) => {
    const page = await browser.newPage({ viewport: { width: 900, height: 1000 } });
    return { page, ...(await loadBackground(page, site)) };
  };
  try {
    console.log('background.js — TikTok-commando\'s');
    await test('manifest: versie 1.7.1, TikTok-hosts, tiktok.js aanwezig', async () => {
      const m = JSON.parse(read('manifest.json'));
      eq(m.version, '1.7.1'); ok(m.permissions.includes('cookies'));
      for (const h of ['https://www.tiktok.com/*', 'https://*.tiktokcdn.com/*', 'https://*.tiktokcdn-eu.com/*', 'https://*.tiktokcdn-us.com/*'])
        ok(m.host_permissions.includes(h), 'mist ' + h);
      ok(m.permissions.includes('scripting') && m.permissions.includes('tabs'));
    });
    await test('account: nummer uit de cookie, naam als die er is; elke lijst meldt zijn account; uitgelogd geeft een duidelijke fout', async () => {
      const { h } = await fresh({ igUser: () => '42', igPage: { status: 200, text: JSON.stringify({ status: 'ok', items: [], user: { username: 'testuser' } }) } });
      eq(await h.account({}), { user: '42', name: 'testuser' });
      eq((await h.savedPage({})).acct, '42'); eq((await h.collectionPage({ id: '1' })).acct, '42'); eq((await h.collections({})).acct, '42');
      const b = await fresh({ igUser: () => '7', igPage: { status: 404, text: '{}' } }); eq(await b.h.account({}), { user: '7', name: '' });
      const n = h.__proto__ && b.calls.fetched.length; eq(await b.h.account({ known: '7' }), { user: '7', name: '' }); eq(b.calls.fetched.length, n, 'bekend account: geen extra verzoek');
      const d = await fresh({ igUser: () => '8', igPage: { status: 429, text: '{}' } }); eq(await d.h.account({}), { user: '8', name: '' }, 'naam geweigerd: controle gaat door');
      const c = await fresh({}); let code = ''; try { await c.h.account({}); } catch (e) { code = e.code; } eq(code, 'login');
    });
    await test('ttCollections: profiel + alle collecties, via favorieten → subtab', async () => {
      const colls = Array.from({ length: 34 }, (_, i) => ({ id: String(7300000000000000000n + BigInt(i)), name: 'C' + i, count: i + 1 }));
      const { h, calls } = await fresh({ colls });
      const r = await h.ttCollections({});
      eq(r.profile, 'https://www.tiktok.com/@me');
      eq(r.collections.length, 34); eq(r.partial, false, 'helemaal gelezen');
      eq(r.collections[3], { id: '7300000000000000003', name: 'C3', count: 4, url: 'https://www.tiktok.com/@me/collection/C3-7300000000000000003' });
      eq(calls.windows, 1, 'eigen venster');
    });
    await test('ttCollections: uitgelogd → foutcode login', async () => {
      const { h } = await fresh({ loggedIn: false });
      let code = null;
      try { await h.ttCollections({}); } catch (e) { code = e.code; }
      eq(code, 'login');
    });
    await test('ttList: favorieten helemaal doorlopen, alle covers echt, complete', async () => {
      const { h } = await fresh({ favs: 40 });
      const r = await h.ttList({ url: 'https://www.tiktok.com/@me?tab=favorites' });
      eq(r.tiles.length, 40);
      eq(r.complete, true);
      ok(r.tiles.every(t => /^https:\/\/.*origin\.image/.test(t.cover)), 'covers: ' + r.tiles.filter(t => !t.cover).length + ' leeg');
      eq(r.tiles[0].caption, 'cap 7700000000000000000');
    });
    await test('ttList: incrementeel stopt na 12 bekende op rij', async () => {
      const { h } = await fresh({ favs: 60 });
      const known = Array.from({ length: 60 }, (_, i) => String(7700000000000000000n + BigInt(i))).slice(5);
      const r = await h.ttList({ url: 'https://www.tiktok.com/@me?tab=favorites', known });
      ok(r.tiles.length >= 17 && r.tiles.length < 60, 'gelezen: ' + r.tiles.length);
      eq(r.complete, false);
    });
    await test('ttList: max begrenst', async () => {
      const { h } = await fresh({ favs: 60 });
      const r = await h.ttList({ url: 'https://www.tiktok.com/@me?tab=favorites', max: 20 });
      ok(r.tiles.length >= 20 && r.tiles.length < 60, 'gelezen: ' + r.tiles.length);
    });
    await test('ttList: collectiepagina rechtstreeks op adres', async () => {
      const { h } = await fresh({ collVids: { '7000000000000000203': ['7000000000000000103', '7000000000000000104'] } });
      const r = await h.ttList({ url: 'https://www.tiktok.com/@me/collection/Home-7000000000000000203' });
      eq(r.tiles.map(t => t.vid), ['7000000000000000103', '7000000000000000104']);
      eq(r.complete, true);
    });
    await test('ttList: lege collectie geeft na wachten een lege, complete lijst', async () => {
      const { h } = await fresh({ collVids: {} });
      const r = await h.ttList({ url: 'https://www.tiktok.com/@me/collection/Leeg-123' , wait: 1500 });
      eq(r.tiles.length, 0); eq(r.complete, true);
    });
    await test('ttList: lange lijst (300) wordt helemaal doorlopen, reden "end"', async () => {
      const { h } = await fresh({ favs: 300 });
      const r = await h.ttList({ url: 'https://www.tiktok.com/@me?tab=favorites' });
      eq(r.tiles.length, 300);
      eq([r.complete, r.reason], [true, 'end']);
    });
    await test('ttList: reden "known" bij incrementeel stoppen', async () => {
      const { h } = await fresh({ favs: 60 });
      const known = Array.from({ length: 60 }, (_, i) => String(7700000000000000000n + BigInt(i)));
      eq((await h.ttList({ url: 'https://www.tiktok.com/@me?tab=favorites', known })).reason, 'known');
    });
    await test('TikTok-venster bedekt: naar voren gehaald, daarna gewoon gelezen', async () => {
      const { h, calls } = await fresh({ favs: 30, covered: true });
      const r = await h.ttList({ url: 'https://www.tiktok.com/@me?tab=favorites' });
      eq([r.tiles.length, r.complete], [30, true]); ok(calls.front >= 1 && calls.front <= 2, 'naar voren: ' + calls.front);
    });
    await test('TikTok-venster blijft bedekt: snel stoppen met duidelijke reden', async () => {
      const { h, calls } = await fresh({ favs: 30, covered: true, stuck: true });
      const t = Date.now(); let err = null;
      try { await h.ttList({ url: 'https://www.tiktok.com/@me?tab=favorites' }); } catch (e) { err = e; }
      eq(err && err.code, 'hidden'); ok(/venster/.test(err.message)); ok(Date.now() - t < 15000, 'duurde ' + (Date.now() - t)); ok(calls.front <= 2);
    });
    await test('pagina schuift niet mee: stopt, geeft terug wat er staat en zegt waarom', async () => {
      const { h } = await fresh({ favs: 60, locked: true });
      const r = await Promise.race([h.ttList({ url: 'https://www.tiktok.com/@me?tab=favorites' }), new Promise(x => setTimeout(x, 15000, 'hangt'))]);
      eq([r.tiles && r.tiles.length, r.complete, r.reason], [12, false, 'stuck']); ok(/schuift niet/.test(r.why), r.why);
    });
    await test('venster raakt onderaan bedekt: na naar voren halen opnieuw kijken voor "klaar"', async () => {
      const { h, page, calls } = await fresh({ favs: 40, coverAtEnd: true });
      const r = await h.ttList({ url: 'https://www.tiktok.com/@me?tab=favorites' });
      eq([r.tiles.length, r.complete], [40, true]); eq(calls.front, 1);
    });
    await test('tabblad bevriest halverwege: wat al gelezen is gaat mee', async () => {
      const { h } = await fresh({ favs: 60, hang: 6 });
      const r = await h.ttList({ url: 'https://www.tiktok.com/@me?tab=favorites' });
      ok(r.tiles.length >= 12, 'tegels: ' + r.tiles.length); eq([r.complete, r.reason], [false, 'stuck']); ok(/reageert niet/.test(r.why), r.why);
    });
    await test('collections: venster blijft bedekt → snel klaar, met reden', async () => {
      const { h, calls } = await fresh({ igPage: { status: 404, text: '<!doctype html><html></html>' }, igEmpty: true, igCovered: true, stuck: true });
      const r = await h.collections({}); ok(/bedekt/.test(r.why), r.why); ok(calls.front <= 2); eq(calls.removed, 1);
    });
    await test('venster tijdens de sync gesloten: foutcode closed, geen nieuw venster', async () => {
      const { h, calls } = await fresh({ favs: 40 });
      await h.ttCollections({}).catch(() => {});
      calls.removed = 1;   // gebruiker sluit het venster
      let code = null;
      try { await h.ttList({ url: 'https://www.tiktok.com/@me/collection/X-1' }); } catch (e) { code = e.code; }
      eq(code, 'closed');
      eq(calls.windows, 1, 'geen tweede venster');
    });
    await test('ttClose: sluit het TikTok-venster', async () => {
      const { h, calls } = await fresh({});
      await h.ttCollections({}).catch(() => {});
      await h.ttClose({});
      eq(calls.removed, 1);
    });
    await test('Instagram geeft een inlogpagina (HTML, status 200): foutcode login met duidelijke melding', async () => {
      const { h } = await fresh({ igPage: { status: 200, text: '<!DOCTYPE html><html lang="nl"><body>inloggen</body></html>' } });
      let err = null;
      try { await h.savedPage({}); } catch (e) { err = e; }
      eq(err && err.code, 'login');
      ok(/Log in op instagram\.com/.test(err.message), err.message);
    });
    await test('collections: oude lijst geeft 404 → "Opgeslagen"-pagina lezen, alle 30 ondanks virtualisatie, venster dicht', async () => {
      const igColls = Array.from({ length: 30 }, (_, i) => ({ id: '178000000000000' + String(i).padStart(2, '0'), slug: 'c-' + i, name: i === 3 ? 'Video inspiratie' : 'C ' + i }));
      const { h, calls } = await fresh({ igPage: { status: 404, text: '<!doctype html><html></html>' }, igColls });
      const r = await h.collections({});
      eq(r.collections.length, 30); ok(!r.partial, 'helemaal gelezen');
      eq(r.collections[3], { id: '17800000000000003', name: 'Video inspiratie', count: 0 });
      ok(!r.collections.some(c => /audio|alle/i.test(c.name)), 'geen Audio of Alle berichten');
      eq(calls.windows, 1, 'eigen venster');
      eq(calls.removed, 1, 'venster weer dicht');
    });
    await test('collections: lege "Opgeslagen"-pagina geeft een reden mee', async () => {
      const { h } = await fresh({ igPage: { status: 404, text: '<!doctype html><html></html>' }, igEmpty: true });
      const r = await h.collections({}); eq(r.collections, []); ok(r.why, 'reden');
    });
    await test('collections: "Opgeslagen"-pagina uitgelogd → foutcode login', async () => {
      const { h } = await fresh({ igPage: { status: 404, text: '<!doctype html><html></html>' }, igLoggedIn: false });
      let code = null;
      try { await h.collections({}); } catch (e) { code = e.code; }
      eq(code, 'login');
    });
    await test('bytes: TikTok-CDN toegestaan, andere host geweigerd', async () => {
      const { h, calls } = await fresh({});
      const r = await h.bytes({ url: 'https://p16-common-sign.tiktokcdn-eu.com/a~tplv-tiktokx-origin.image?x=1' });
      ok(r.b64 && r.mime === 'image/jpeg');
      eq(calls.fetched.length, 1);
      let code = null;
      try { await h.bytes({ url: 'https://evil.example.com/a.jpg' }); } catch (e) { code = e.code; }
      eq(code, 'host');
    });
  } finally { await browser.close(); }
}
