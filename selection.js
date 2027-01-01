// Forgotten Tracks: escolhe as músicas mais ouvidas num período que não foram ouvidas depois dele.
// Funções puras, sem DOM nem rede, para poder testar com dados de exemplo (tests/).
(function (root) {
  // Trechos que indicam só outra edição da mesma gravação, não outra música.
  const EDITION_WORDS = /\b(remaster(ed)?|\d{4} remaster|mono|stereo|deluxe|bonus( track)?|single version|album version|radio edit|explicit|clean)\b/;

  function stripEdition(s) {
    return s
      // "(Remastered 2011)", "[Deluxe Edition]"...
      .replace(/\s*[\(\[]([^\)\]]*)[\)\]]/g, (m, inner) => (EDITION_WORDS.test(inner) ? '' : m))
      // "Song - 2011 Remaster", "Song - Radio Edit"
      .replace(/\s+-\s+(.*)$/, (m, tail) => (EDITION_WORDS.test(tail) ? '' : m));
  }

  function basic(s) {
    return String(s || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // tira acentos
      .toLowerCase()
      .replace(/[’`´]/g, "'");
  }

  function clean(s) {
    return s
      .replace(/\s*[\(\[]?\b(feat|ft|featuring)\b\.?[^\)\]]*[\)\]]?/g, '') // participações
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/^the /, '')
      .trim();
  }

  function normalizeTitle(title) {
    return clean(stripEdition(basic(title)));
  }
  function normalizeArtist(artist) {
    return clean(basic(artist));
  }
  function textKey(artist, title) {
    return normalizeArtist(artist) + '|' + normalizeTitle(title);
  }

  // Une grafias diferentes da mesma música: mesmo texto normalizado OU mesmo recording_mbid.
  function groupListens(listens) {
    const parent = [];
    const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
    const byText = new Map();
    const byMbid = new Map();
    const ids = listens.map((l, i) => {
      parent[i] = i;
      const t = textKey(l.artist, l.title);
      if (byText.has(t)) union(byText.get(t), i); else byText.set(t, i);
      if (l.recordingMbid) {
        if (byMbid.has(l.recordingMbid)) union(byMbid.get(l.recordingMbid), i); else byMbid.set(l.recordingMbid, i);
      }
      return i;
    });
    return ids.map(find);
  }

  /**
   * listens: [{ ts (segundos), artist, title, album?, recordingMbid?, releaseMbid? }]
   * startTs, endTs: período analisado (inclusive), em segundos.
   * Devolve as `limit` músicas mais ouvidas em [startTs, endTs] com no máximo `maxRecent` escutas
   * depois de endTs (padrão 0: nenhuma). O 4º argumento pode ser o número limit (forma antiga).
   */
  function selectForgotten(listens, startTs, endTs, options = {}) {
    const { limit = 10, maxRecent = 0 } = typeof options === 'number' ? { limit: options } : options;
    const group = groupListens(listens);
    const stats = new Map();
    listens.forEach((l, i) => {
      const g = group[i];
      let s = stats.get(g);
      if (!s) { s = { plays: 0, recent: 0, lastInWindow: 0, variants: new Map(), listen: l, youtube: new Map() }; stats.set(g, s); }
      if (l.youtubeId) s.youtube.set(l.youtubeId, (s.youtube.get(l.youtubeId) || 0) + 1);
      if (l.ts > endTs) s.recent += 1;
      else if (l.ts >= startTs) {
        s.plays += 1;
        if (l.ts > s.lastInWindow) s.lastInWindow = l.ts;
        // grafia = artista + título como foram registrados (espaços sobrando não contam;
        // álbum e identificadores do MusicBrainz também não)
        const tidy = (x) => String(x || '').replace(/\s+/g, ' ').trim();
        const v = `${tidy(l.artist)}\u0000${tidy(l.title)}`;
        s.variants.set(v, (s.variants.get(v) || 0) + 1);
        if (!s.listen.recordingMbid && l.recordingMbid) s.listen = l;
      }
    });
    return [...stats.values()]
      .filter((s) => s.plays > 0 && s.recent <= maxRecent)
      .sort((a, b) => b.plays - a.plays || b.lastInWindow - a.lastInWindow)
      .slice(0, limit)
      .map((s) => {
        // grafias da mais usada para a menos usada; no empate, a mais curta (costuma ser a sem "Remastered")
        const variants = [...s.variants.entries()]
          .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
          .map(([key, plays]) => { const [artist, title] = key.split('\u0000'); return { artist, title, plays }; });
        return {
          artist: variants[0].artist, title: variants[0].title,
          album: s.listen.album || '',
          releaseMbid: s.listen.releaseMbid || '',
          plays: s.plays,
          recentPlays: s.recent,
          lastPlayed: s.lastInWindow,
          // vídeo do YouTube que veio nas escutas (origin_url), o mais frequente
          youtubeId: [...s.youtube.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '',
          spellings: variants.length,
          variants,
        };
      });
  }

  // ID de vídeo de um endereço do YouTube ou YouTube Music (origin_url das escutas).
  function youtubeIdFromUrl(url) {
    let u;
    try { u = new URL(String(url || '')); } catch { return ''; }
    const host = u.hostname.replace(/^(www|m)\./, '');
    let id = '';
    if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com' || host === 'music.youtube.com') {
      id = u.searchParams.get('v') || '';
      const m = u.pathname.match(/^\/(shorts|embed|live)\/([^/]+)/);
      if (!id && m) id = m[2];
    }
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : '';
  }

  // Converte uma escuta da API do ListenBrainz para o formato acima.
  function fromListenBrainz(listen) {
    const m = listen.track_metadata || {};
    const map = m.mbid_mapping || {};
    const extra = m.additional_info || {};
    return {
      ts: listen.listened_at,
      artist: m.artist_name || '',
      title: m.track_name || '',
      album: m.release_name || '',
      recordingMbid: map.recording_mbid || extra.recording_mbid || '',
      releaseMbid: map.caa_release_mbid || map.release_mbid || '',
      youtubeId: youtubeIdFromUrl(extra.origin_url),
    };
  }

  const api = { normalizeTitle, normalizeArtist, textKey, groupListens, selectForgotten, fromListenBrainz, youtubeIdFromUrl };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ForgottenSelection = api;
})(typeof window !== 'undefined' ? window : globalThis);
