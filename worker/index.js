// Cloudflare Worker mínimo: conclui o login web do Last.fm (auth.getSession) sem expor o shared secret.
// Não guarda nada: recebe o token que o Last.fm devolveu ao navegador, assina a chamada e devolve a sessão.
//
// Variáveis (Settings > Variables do Worker, ou `wrangler secret put`):
//   LASTFM_API_KEY         API key do Last.fm
//   LASTFM_SHARED_SECRET   shared secret do Last.fm (como secret, nunca no código)
//   ALLOWED_ORIGIN         origem do app, ex.: https://phms.github.io

async function md5Hex(text) {
  // Workers suportam MD5 no crypto.subtle (extensão da Cloudflare).
  const digest = await crypto.subtle.digest('MD5', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function json(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    },
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    if (origin !== env.ALLOWED_ORIGIN) return new Response('Forbidden', { status: 403 });
    if (request.method === 'OPTIONS') return json({}, 204, origin);
    if (request.method !== 'POST') return json({ error: 1, message: 'Use POST' }, 405, origin);

    let token;
    try { ({ token } = await request.json()); } catch { /* corpo inválido */ }
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(token)) {
      return json({ error: 1, message: 'Token inválido' }, 400, origin);
    }

    const params = { api_key: env.LASTFM_API_KEY, method: 'auth.getSession', token };
    const base = Object.keys(params).sort().map((k) => k + params[k]).join('');
    const api_sig = await md5Hex(base + env.LASTFM_SHARED_SECRET);

    const url = new URL('https://ws.audioscrobbler.com/2.0/');
    url.search = new URLSearchParams({ ...params, api_sig, format: 'json' });
    const res = await fetch(url);
    const data = await res.json().catch(() => ({ error: 1, message: 'Resposta inválida do Last.fm' }));
    if (data.error) return json({ error: data.error, message: data.message }, 400, origin);
    return json({ session: { name: data.session.name, key: data.session.key } }, 200, origin);
  },
};
