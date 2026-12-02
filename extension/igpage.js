// inspo sync — je Instagram-collecties lezen van je eigen "Opgeslagen"-pagina, zoals jij hem ziet.
// Nodig sinds 2 dec 2026: /api/v1/collections/list/ geeft 404 (ook ingelogd); de collectie-feeds zelf werken nog.
// background.js geeft deze functies via chrome.scripting.executeScript({ func }) door (geïsoleerde wereld).
// Elke functie staat op zichzelf. Alle selectors voor deze pagina staan alleen hier.
'use strict';

/** Je eigen gebruikersnaam: de navigatielink naar je profiel heeft je profielfoto met je naam in de alt-tekst. */
function igUsername() {
  for (const a of document.querySelectorAll('a[href]')) {
    const m = (a.getAttribute('href') || '').match(/^\/([A-Za-z0-9._]+)\/(?:saved\/)?$/);
    const img = a.querySelector('img[alt]');
    if (m && img && img.alt.includes(m[1])) return m[1];
  }
  const saved = document.querySelector('a[href$="/saved/"]');
  const m = saved && saved.getAttribute('href').match(/^\/([A-Za-z0-9._]+)\/saved\/$/);
  return m ? m[1] : null;
}

/** De collecties die nu op de pagina staan (de lijst is gevirtualiseerd: scrollen en opnieuw lezen).
 *  Alleen links /<user>/saved/<slug>/<id>/; "Alle berichten" en "Audio" vallen daarbuiten. */
function igReadCollections(user) {
  const out = [], seen = new Set();
  const re = new RegExp('^/' + user.replace(/\./g, '\\.') + '/saved/([^/]+)/(\\d+)/?$');
  for (const a of document.querySelectorAll('a[href*="/saved/"]')) {
    const m = (a.getAttribute('href') || '').match(re);
    if (!m || seen.has(m[2])) continue;
    seen.add(m[2]);
    const name = (a.innerText || '').split('\n').map(s => s.trim()).find(Boolean) || decodeURIComponent(m[1]).replace(/-/g, ' ');
    out.push({ id: m[2], name, count: 0 });
  }
  return out;
}

/** Inlogscherm in plaats van je account? */
function igLoggedOut() {
  return !!document.querySelector('input[name="username"], form#loginForm, a[href^="/accounts/login"]');
}
