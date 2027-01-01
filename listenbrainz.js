// Leitura do histórico do ListenBrainz com paginação e respeito ao limite de requisições.
// A API devolve no máximo 1000 escutas por chamada, sempre da mais nova para a mais antiga,
// e pede no máximo uma chamada por segundo.
(function (root) {
  const API = 'https://api.listenbrainz.org/1';
  const PAGE = 1000;
  const MIN_INTERVAL_MS = 1000;

  function createClient({ fetchImpl = (...a) => fetch(...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
    let lastCall = 0;

    async function get(path, signal) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const wait = lastCall + MIN_INTERVAL_MS - now();
        if (wait > 0) await sleep(wait);
        if (signal?.aborted) throw new Error('Leitura cancelada.');
        lastCall = now();
        const res = await fetchImpl(API + path, { signal });
        const resetIn = Number(res.headers.get('X-RateLimit-Reset-In')) || 0;
        const remaining = res.headers.get('X-RateLimit-Remaining');
        if (res.status === 429) { await sleep(Math.max(resetIn, 2) * 1000); continue; }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`ListenBrainz (${res.status}): ${data.error || res.statusText}`);
        if (remaining !== null && Number(remaining) <= 1 && resetIn > 0) await sleep(resetIn * 1000);
        return data;
      }
      throw new Error('ListenBrainz: limite de requisições atingido várias vezes. Tente de novo em alguns minutos.');
    }

    // Data (segundos) da escuta mais antiga do usuário.
    async function oldestListenTs(user, signal) {
      const u = encodeURIComponent(user);
      const first = await get(`/user/${u}/listens?count=1`, signal);
      const p = first.payload || {};
      if (!p.listens?.length) return null; // sem escutas
      if (typeof p.oldest_listen_ts === 'number' && p.oldest_listen_ts > 0) return p.oldest_listen_ts;
      // Alternativa: com min_ts a API começa pelas escutas logo depois desse momento.
      const d = await get(`/user/${u}/listens?min_ts=0&count=1`, signal);
      const ts = (d.payload?.listens || []).map((l) => l.listened_at);
      return ts.length ? Math.min(...ts) : p.listens[0].listened_at;
    }

    /**
     * Lê as escutas com fromTs <= listened_at < toTs, da mais nova para a mais antiga.
     * onProgress({ count, oldestTs }) é chamado a cada página.
     * onPage(listens, coveredFromTs) recebe cada página; depois dela, todas as escutas em
     * [coveredFromTs, toTs) já foram entregues. Serve para guardar leituras interrompidas.
     */
    async function listensBetween(user, fromTs, toTs, { onProgress, onPage, signal } = {}) {
      const u = encodeURIComponent(user);
      const out = [];
      let maxTs = toTs;
      for (;;) {
        const d = await get(`/user/${u}/listens?max_ts=${maxTs}&count=${PAGE}`, signal);
        const page = d.payload?.listens || [];
        if (!page.length) { onPage?.([], fromTs); break; }
        const oldest = Math.min(...page.map((l) => l.listened_at));
        let keep = page;
        let nextMax = oldest;
        // Página cheia: escutas com o mesmo segundo podem ter ficado metade aqui, metade na próxima.
        // Descarta as do segundo mais antigo e pede de novo a partir dele (max_ts é exclusivo).
        if (page.length === PAGE && page.some((l) => l.listened_at !== oldest)) {
          keep = page.filter((l) => l.listened_at !== oldest);
          nextMax = oldest + 1;
        }
        const inRange = keep.filter((l) => l.listened_at >= fromTs);
        out.push(...inRange);
        const done = inRange.length < keep.length || oldest < fromTs || page.length < PAGE;
        onPage?.(inRange, done ? fromTs : nextMax);
        onProgress?.({ count: out.length, oldestTs: oldest });
        if (done) break;
        maxTs = nextMax;
      }
      return out;
    }

    return { get, oldestListenTs, listensBetween };
  }

  const api = { createClient, PAGE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ListenBrainz = api;
})(typeof window !== 'undefined' ? window : globalThis);
