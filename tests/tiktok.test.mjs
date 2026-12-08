// Task 1: lees-functies uit extension/tiktok.js tegen fixtures die de echte TikTok-opmaak volgen (2 dec 2026).
import { readFileSync } from 'node:fs';
import { launch, test, eq, ok } from './lib.mjs';

const SRC = readFileSync(new URL('../extension/tiktok.js', import.meta.url), 'utf8');

const tile = (e2e, owner, vid, alt, { img = true, kind = 'video' } = {}) => `
  <div><div id="grid-item-container"><div data-e2e="${e2e}" role="button">
    <a href="https://www.tiktok.com/@${owner}/${kind}/${vid}"><canvas></canvas>
      <picture><source type="image/avif" srcset="https://p16-common-sign.tiktokcdn-eu.com/tos/x${vid}~tplv-photomode-zoomcover:720:720.avif?x-expires=1&amp;x-signature=a">
      ${img ? `<img alt="${alt}" src="https://p16-common-sign.tiktokcdn-eu.com/tos/x${vid}~tplv-tiktokx-origin.image?x-expires=1&amp;x-signature=b">` : ''}</picture>
      <strong>1.2M</strong></a></div></div></div>`;
const nav = (href) => `<a data-e2e="nav-profile" href="${href}"><button aria-label="Profiel">Profiel</button></a>`;

export const FIX = {
  favorites: `${nav('/@testgebruiker')}<div data-e2e="favorites-item-list">
    ${tile('favorites-item', 'acc1', '7000000000000000101', 'Een lied #gitaar  gemaakt door Iemand 🎸 met Originalton van Iemand 🎸')}
    ${tile('favorites-item', 'acc2', '7000000000000000102', '#tag #tag2  gemaakt door -_- met original sound van -_-')}
    ${tile('favorites-item', 'acc1', '7000000000000000101', 'dubbel')}
    ${tile('favorites-item', 'foto', '7700000000000000001', 'fotoserie', { kind: 'photo', img: false })}
  </div>`,
  collections: `${nav('/@testgebruiker')}<div data-e2e="collection-item-list">
    <div data-e2e="collection-item"><a href="https://www.tiktok.com/@testgebruiker/collection/Gitaar-7000000000000000201"><div data-e2e="collection-card-footer"><p>Gitaar</p><p>20 video's</p></div></a></div>
    <div data-e2e="collection-item"><a href="https://www.tiktok.com/@testgebruiker/collection/Animatie%20inspiratie-7000000000000000202"><div data-e2e="collection-card-footer"><p>Animatie inspiratie</p><p>13 video's</p></div></a></div>
    <div data-e2e="collection-item"><a href="https://www.tiktok.com/@testgebruiker/collection/Vriendenweekend-7000000000000000009"><div data-e2e="collection-card-footer"><p>Vriendenweekend</p><p>1 video</p></div></a></div>
  </div>`,
  collectionPage: `${nav('/@testgebruiker')}<div data-e2e="collection-item-list">
    ${tile('collection-item', 'acc3', '7000000000000000103', 'bewaar voor later!  gemaakt door Iemand met origineel geluid')}
    ${tile('collection-item', 'acc4', '7000000000000000104', 'mooi interieur')}
  </div>`,
  loggedOut: `${nav('/profile')}<button data-e2e="top-login-button">Inloggen</button><div data-e2e="favorites-item-list"></div>`,
};

async function page(browser, html) {
  const p = await browser.newPage();
  await p.setContent(`<!doctype html><meta charset="utf-8"><body style="height:3000px">${html}</body>`);
  await p.addScriptTag({ content: SRC });
  return p;
}

export async function run() {
  const browser = await launch();
  try {
    console.log('tiktok.js — lees-functies');
    await test('ttReadTiles: favorieten, ontdubbeld, met owner, caption zonder "gemaakt door", origin-cover', async () => {
      const p = await page(browser, FIX.favorites);
      const r = await p.evaluate(() => ttReadTiles());
      eq(r.login, false, 'login');
      eq(r.tiles.map(t => t.vid), ['7000000000000000101', '7000000000000000102', '7700000000000000001']);
      eq(r.tiles[0].owner, 'acc1');
      eq(r.tiles[0].caption, 'Een lied #gitaar');
      ok(/tiktokx-origin\.image\?/.test(r.tiles[0].cover), 'cover is de origin-afbeelding: ' + r.tiles[0].cover);
    });
    await test('ttReadTiles: foto-post zonder img valt terug op de srcset van <source>', async () => {
      const p = await page(browser, FIX.favorites);
      const r = await p.evaluate(() => ttReadTiles());
      ok(/zoomcover.*\.avif\?/.test(r.tiles[2].cover), 'srcset-cover: ' + r.tiles[2].cover);
    });
    await test('ttReadTiles: kind = video of photo', async () => {
      const p = await page(browser, FIX.favorites);
      eq((await p.evaluate(() => ttReadTiles())).tiles.map(t => t.kind), ['video', 'video', 'photo']);
    });
    await test('ttReadPhoto: afbeeldingen uit de pagina-JSON (jpeg eerst), in volgorde, met maten', async () => {
      const img = (n) => ({ imageURL: { urlList: [`https://p16.tiktokcdn-eu.com/x${n}~tplv-photomode-image.webp`, `https://p16.tiktokcdn-eu.com/x${n}~tplv-photomode-image.jpeg`] }, imageWidth: 1080, imageHeight: 1440 });
      const data = { __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: { id: '1', imagePost: { images: [img(1), img(2), img(3)] } } } } } };
      const p = await page(browser, `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(data)}</script>`);
      const r = await p.evaluate(() => ttReadPhoto());
      eq(r.from, 'json');
      eq(r.images.map(i => i.url.replace(/^.*\/x(\d).*\.(\w+)$/, '$1.$2')), ['1.jpeg', '2.jpeg', '3.jpeg']);
      eq([r.images[0].w, r.images[0].h], [1080, 1440]);
    });
    await test('ttReadPhoto: zonder JSON de afbeeldingen uit de slider, ontdubbeld; niets → lege lijst', async () => {
      const p = await page(browser, `<div class="swiper-wrapper"><div class="swiper-slide"><img src="https://p16.tiktokcdn-eu.com/a.jpeg"></div><div class="swiper-slide"><img src="https://p16.tiktokcdn-eu.com/b.jpeg"></div><div class="swiper-slide swiper-slide-duplicate"><img src="https://p16.tiktokcdn-eu.com/a.jpeg"></div></div>`);
      const r = await p.evaluate(() => ttReadPhoto());
      eq([r.from, r.images.length], ['dom', 2]);
      const q = await page(browser, '<p>niets</p>');
      eq((await q.evaluate(() => ttReadPhoto())).images, []);
    });
    await test('ttReadTiles: lazy-load-placeholder (data:-gif) geeft een lege cover', async () => {
      const p = await page(browser, `${nav('/@me')}<div data-e2e="favorites-item"><a href="https://www.tiktok.com/@a/video/7000000000000000105"><picture></picture><img alt="x" src="data:image/gif;base64,R0lGODlhAQABAIAAAA"></a></div>`);
      eq((await p.evaluate(() => ttReadTiles())).tiles[0].cover, '');
    });
    await test('ttReadTiles: collectiepagina geeft precies de 2 video\'s', async () => {
      const p = await page(browser, FIX.collectionPage);
      const r = await p.evaluate(() => ttReadTiles());
      eq(r.tiles.map(t => t.vid), ['7000000000000000103', '7000000000000000104']);
      eq(r.tiles[0].caption, 'bewaar voor later!');
    });
    await test('ttReadTiles: overzicht van collecties levert geen tegels op', async () => {
      const p = await page(browser, FIX.collections);
      eq((await p.evaluate(() => ttReadTiles())).tiles.length, 0);
    });
    await test('ttReadTiles: uitgelogd → login:true', async () => {
      const p = await page(browser, FIX.loggedOut);
      eq((await p.evaluate(() => ttReadTiles())).login, true);
    });
    await test('ttReadCollections: naam, id en aantal (ook "1 video")', async () => {
      const p = await page(browser, FIX.collections);
      eq(await p.evaluate(() => ttReadCollections()), [
        { id: '7000000000000000201', name: 'Gitaar', count: 20, url: 'https://www.tiktok.com/@testgebruiker/collection/Gitaar-7000000000000000201' },
        { id: '7000000000000000202', name: 'Animatie inspiratie', count: 13, url: 'https://www.tiktok.com/@testgebruiker/collection/Animatie%20inspiratie-7000000000000000202' },
        { id: '7000000000000000009', name: 'Vriendenweekend', count: 1, url: 'https://www.tiktok.com/@testgebruiker/collection/Vriendenweekend-7000000000000000009' },
      ]);
    });
    await test('ttProfile: eigen profiel uit de navigatie, null als uitgelogd', async () => {
      const a = await page(browser, FIX.favorites);
      eq(await a.evaluate(() => ttProfile()), 'https://www.tiktok.com/@testgebruiker');
      const b = await page(browser, FIX.loggedOut);
      eq(await b.evaluate(() => ttProfile()), null);
    });
    await test('ttScrollStep: scrolt naar beneden en geeft de hoogte', async () => {
      const p = await page(browser, FIX.favorites);
      const r = await p.evaluate(() => ttScrollStep());
      ok(r.height >= 3000, 'hoogte ' + r.height);
      eq(r.atEnd, false);
      ok(await p.evaluate(() => scrollY > 0 && scrollY < 1000), 'één scherm gescrold');
    });
    await test('ttClick + ttLoggedOut', async () => {
      const p = await page(browser, FIX.loggedOut + '<button data-e2e="x" onclick="this.textContent=\'geklikt\'">x</button>');
      eq(await p.evaluate(() => ttLoggedOut()), true);
      eq(await p.evaluate(() => [ttClick('[data-e2e="x"]'), ttClick('[data-e2e="nope"]')]), [true, false]);
      eq(await p.evaluate(() => document.querySelector('[data-e2e="x"]').textContent), 'geklikt');
      const q = await page(browser, FIX.favorites);
      eq(await q.evaluate(() => ttLoggedOut()), false);
    });
  } finally { await browser.close(); }
}
