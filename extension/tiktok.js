// inspo sync — TikTok-pagina's lezen zoals jij ze ziet, in je eigen ingelogde tabblad.
// Geen API-aanroepen en niets in TikToks eigen code: background.js geeft deze functies via
// chrome.scripting.executeScript({ func }) door aan de geïsoleerde wereld van een tiktok.com-tab.
// Daarom staat elke functie op zichzelf (geen gedeelde helpers). Alle selectors staan alleen hier.
// Opmaak bekeken op 2 december 2026; verandert TikTok iets, dan hoeft alleen dit bestand mee.
'use strict';

/** Eigen profiel-URL uit de navigatie, of null als je niet bent ingelogd. */
function ttProfile() {
  const nav = document.querySelector('[data-e2e="nav-profile"]');
  const href = nav && (nav.getAttribute('href') || (nav.querySelector('a[href]') || {}).getAttribute?.('href'));
  const m = href && href.match(/^\/@([^/?#]+)/);
  return m ? 'https://www.tiktok.com/@' + m[1] : null;
}

/** Alle video-tegels op een favorieten- of collectiepagina, in paginavolgorde en ontdubbeld. */
function ttReadTiles() {
  const nav = document.querySelector('[data-e2e="nav-profile"]');
  const href = nav && (nav.getAttribute('href') || '');
  const login = !!document.querySelector('[data-e2e="top-login-button"]') || !/^\/@/.test(href || '');
  const seen = new Set(), tiles = [];
  for (const el of document.querySelectorAll('[data-e2e="favorites-item"], [data-e2e="collection-item"]')) {
    const a = el.querySelector('a[href*="/video/"], a[href*="/photo/"]');
    const m = a && a.href.match(/\/@([^/?#]+)\/(video|photo)\/(\d+)/);
    if (!m || seen.has(m[3])) continue;
    seen.add(m[3]);
    const img = el.querySelector('img');
    const src = img && img.getAttribute('src');
    const source = el.querySelector('picture source[srcset]');
    // Alleen echte https-adressen. Tegels buiten beeld hebben nog een data:-placeholder (lazy load);
    // ttList leest ze opnieuw zodra ze in beeld zijn geweest.
    const https = (u) => (u && /^https:\/\//.test(u) ? u : '');
    const cover = https(src)
      || https(source ? source.getAttribute('srcset').split(/,\s+/)[0].trim().split(/\s+/)[0] : '')
      || https(img && img.currentSrc);
    const desc = el.querySelector('[data-e2e="collection-item-desc"]');
    const caption = ((desc && desc.textContent) || (img && img.alt) || '')
      .replace(/\s+(gemaakt door|created by|erstellt von)\s[\s\S]*$/i, '').trim();
    // kind: 'photo' = fotopost (carousel), anders een video.
    tiles.push({ vid: m[3], owner: decodeURIComponent(m[1]), caption, cover, kind: m[2] });
  }
  return { login, tiles };
}

/** Het overzicht van je collecties: naam, id en het aantal video's dat TikTok meldt. */
function ttReadCollections() {
  const out = [], seen = new Set();
  for (const a of document.querySelectorAll('[data-e2e="collection-item-list"] a[href*="/collection/"]')) {
    const m = a.href.match(/\/collection\/([^?#]*)-(\d+)(?:[?#]|$)/);
    if (!m || seen.has(m[2])) continue;
    seen.add(m[2]);
    const lines = a.innerText.split('\n').map(s => s.trim()).filter(Boolean);
    const countLine = lines.find(s => /^\d[\d.,]*\s+video/i.test(s)) || '';
    const name = lines.find(s => s !== countLine) || decodeURIComponent(m[1]);
    // url: TikToks eigen link (zelf coderen kan anders uitvallen bij namen als "Vietnam + Laos").
    out.push({ id: m[2], name, count: parseInt(countLine.replace(/[.,]/g, ''), 10) || 0, url: a.href.split(/[?#]/)[0] });
  }
  return out;
}

/** Eén schermhoogte verder scrollen. Per scherm, zodat elke cover even in beeld komt en laadt (lazy load);
 *  onderaan laadt TikTok de volgende tegels. atEnd = de onderkant is bereikt. */
function ttScrollStep() {
  window.scrollBy(0, Math.round(window.innerHeight * 0.8));
  const h = document.documentElement.scrollHeight || document.body.scrollHeight;
  return { height: h, y: window.scrollY, atEnd: window.innerHeight + window.scrollY >= h - 5 };
}

/** Wat staat er in de weg? Een bedekt venster telt voor de browser als verborgen: dan laadt er niets. Ook voor Instagram. */
function ttPageState() {
  return {
    hidden: document.visibilityState !== 'visible',
    dialog: !!document.querySelector('[role="dialog"], [class*="captcha" i], [id*="captcha" i]'),
  };
}

/** Een tab of subtab openen (Favorieten, Collecties). Eerst focus: zonder focus reageerde de subtab niet. */
function ttClick(selector) {
  const el = document.querySelector(selector);
  if (!el) return false;
  el.focus();
  el.click();
  return true;
}

/**
 * De afbeeldingen van een fotopost (carousel) op zijn eigen pagina, in volgorde: [{url, w, h}].
 * 1) De JSON die TikTok zelf in de pagina zet (__UNIVERSAL_DATA_FOR_REHYDRATION__ of SIGI_STATE): zoek een
 *    imagePost met images, per afbeelding de eerste https-URL (jpeg eerst).
 * 2) Anders de <img>'s in de slider. Niet tegen een echte fotopagina getest (8 dec 2026); levert dit niets op,
 *    dan meldt de sync dat en blijft de post een gewone TikTok.
 */
function ttReadPhoto() {
  const https = (u) => (typeof u === 'string' && /^https:\/\//.test(u) ? u : '');
  const pickUrl = (list) => {
    const l = (list || []).map(https).filter(Boolean);
    return l.find(u => /jpe?g/i.test(u)) || l[0] || '';
  };
  const fromJson = () => {
    for (const id of ['__UNIVERSAL_DATA_FOR_REHYDRATION__', 'SIGI_STATE', '__NEXT_DATA__']) {
      const el = document.getElementById(id);
      if (!el) continue;
      let data; try { data = JSON.parse(el.textContent); } catch { continue; }
      // Breedte-eerst zoeken naar een object met imagePost.images (diepte begrensd).
      const queue = [[data, 0]];
      while (queue.length) {
        const [o, d] = queue.shift();
        if (!o || typeof o !== 'object' || d > 12) continue;
        const ip = o.imagePost;
        if (ip && Array.isArray(ip.images) && ip.images.length) {
          const out = ip.images.map((im) => ({
            url: pickUrl((im.imageURL && im.imageURL.urlList) || (im.displayImage && im.displayImage.urlList) || im.urlList),
            w: im.imageWidth || 0, h: im.imageHeight || 0,
          })).filter(x => x.url);
          if (out.length) return out;
        }
        for (const v of Object.values(o)) if (v && typeof v === 'object') queue.push([v, d + 1]);
      }
    }
    return [];
  };
  const fromDom = () => {
    const seen = new Set(), out = [];
    for (const img of document.querySelectorAll('[class*="swiper-slide"] img, [data-e2e*="photo"] img')) {
      const u = https(img.currentSrc) || https(img.getAttribute('src'));
      if (!u || seen.has(u)) continue;
      seen.add(u);
      out.push({ url: u, w: img.naturalWidth || 0, h: img.naturalHeight || 0 });
    }
    return out;
  };
  const json = fromJson();
  return json.length ? { images: json, from: 'json' } : { images: fromDom(), from: 'dom' };
}

/** Staat er een knop "Inloggen"? Dan ben je in deze browser niet ingelogd op TikTok. */
function ttLoggedOut() {
  return !!document.querySelector('[data-e2e="top-login-button"]');
}
