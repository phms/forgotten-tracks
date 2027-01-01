// Monta a playlist no YouTube gastando o mínimo de cota e sem perder o que já entrou.
// Custos (documentação da YouTube Data API, jan/2027): criar playlist 50 unidades, adicionar música 50,
// listar itens 1 por página de 50. A busca (search.list) tem cota própria de 100 chamadas por dia.
(function (root) {
  const COST = { playlist: 50, item: 50, listPage: 1 };
  const DAILY_UNITS = 10000;
  const DAILY_SEARCHES = 100;

  const keyOf = (t) => root.ForgottenSelection.textKey(t.artist, t.title);

  function isQuotaError(e) {
    return /quota|dailyLimitExceeded|rateLimitExceeded/i.test(`${e?.reason || ''} ${e?.message || ''}`);
  }

  // Quanto vai custar: vídeo já conhecido (vindo do ListenBrainz ou achado antes) não gasta busca.
  function estimate(tracks, videoCache, { resume = false } = {}) {
    const searches = tracks.filter((t) => !t.youtubeId && !videoCache.get(keyOf(t))).length;
    const units = (resume ? Math.ceil(tracks.length / 50) * COST.listPage : COST.playlist) + tracks.length * COST.item;
    return { units, searches, dailyUnits: DAILY_UNITS, dailySearches: DAILY_SEARCHES };
  }

  /**
   * yt: { createPlaylist(title, description) -> id, listVideoIds(playlistId) -> [videoId],
   *       search(track) -> videoId | '', addItem(playlistId, videoId) }
   * videoCache: { get(key) -> videoId | undefined, set(key, videoId) }
   * pending: { playlistId } para continuar uma playlist que parou no meio.
   * Devolve { playlistId, added, skipped, missing, remaining, quotaHit }.
   */
  async function buildPlaylist({ tracks, yt, videoCache, pending, title, description, onProgress }) {
    const result = { playlistId: pending?.playlistId || '', added: 0, skipped: 0, missing: [], remaining: [], quotaHit: false };
    try {
      if (!result.playlistId) result.playlistId = await yt.createPlaylist(title, description);
    } catch (e) {
      if (isQuotaError(e)) { result.quotaHit = true; result.remaining = tracks.slice(); return result; }
      throw e;
    }
    // Ao continuar, não repete o que já está na playlist.
    const present = new Set(pending?.playlistId ? await yt.listVideoIds(result.playlistId) : []);

    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      onProgress?.({ index: i, total: tracks.length, track: t });
      try {
        let videoId = t.youtubeId || videoCache.get(keyOf(t));
        if (!videoId) {
          videoId = await yt.search(t);
          if (videoId) videoCache.set(keyOf(t), videoId);
        }
        if (!videoId) { result.missing.push(t); continue; }
        if (present.has(videoId)) { result.skipped += 1; continue; }
        await yt.addItem(result.playlistId, videoId);
        present.add(videoId);
        result.added += 1;
      } catch (e) {
        if (isQuotaError(e)) { result.quotaHit = true; result.remaining = tracks.slice(i); break; }
        throw e;
      }
    }
    return result;
  }

  const api = { COST, DAILY_UNITS, DAILY_SEARCHES, estimate, buildPlaylist, isQuotaError };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ForgottenPlaylist = api;
})(typeof window !== 'undefined' ? window : globalThis);
