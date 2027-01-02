// Lista de músicas feita no computador pelo forgotten_tracks.py, aberta na página em vez do ListenBrainz.
// O arquivo é texto não confiável: só passam os campos conhecidos, com tipo e tamanho conferidos.
(function (root) {
  const FORMAT = 'forgotten-tracks-list';
  const VERSION = 1;
  const MAX_BYTES = 5 * 1024 * 1024;
  const MAX_TRACKS = 100;
  const MAX_TEXT = 1500;
  const MAX_VARIANTS = 10000;
  const MAX_TS = 4102444800; // 2100: acima disso não é data em segundos

  const isCount = (n, min = 0) => Number.isInteger(n) && n >= min && n <= 1e9;
  const isTs = (n) => Number.isInteger(n) && n > 0 && n <= MAX_TS;
  const isText = (s) => typeof s === 'string' && s.length <= MAX_TEXT;

  const tooBig = () => new Error('O arquivo é grande demais para ser uma lista. Se ele é o histórico do Last.fm, rode antes o forgotten_tracks.py no computador e abra aqui a lista que ele gravar.');

  function readVariant(v) {
    if (!v || !isText(v.artist) || !isText(v.title) || !isCount(v.plays, 1)) throw new Error();
    return { artist: v.artist, title: v.title, plays: v.plays };
  }

  function readTrack(t) {
    if (!t || !isText(t.artist) || !isText(t.title) || !(t.artist.trim() && t.title.trim())) throw new Error();
    if (!isCount(t.plays, 1) || !isCount(t.recentPlays) || !isTs(t.lastPlayed)) throw new Error();
    if (!Array.isArray(t.variants) || !t.variants.length || t.variants.length > MAX_VARIANTS) throw new Error();
    const variants = t.variants.map(readVariant);
    return {
      artist: t.artist, title: t.title, plays: t.plays, recentPlays: t.recentPlays, lastPlayed: t.lastPlayed,
      youtubeId: '', // o Last.fm não diz o vídeo: vem do que já foi achado antes ou da busca
      spellings: variants.length, variants,
    };
  }

  // Devolve { range: { startTs, endTs }, options, source, tracks }, com tracks como selectForgotten devolve.
  function parse(text) {
    if (text.length > MAX_BYTES) throw tooBig();
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('O arquivo não é um JSON válido ou está incompleto.'); }
    if (Array.isArray(data) || data?.recenttracks) {
      throw new Error('Este arquivo parece ser o histórico do Last.fm. Rode antes o forgotten_tracks.py no computador e abra aqui a lista que ele gravar.');
    }
    if (data?.format !== FORMAT) throw new Error('Este arquivo não é uma lista do forgotten_tracks.py.');
    if (data.version !== VERSION) throw new Error('A lista é de outra versão do script. Atualize o script e a página e gere a lista de novo.');
    const { period, options, source, tracks } = data;
    if (!isTs(period?.startTs) || !isTs(period?.endTs) || period.startTs > period.endTs) throw new Error('A lista está danificada: o período não é válido.');
    if (!Array.isArray(tracks)) throw new Error('A lista está danificada: faltam as músicas.');
    if (!tracks.length) throw new Error('A lista não tem nenhuma música.');
    if (tracks.length > MAX_TRACKS) throw new Error(`A lista tem ${tracks.length} músicas; o máximo é ${MAX_TRACKS}.`);
    return {
      range: { startTs: period.startTs, endTs: period.endTs },
      options: isCount(options?.limit, 1) && isCount(options?.maxRecent) ? { limit: options.limit, maxRecent: options.maxRecent } : null,
      source: isCount(source?.listens, 1) && isTs(source?.lastListen) ? { listens: source.listens, lastListen: source.lastListen } : null,
      tracks: tracks.map((t, i) => {
        try { return readTrack(t); } catch { throw new Error(`A lista está danificada: a música ${i + 1} não é válida.`); }
      }),
    };
  }

  // file: um File do navegador. O tamanho é conferido antes de ler (o histórico completo tem centenas de MB).
  async function readFile(file) {
    if (file.size > MAX_BYTES) throw tooBig();
    return parse(await file.text());
  }

  const api = { MAX_BYTES, parse, readFile };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ForgottenTrackList = api;
})(typeof window !== 'undefined' ? window : globalThis);
