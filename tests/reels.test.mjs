import { test, eq } from './lib.mjs';
import worker from '../worker/reels.mjs';

export async function run() {
  const origin = 'https://inspo.michielmeilink.com';
  const env = { REELS: { limit: async () => ({ success: true }) } };
  const call = (body = 'ABC', site = origin) => worker.fetch(new Request('https://test.invalid/', {
    method: 'POST', headers: { Origin: site, 'Content-Length': String(body.length) }, body,
  }), env);
  const original = globalThis.fetch;
  let requests = 0, blocked = false, shortcode = 'ABC', video = 'https://v.cdninstagram.com/movie?a=1&b=2';
  globalThis.fetch = async (url, opts) => {
    requests++;
    eq(url, 'https://www.instagram.com/reel/ABC/embed/');
    eq(opts.redirect, 'manual');
    const contextJSON = JSON.stringify({ context: { copyright_blocked: blocked },
      gql_data: { shortcode_media: { shortcode, video_url: video } } });
    return new Response('<script>' + JSON.stringify({ contextJSON }) + '</script>');
  };
  try {
    await test('reeldienst accepteert alleen inspo, geldige codes en verzoeken binnen de limiet', async () => {
      eq((await call('ABC', 'https://example.com')).status, 403);
      eq((await call('../abc')).status, 400);
      env.REELS.limit = async () => ({ success: false });
      eq((await call()).status, 429);
      env.REELS.limit = async () => ({ success: true });
      eq(requests, 0);
    });
    await test('reeldienst geeft alleen de openbare videolink van de gevraagde post', async () => {
      const r = await call();
      eq(r.headers.get('Access-Control-Allow-Origin'), origin);
      eq(r.headers.get('Cache-Control'), 'no-store');
      eq(await r.json(), { video });
      blocked = true; eq((await call()).status, 404);
      blocked = false; shortcode = 'DEF'; eq((await call()).status, 404);
      shortcode = 'ABC'; video = 'https://v.fbcdn.net.example.com/movie'; eq((await call()).status, 404);
      video = 'http://v.fbcdn.net/movie'; eq((await call()).status, 404);
    });
  } finally { globalThis.fetch = original; }
}
