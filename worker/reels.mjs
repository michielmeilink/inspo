// Zelfde openbare bron als preview.py. Geen account, tokens of videobestanden.
const origin = 'https://inspo.michielmeilink.com';
const headers = { 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store' };
const empty = status => new Response(null, { status, headers });

function videoFromEmbed(html, code) {
  const match = /"contextJSON"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(html);
  if (!match) return null;
  const data = JSON.parse(JSON.parse('"' + match[1] + '"'));
  const media = data.gql_data?.shortcode_media;
  if (!data.context || data.context.copyright_blocked || media?.shortcode !== code || !media.video_url) return null;
  const url = new URL(media.video_url);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/\.(cdninstagram\.com|fbcdn\.net)$/.test(url.hostname)) return null;
  return url.href;
}

export default {
  async fetch(request, env) {
    if (request.headers.get('Origin') !== origin) return empty(403);
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/') return empty(404);
    // De browser stuurt een korte tekenreeks als text/plain, zonder preflight.
    if (!request.body) return empty(400);
    const body = request.body.getReader();
    let code = '';
    for (;;) {
      const { done, value } = await body.read();
      if (done) break;
      if (code.length + value.length > 32) { await body.cancel(); return empty(400); }
      code += String.fromCharCode(...value);
    }
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(code)) return empty(400);
    const { success } = await env.REELS.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' });
    if (!success) return empty(429);
    try {
      const r = await fetch('https://www.instagram.com/reel/' + code + '/embed/', {
        redirect: 'manual', signal: AbortSignal.timeout(6000),
      });
      if (!r.ok || !r.body) return empty(404);
      const reader = r.body.getReader(), decoder = new TextDecoder();
      let html = '', bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 3_000_000) { await reader.cancel(); return empty(502); }
        html += decoder.decode(value, { stream: true });
      }
      const video = videoFromEmbed(html + decoder.decode(), code);
      return video ? Response.json({ video }, { headers }) : empty(404);
    } catch { return empty(502); }
  },
};
