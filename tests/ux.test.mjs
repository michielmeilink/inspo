import { launch, test, eq, ok } from './lib.mjs';
import { serve, boot } from './sync.test.mjs';
export async function run() {
  const srv = await serve(), browser = await launch();
  try {
    const { page: p, errors } = await boot(browser, 'http://127.0.0.1:' + srv.address().port);
    p.setDefaultTimeout(4000);
    const blob = await p.evaluate(async () => {
      state.db.collections = ['Film', 'Fonts', 'Video inspiratie', 'Animatie inspiratie', ...Array.from({ length: 48 }, (_,i) => 'Collectie ' + i)];
      for (let i=0;i<32;i++) {
        const code = 'x' + i;
        state.db.posts[code] = {code, owner:'maker', caption:i<12?'drone':'type', collections:[i<12?'Film':'Fonts'], tags:[], src:'tt', cl:[i%2?'blauw':'rood'], cv:COLOR_V};
      }
      Object.assign(state.db.posts.x31, { src: undefined, collections: [], gone: true });
      render();
      return encryptDb(state.db, 'testtest123');
    });
    const click = s => p.locator(s).first().click();
    const count = () => p.locator('#viewCount').innerText();
    await test('inspiratie direct bereikbaar, zonder collectie onderaan', async () => {
      ok(await p.isVisible('[data-view="Video inspiratie"]'));
      ok(await p.isVisible('[data-view="Animatie inspiratie"]'));
      ok(!await p.isVisible('[data-view="__none"]'));
      await click('[data-view="Video inspiratie"]');
      eq(await p.innerText('#viewTitle'), 'Video inspiratie');
      await click('#collToggle');
      eq(await p.locator('#colls [data-view]').last().getAttribute('data-view'), '__none');
      await click('[data-view="__none"]');
      await click('#collToggle');
      ok(!await p.isVisible('[data-view="__none"]'));
      await click('[data-view="all"]');
    });
    await test('lange lijst, pin, vast zoekveld en voet', async () => {
      await click('#collToggle');
      await click('[data-pin="Film"]');
      const pos = () => p.evaluate(()=>['#q','#btnSettings'].map(s=>$(s).getBoundingClientRect().y));
      const before = await pos();
      await p.evaluate(()=>$('.rail-scroll').scrollTop=5000);
      eq(await pos(),before);
      await click('#collToggle');
      ok(await p.isVisible('[data-view="Film"]'));
      ok(!await p.isVisible('[data-view="Fonts"]'));
    });
    await test('zoekchip, kleur, wis alles en geschiedenis', async () => {
      await p.fill('#q','drone');
      await p.waitForSelector('[data-rm-q]');
      eq(await count(),'12');
      await click('[data-cf="blauw"]');
      eq(await count(),'6');
      await click('#active [data-clear]');
      eq(await count(),'32');
      eq(await p.inputValue('#q'),'');
      await p.goBack();
      eq(await p.inputValue('#q'),'drone');
      eq(await count(),'6');
      await p.goForward();
      eq(await count(),'32');
    });
    await test('lege zoekopdracht doorzoeken in alles', async () => {
      await click('#collToggle');
      await click('[data-view="Fonts"]');
      await p.fill('#q','drone');
      await click('[data-everywhere]');
      eq(await count(),'12');
      await click('[data-rm-q]');
    });
    await test('shuffle blijft stabiel en kan opnieuw', async () => {
      await p.selectOption('#sort','shuffle');
      const order = () => p.evaluate(()=>state.list.map(x=>x.code));
      const first=await order();
      await click('#modeIndex');
      eq(await order(),first);
      await click('#reshuffle');
      const second=await order();
      ok(second.join()!==first.join());
      eq(second.sort(),first.sort());
      await click('#modeWall');
    });
    await test('sneltoetsen en mobiel', async () => {
      await p.keyboard.press('?');
      ok(await p.isVisible('#shortcuts'));
      await p.keyboard.press('Escape');
      await p.waitForSelector('#shortcuts',{state:'hidden'});
      await p.setViewportSize({width:375,height:760});
      ok(await p.evaluate(()=>document.documentElement.scrollWidth<=375));
      await click('#btnFilters');
      ok(await p.isVisible('#facets'));
      eq(errors,[]);
    });
    await test('uitgepakte index.html gebruikt alleen testopslag en ondersteunt terug', async () => {
      const file = await browser.newPage();
      const writes = [];
      file.on('pageerror', e => errors.push(e.message));
      await file.route('https://**/*',r=>{
        if (r.request().method()!=='GET') writes.push(r.request().url());
        if (r.request().url().endsWith('/data.enc')) return r.fulfill({body:blob,headers:{'access-control-allow-origin':'*'}});
        return r.abort();
      });
      file.setDefaultTimeout(5000);
      await file.goto(new URL('../index.html',import.meta.url).href);
      await file.fill('#pw','testtest123');
      await file.click('#lockBtn');
      await file.fill('#q','drone');
      await file.waitForSelector('[data-rm-q]');
      await file.goBack();
      eq(await file.inputValue('#q'),'');
      eq(await file.evaluate(()=>[preview,ghOk()]),[true,false]);
      eq(writes,[]);
      eq(errors,[]);
    });
  } finally { await browser.close();srv.close(); }
}
