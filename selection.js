// Forgotten Tracks: escolhe as músicas mais ouvidas num período que não foram ouvidas depois dele.
// Funções puras, sem DOM nem rede, para poder testar com dados de exemplo (tests/).
(function (root) {
  // Trechos que indicam só outra edição da mesma gravação, não outra música.
  const EDITION_WORDS = /\b(remaster(ed)?|\d{4} remaster|mono|stereo|deluxe|bonus( track)?|single version|album version|radio edit|explicit|clean)\b/;

  // Marca de versão ao vivo, no começo de um trecho entre parênteses ou depois de um traço: "Live", "Ao Vivo",
  // "Live at Wembley", "Live 1985", "2011 Live", "Versão ao vivo". Títulos como "Live and Let Die", "Live Forever"
  // e "Long Live" não batem. Versão ao vivo conta como a mesma música.
  const AFTER_LIVE = 'at|in|from|on(?=\\s+\\S)|versions?|versao|sessions?|recordings?|recorded|performance|take|video|audio|album|bootleg|bonus|show|concert|tour|broadcast|edit|' +
    'studio|bbc|radio|mtv|acoustic|acustic[oa]|unplugged|remix|medley|em|na|nos|nas|en|au|aus|im|no(?!\\s+(?:more|longer)\\b)';
  const LIVE_MARK = '(?:(?:(?:\\d{4}|recorded|acoustic|bbc|radio|official|studio)\\s+)*live' +
    `(?:\\s*$|\\s*[^\\w\\s'&-]|\\s+-|-\\s|\\s+'?\\d|\\s+(?:${AFTER_LIVE})\\b)|[^–—-]*\\b(?:ao vivo|en vivo|en directo|dal vivo)\\b)`;
  const LIVE_INNER = new RegExp(`^\\s*${LIVE_MARK}`);
  const LIVE_TAIL = new RegExp(`(?:\\s+[–—-]\\s*|[–—-]\\s+)(${LIVE_MARK}.*)$`);
  const LIVE_WORDS = /\b(live|ao vivo|en vivo|en directo|dal vivo)\b/g;
  // Ao vivo que também é outra versão: sai só o "ao vivo", e "(Live Acoustic)" fica igual a "(Acoustic)".
  const OTHER_VERSION = /\b(acoustic|acustic[oa]|unplugged|remix|rmx|demo|instrumental|karaoke|cover|dub)\b/;

  const stripLive = (m, inner) => (OTHER_VERSION.test(inner) ? m.replace(LIVE_WORDS, ' ') : '');

  function stripEdition(s) {
    return s
      // "(Remastered 2011)", "[Deluxe Edition]", "(Live at Wembley)"...
      .replace(/\s*[\(\[]([^\)\]]*)[\)\]]/g, (m, inner) => {
        if (EDITION_WORDS.test(inner)) return '';
        return LIVE_INNER.test(inner) ? stripLive(m, inner) : m;
      })
      // "Song - 2011 Remaster", "Song - Radio Edit"
      .replace(/\s+-\s+(.*)$/, (m, tail) => (EDITION_WORDS.test(tail) ? '' : m))
      // "Song - Live", "Song - Ao Vivo"
      .replace(LIVE_TAIL, stripLive);
  }

  const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  function basic(s) {
    return String(s || '')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // tira acentos
      .toLowerCase().replace(/ς/g, 'σ') // o sigma do fim da palavra é a mesma letra
      .replace(/[’`´]/g, "'");
  }

  // Letras e números de alfabetos não latinos (grego, cirílico, árabe, japonês, coreano...), que ficam na chave.
  // Faixas por extenso, e não \p{L}, para dar o mesmo resultado no forgotten_tracks.py (OTHER_LETTERS).
  // O que é latino fora de a-z (ø, ß, ² etc.) segue descartado, como sempre: mudar isso muda chaves já guardadas.
  const OTHER_LETTERS =
    '\u0370-\u0373\u0376\u0377\u037b-\u037d\u037f\u0386\u0388-\u03f5\u03f7-\u0481\u0483-\u0559\u0560-\u0588' + // grego, cirílico, armênio
    '\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7-\u05f2\u0610-\u061a\u0620-\u0669\u066e-\u06d3\u06d5-\u06ff' + // hebraico, árabe
    '\u0710-\u0963\u0966-\u096f\u0971-\u0e3e\u0e40-\u0e4e\u0e50-\u0e59\u0e80-\u10fa\u10fc-\u135f\u1369-\u13ff' + // índicos, tailandês, georgiano, etíope...
    '\u1401-\u166c\u166f-\u167f\u1681-\u169a\u16a0-\u16ea\u16ee-\u1cff\u1f00-\u1fbc\u1fc2-\u1fcc\u1fd0-\u1fdb\u1fe0-\u1fec\u1ff2-\u1ffc' +
    '\u2c00-\u2c5f\u2c80-\u2ce4\u2ceb-\u2cf3\u2d00-\u2dff\u2e80-\u2fd5\u3005-\u3007\u3021-\u302f\u3031-\u3035\u3038-\u303c' + // ideogramas, kana
    '\u3041-\u309a\u309d-\u309f\u30a1-\u30fa\u30fc-\u318e\u31a0-\u31bf\u31f0-\u31ff\u3400-\u4dbf\u4e00-\ua48c\ua4d0-\ua4fd\ua500-\ua60c' +
    '\ua610-\ua6ef\ua800-\uab2e\uab70-\ud7ff\uf900-\ufaff\ufb13-\ufd3d\ufd50-\ufdfb\ufe70-\ufefc\uff66-\uffdc\u{20000}-\u{3ffff}';
  const SEPARATORS = new RegExp(`[^a-z0-9${OTHER_LETTERS}]+`, 'gu');

  function clean(s) {
    const main = s.replace(/\s*[\(\[]?\b(feat|ft|featuring)\b\.?[^\)\]]*[\)\]]?/g, ''); // participações
    const key = main
      .replace(/&/g, ' and ')
      .replace(SEPARATORS, ' ')
      .replace(/^the /, '')
      .trim();
    // Nome só com símbolos ("÷", "!!!", "★"): fica como está, senão todos dariam a mesma chave vazia.
    return key || tidy(main) || tidy(s);
  }

  function normalizeTitle(title) {
    const b = basic(title);
    return clean(stripEdition(b)) || tidy(b);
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
