// Melding bij de Instagram-embed: waarom een video niet vanzelf start.
import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot } from './sync.test.mjs';

export async function run() {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await launch();
  try {
    console.log('app.js — melding bij de embed');
    const { page, errors } = await boot(browser, base);
    await page.evaluate(() => {
      const mk = (code, x) => { state.db.posts[code] = { code, type: 'reel', mt: 2, owner: 'x', caption: '', savedAt: 1, collections: [], tags: [], ...x }; };
      mk('REEL'); mk('FOTO', { type: 'p', mt: 1 }); mk('YT', { src: 'yt', vid: 'x', type: 'reel' });
      render();
      const item = (video) => ({ video, image: 'data:,', w: 9, h: 16, dur: 1 });
      window.__media = (o) => { window.__mock.media = async () => { if (o.code) throw Object.assign(new Error(o.msg || 'x'), { code: o.code }); return { media: { code: 'REEL', mt: 2, owner: 'x', items: [item(o.video || null)] } }; }; };
    });
    // Post openen en lezen wat er staat.
    const open = (code, o = {}) => page.evaluate(async ([code, o]) => {
      ext.ready = o.ext !== false; mediaCache.clear();
      if (o.media) __media(o.media);
      if (!$('#screen').hidden) { closeScreen(); await new Promise(r => setTimeout(r, 150)); }   // dezelfde post echt opnieuw openen
      openPost(state.list.findIndex(p => p.code === code));
      await new Promise(r => setTimeout(r, 300));
      const el = $('#sWhy');
      return { vis: el.checkVisibility(), text: el.innerText, embed: !!$('#sCrop iframe[src*="instagram.com"]') };
    }, [code, o]);

    await test('zonder extensie: melding met knop naar de instellingen', async () => {
      const r = await open('REEL', { ext: false });
      ok(r.embed && r.vis, JSON.stringify(r));
      ok(/extensie is niet actief in deze browser of dit profiel/.test(r.text), r.text);
      await page.click('#sWhy button');
      eq(await page.evaluate(() => [$('#settings').open, $('#xHelp').getBoundingClientRect().top < innerHeight]), [true, true]);
      await page.evaluate(() => $('#settings').close());
    });
    await test('foto zonder extensie: geen melding', async () => { eq((await open('FOTO', { ext: false })).vis, false); });
    await test('niet ingelogd, te veel verzoeken, alleen een cover: de echte reden, zonder installatieknop', async () => {
      for (const [media, re] of [[{ code: 'login' }, /log in op instagram\.com/], [{ code: 'rate' }, /te veel verzoeken/], [{}, /instagram gaf geen video terug/]]) {
        const r = await open('REEL', { media });
        ok(r.embed && r.vis && re.test(r.text), JSON.stringify(r));
        eq(await page.evaluate(() => !!$('#sWhy button')), false);
      }
    });
    await test('video die niet laadt: melding', async () => {
      const r = await open('REEL', { media: { video: base + '/bestaat-niet.mp4' } });
      ok(r.embed && r.vis && /video laden lukte niet/.test(r.text), JSON.stringify(r));
    });
    await test('melding verdwijnt bij een volgende post en na sluiten', async () => {
      await open('REEL', { ext: false });
      eq(await page.evaluate(() => { openPost(state.list.findIndex(p => p.code === 'YT')); return $('#sWhy').hidden; }), true);
      await open('REEL', { ext: false });
      eq(await page.evaluate(async () => { closeScreen(); await new Promise(r => setTimeout(r, 200)); return $('#sWhy').hidden; }), true);
    });
    await test('mobiel: geen melding, daar bestaat de extensie niet', async () => {
      await page.setViewportSize({ width: 375, height: 812 });
      eq((await open('REEL', { ext: false })).vis, false);
    });
    // De nagebootste extensie draait ook in het (geblokkeerde) iframe en kan daar niet posten; dat is geen fout van de app.
    eq(errors.filter(e => !/Invalid target origin 'null'/.test(e)), []);
    await page.close();
  } finally { await browser.close(); srv.close(); }
}
