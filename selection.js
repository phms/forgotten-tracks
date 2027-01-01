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
   * Devolve as `limit` músicas mais ouvidas em [startTs, endTs] sem nenhuma escuta depois de endTs.
   */
  function selectForgotten(listens, startTs, endTs, limit = 10) {
    const group = groupListens(listens);
    const stats = new Map();
    listens.forEach((l, i) => {
      const g = group[i];
      let s = stats.get(g);
      if (!s) { s = { plays: 0, heardAfter: false, lastInWindow: 0, variants: new Map(), listen: l }; stats.set(g, s); }
      if (l.ts > endTs) s.heardAfter = true;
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
      .filter((s) => s.plays > 0 && !s.heardAfter)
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
          lastPlayed: s.lastInWindow,
          spellings: variants.length,
          variants,
        };
      });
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
    };
  }

  const api = { normalizeTitle, normalizeArtist, textKey, groupListens, selectForgotten, fromListenBrainz };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ForgottenSelection = api;
})(typeof window !== 'undefined' ? window : globalThis);
