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
    const m = a && a.href.match(/\/@([^/?#]+)\/(?:video|photo)\/(\d+)/);
    if (!m || seen.has(m[2])) continue;
    seen.add(m[2]);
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
    tiles.push({ vid: m[2], owner: decodeURIComponent(m[1]), caption, cover });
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
    out.push({ id: m[2], name, count: parseInt(countLine.replace(/[.,]/g, ''), 10) || 0 });
  }
  return out;
}

/** Eén stap scrollen, zodat TikTok de volgende tegels laadt. */
function ttScrollStep() {
  const h = document.documentElement.scrollHeight || document.body.scrollHeight;
  window.scrollTo(0, h);
  return { height: h };
}
