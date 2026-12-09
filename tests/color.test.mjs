// Kleuranalyse (colorStats) met nagemaakte beelden, en sorteren op kleur.
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot } from './sync.test.mjs';

// Tekent een beeld van 40x72 in de pagina en geeft colorStats terug.
// shapes: [[css-kleur, x, y, w, h], ...] in pixels; de eerste is meestal de achtergrond.
const stats = (page, shapes) => page.evaluate((shapes) => {
  const W = 40, H = 72, c = new OffscreenCanvas(W, H), g = c.getContext('2d');
  for (const [col, x, y, w, h] of shapes) { g.fillStyle = col; g.fillRect(x, y, w, h); }
  return colorStats(g.getImageData(0, 0, W, H).data, W, H);
}, shapes);
const full = (col) => [col, 0, 0, 40, 72];

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  try {
    console.log('app.js — kleuranalyse');
    const { page, errors } = await boot(browser, base);

    await test('primaire kleuren krijgen de juiste naam', async () => {
      const want = { '#e02020': 'rood', '#f08a20': 'oranje', '#f0d020': 'geel', '#30a040': 'groen', '#20b8c8': 'cyaan',
        '#2050d0': 'blauw', '#7040c0': 'paars', '#e050a0': 'roze', '#000000': 'zwart', '#808080': 'grijs', '#ffffff': 'wit' };
      for (const [hex, name] of Object.entries(want)) {
        const r = await stats(page, [full(hex)]);
        ok(r.cl.includes(name), `${hex} → ${r.cl.join(',')}, verwacht ${name}`);
      }
    });

    await test('huid op een lichte achtergrond is niet warm', async () => {
      const r = await stats(page, [full('#e8e6e1'), ['#d9a888', 8, 10, 24, 40], ['#c28e70', 12, 20, 16, 30]]);
      ok(!r.cl.includes('warm'), r.cl.join(','));
    });

    await test('rode achtergrond is warm, blauwe lucht is koel', async () => {
      ok((await stats(page, [full('#c82820')])).cl.includes('warm'));
      const sky = await stats(page, [full('#4a86d0'), ['#3a6a40', 0, 50, 40, 22]]);
      ok(sky.cl.includes('koel'), sky.cl.join(','));
    });

    await test('teal-grading in de schaduw is koel', async () => {
      const r = await stats(page, [full('#24474a'), ['#3a6366', 0, 30, 40, 42]]);
      ok(r.cl.includes('koel'), r.cl.join(','));
    });

    await test('grijs beeld met een kleine rode jas: accent + rood', async () => {
      const r = await stats(page, [full('#7a7a78'), ['#d01818', 18, 30, 5, 6]]);
      ok(r.cl.includes('accent') && r.cl.includes('rood'), r.cl.join(','));
      ok(!r.cl.includes('zwart-wit'), 'niet zwart-wit');
    });

    await test('zwarte balken tellen niet mee', async () => {
      // Liggend beeld in een staand kader: 24px zwart boven en onder, oranje zonsondergang ertussen.
      const r = await stats(page, [full('#000000'), ['#e07a30', 0, 24, 40, 24]]);
      ok(!r.cl.includes('zwart') && !r.cl.includes('donker'), r.cl.join(','));
      ok(r.cl.includes('oranje'), r.cl.join(','));
      // Donkere lucht alleen bovenin is geen balk.
      const night = await stats(page, [full('#000000'), ['#e07a30', 0, 40, 40, 32]]);
      ok(night.cl.includes('zwart'), night.cl.join(','));
    });

    await test('zwart-wit, kleurrijk en licht', async () => {
      const bw = await stats(page, [full('#202020'), ['#d8d8d8', 0, 36, 40, 36]]);
      ok(bw.cl.includes('zwart-wit'), bw.cl.join(','));
      const rainbow = await stats(page, [full('#e02020'), ['#f0d020', 0, 24, 40, 24], ['#2050d0', 0, 48, 40, 24]]);
      ok(rainbow.cl.includes('kleurrijk'), rainbow.cl.join(','));
      ok((await stats(page, [full('#f4f0e8')])).cl.includes('licht'));
    });

    await test('palet: felle kleine kleur komt erin, max 5', async () => {
      const r = await stats(page, [full('#7a7a78'), ['#d01818', 18, 30, 5, 6]]);
      ok(r.pal.length >= 2 && r.pal.length <= 5, r.pal.join(','));
      ok(r.pal.some(h => parseInt(h.slice(1, 3), 16) > 150 && parseInt(h.slice(3, 5), 16) < 80), r.pal.join(','));
    });

    await test('sorteren op kleur: wiel vanaf rood, kleurloos achteraan', async () => {
      const order = await page.evaluate(async (hexes) => {
        const out = [];
        for (const [name, hex] of hexes) {
          const c = new OffscreenCanvas(40, 72), g = c.getContext('2d');
          g.fillStyle = hex; g.fillRect(0, 0, 40, 72);
          out.push({ name, ck: colorStats(g.getImageData(0, 0, 40, 72).data, 40, 72).ck });
        }
        return out.sort((a, b) => colorKey(a) - colorKey(b)).map(p => p.name);
      }, [['grijs', '#808080'], ['blauw', '#2050d0'], ['rood', '#e02020'], ['geel', '#f0d020'], ['groen', '#30a040'], ['wit', '#ffffff']]);
      eq(order, ['rood', 'geel', 'groen', 'blauw', 'wit', 'grijs']);
      eq(await page.evaluate(() => colorKey({})), 2000, 'zonder analyse achteraan');
    });

    eq(errors, []);
    await page.close();
  } finally {
    await browser.close();
    srv.close();
  }
}
