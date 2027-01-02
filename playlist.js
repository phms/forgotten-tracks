// Monta a playlist no YouTube gastando o mínimo de cota e sem perder o que já entrou.
// Custos (documentação da YouTube Data API, jan/2027): criar playlist 50 unidades, adicionar música 50,
// listar itens ou playlists 1 por página de 50. A busca (search.list) tem cota própria de 100 chamadas por dia.
(function (root) {
  const COST = { playlist: 50, item: 50, listPage: 1 };
  const DAILY_UNITS = 10000;
  const DAILY_SEARCHES = 100;

  // Alterações seguidas na mesma playlist às vezes voltam com 409 SERVICE_UNAVAILABLE ("The operation was aborted").
  // Por isso há um intervalo entre uma alteração e outra, e esperas crescentes quando uma chamada falha.
  const WRITE_GAP_MS = 1000;
  const RETRY_WAITS_S = [3, 6, 12, 25, 45];

  // Vai na descrição de toda playlist criada pelo app e serve para reconhecê-la depois.
  const SIGNATURE = 'Criada pelo Forgotten Tracks.';

  const keyOf = (t) => root.ForgottenSelection.textKey(t.artist, t.title);
  const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Cota do dia. Limite por minuto ou por segundo é passageiro, não é isto.
  function isQuotaError(e) {
    const text = `${e?.reason || ''} ${e?.message || ''}`;
    if (/quotaExceeded|dailyLimitExceeded/i.test(text)) return true;
    return /quota|limit/i.test(text) && /per day|daily/i.test(text);
  }

  // Vale tentar de novo: a mesma chamada costuma passar segundos depois.
  function isTransient(e) {
    if (isQuotaError(e)) return false;
    if (e?.network) return true;
    return [408, 409, 429, 500, 502, 503, 504].includes(e?.status) || /rateLimitExceeded/i.test(e?.reason || '');
  }

  const isMissingPlaylist = (e) => e?.reason === 'playlistNotFound';

  /**
   * Repete fn enquanto o erro for passageiro. A chamada que falhou pode ter valido mesmo assim: se houver
   * `applied`, ela é consultada antes de cada repetição, e um resultado diferente de undefined encerra.
   * Se nem a consulta responder, fn não é repetida às cegas.
   */
  async function withRetry(fn, { sleep, onRetry, applied, retryable = isTransient }) {
    let failed = false;
    for (let attempt = 0; ; attempt++) {
      try {
        if (failed && applied) {
          const done = await applied();
          if (done !== undefined) return done;
        }
        return await fn();
      } catch (e) {
        if (attempt >= RETRY_WAITS_S.length || !retryable(e)) throw e;
        failed = true;
        const waitS = RETRY_WAITS_S[attempt];
        onRetry?.({ attempt: attempt + 1, attempts: RETRY_WAITS_S.length, waitS, error: e });
        await sleep(waitS * 1000);
      }
    }
  }

  function stopKind(e) {
    if (isQuotaError(e)) return 'quota';
    if (e?.status === 401) return 'auth';
    if (e?.network) return 'network';
    if (isMissingPlaylist(e)) return 'gone';
    return isTransient(e) ? 'busy' : 'other';
  }

  // O que dizer quando a criação para. n: quantas músicas faltam.
  function explainStop({ kind, message }, n) {
    const left = `${n === 1 ? 'Falta 1 música' : `Faltam ${n} músicas`}, e o progresso está guardado neste navegador.`;
    const again = 'clique em "Continuar a playlist"';
    switch (kind) {
      case 'quota': return `A cota do YouTube acabou por hoje. ${left} Depois que ela zerar, à meia-noite no horário do Pacífico, ${again}.`;
      case 'auth': return `O acesso ao Google venceu. ${left} Clique em "Entrar com Google" e depois em "Continuar a playlist".`;
      case 'network': return `A conexão com o YouTube caiu. ${left} Quando a internet voltar, ${again}.`;
      case 'busy': return `O YouTube não aceitou a alteração, mesmo depois de várias tentativas (${message}). ${left} Espere alguns minutos e ${again}.`;
      case 'gone': return `Essa playlist não existe mais no YouTube. Para criar outra, clique em "Esquecer a playlist que parou" e depois em "Criar playlist com estas músicas".`;
      default: return `O YouTube recusou o pedido (${message}). ${left} Para tentar de novo, ${again}.`;
    }
  }

  // Quanto vai custar: vídeo já conhecido (vindo do ListenBrainz ou achado antes) não gasta busca.
  function estimate(tracks, videoCache, { resume = false } = {}) {
    const searches = tracks.filter((t) => !t.youtubeId && !videoCache.get(keyOf(t))).length;
    const units = (resume ? Math.ceil(tracks.length / 50) * COST.listPage : COST.playlist) + tracks.length * COST.item;
    return { units, searches, dailyUnits: DAILY_UNITS, dailySearches: DAILY_SEARCHES };
  }

  /**
   * Playlists da conta que este app criou com o mesmo nome: uma delas pode ser a que parou no meio.
   * Devolve [{ id, title, publishedAt, count, matches }], a que mais bate com a lista primeiro.
   * matches: quantas músicas dela são vídeos já conhecidos desta lista.
   */
  async function findStarted({ yt, title, tracks, videoCache, sleep = realSleep, onRetry }) {
    const retry = (fn) => withRetry(fn, { sleep, onRetry });
    const mine = (await retry(() => yt.listMine())).filter((p) => p.title === title && String(p.description || '').includes(SIGNATURE));
    const known = new Set(tracks.map((t) => t.youtubeId || videoCache.get(keyOf(t))).filter(Boolean));
    const found = [];
    for (const p of mine) {
      const ids = p.count !== 0 ? await retry(() => yt.listVideoIds(p.id)) : [];
      found.push({ id: p.id, title: p.title, publishedAt: p.publishedAt || '', count: ids.length, matches: ids.filter((id) => known.has(id)).length });
    }
    return found.sort((a, b) => b.matches - a.matches || (a.publishedAt < b.publishedAt ? 1 : -1));
  }

  /**
   * yt: { createPlaylist(title, description) -> id, listMine() -> [{ id, title, description, publishedAt, count }],
   *       listVideoIds(playlistId) -> [videoId], hasVideo(playlistId, videoId) -> boolean,
   *       search(track) -> videoId | '', addItem(playlistId, videoId) }
   *     Os erros trazem `status` e `reason` da API, ou `network: true` se não houve resposta.
   * videoCache: { get(key) -> videoId | undefined, set(key, videoId) }
   * pending: { playlistId } para continuar uma playlist que parou no meio.
   * knownIds: playlists que já existiam antes de criar esta (para reconhecer a nova se a resposta se perder).
   * onSave({ playlistId, tracks }): chamado a cada passo com o que falta, para guardar o progresso.
   * Devolve { playlistId, added, skipped, missing, remaining, quotaHit, stopped }. Erro da API não sobe: vem em
   * stopped = { kind, message }, com o que falta em remaining.
   */
  async function buildPlaylist({ tracks, yt, videoCache, pending, title, description, knownIds = [], onProgress, onRetry, onSave, sleep = realSleep, now = () => Date.now() }) {
    const result = { playlistId: pending?.playlistId || '', added: 0, skipped: 0, missing: [], remaining: [], quotaHit: false, stopped: null };
    const stop = (e, left) => {
      // erro sem status nem rede é defeito do app, não resposta do YouTube
      if (!e?.status && !e?.network && !isQuotaError(e)) throw e;
      const kind = stopKind(e);
      return Object.assign(result, { remaining: left.slice(), quotaHit: kind === 'quota', stopped: { kind, message: e.message } });
    };
    let lastWrite = -Infinity;
    const write = async (fn) => {
      const wait = lastWrite + WRITE_GAP_MS - now();
      if (wait > 0) await sleep(wait);
      try { return await fn(); } finally { lastWrite = now(); }
    };
    const save = (left) => onSave?.({ playlistId: result.playlistId, tracks: left });

    const fresh = !result.playlistId;
    let present = new Set();
    try {
      if (fresh) {
        const before = new Set(knownIds);
        result.playlistId = await withRetry(() => write(() => yt.createPlaylist(title, description)), {
          sleep, onRetry,
          applied: async () => (await yt.listMine()).find((p) => p.title === title && !before.has(p.id) && String(p.description || '').includes(SIGNATURE))?.id,
        });
      } else {
        // Ao continuar, não repete o que já está na playlist.
        present = new Set(await withRetry(() => yt.listVideoIds(result.playlistId), { sleep, onRetry }));
      }
    } catch (e) { return stop(e, tracks); }
    save(tracks);

    // Uma playlist recém-criada pode levar alguns segundos para ser encontrada.
    const retryable = (e) => isTransient(e) || (fresh && isMissingPlaylist(e));

    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      onProgress?.({ index: i, total: tracks.length, track: t });
      try {
        let videoId = t.youtubeId || videoCache.get(keyOf(t));
        if (!videoId) {
          videoId = await withRetry(() => yt.search(t), { sleep, onRetry });
          if (videoId) videoCache.set(keyOf(t), videoId);
        }
        if (!videoId) result.missing.push(t);
        else if (present.has(videoId)) result.skipped += 1;
        else {
          await withRetry(() => write(() => yt.addItem(result.playlistId, videoId)), {
            sleep, onRetry, retryable,
            applied: async () => ((await yt.hasVideo(result.playlistId, videoId)) ? true : undefined),
          });
          present.add(videoId);
          result.added += 1;
        }
      } catch (e) {
        if (e?.reason === 'videoNotFound') { // o vídeo saiu do ar: segue sem ele, e a próxima playlist busca outro
          videoCache.set(keyOf(t), '');
          result.missing.push(t);
        } else return stop(e, tracks.slice(i));
      }
      if (i + 1 < tracks.length) save(tracks.slice(i + 1));
    }
    return result;
  }

  const api = { COST, DAILY_UNITS, DAILY_SEARCHES, SIGNATURE, estimate, buildPlaylist, findStarted, explainStop, isQuotaError, isTransient };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ForgottenPlaylist = api;
})(typeof window !== 'undefined' ? window : globalThis);
