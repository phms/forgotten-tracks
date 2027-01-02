// Confere se um vídeo do YouTube é mesmo a música pedida: artista, título e versão.
// Só entra sozinho na playlist o que não deixa dúvida; o resto vai para a pessoa decidir ou é recusado.
// Funções puras: o texto vem da API (título, canal e duração) e nada aqui chama a rede.
(function (root) {
  const S = () => root.ForgottenSelection;

  // Palavras que não mudam qual é a música.
  const NOISE = new Set(('official oficial video videos videoclip videoclipe clip clipe audio music musica lyric lyrics letra letras legendado legendada traducao ' +
    'hd hq uhd 4k 8k 1080p 720p 480p mv pv visualizer visualiser remaster remastered remasterizado remasterizada remasters version versao album single original bonus bonustrack ' +
    'track edition japan japanese deluxe expanded anniversary special explicit clean stereo mono wmv avi mp4 mpg mpeg flv mkv high quality full sub subs subtitulado ' +
    'espanol english studio topic vevo from the and with in of hi res digital digitally').split(' '));

  // Outra versão da mesma música: só serve se a pessoa ouviu essa versão.
  const VERSIONS = {
    live: /\b(live|ao vivo|en vivo|en directo|dal vivo|in concert|concert|concerto ao vivo|tour|pro ?shot|bootleg|festival|show)\b/,
    acoustic: /\b(acoustic|acustic[oa]|unplugged)\b/,
    remix: /\b(remix|rmx|club mix|extended mix|dance mix|dub mix|bootleg mix)\b/,
    demo: /\b(demo|rehearsal|outtake|ensaio)\b/,
    instrumental: /\binstrumental\b/,
    orchestral: /\b(orchestra|orchestral|orquestra|orquestral|symphonic|piano|string quartet|a cappella|acapella)\b/,
    rerecorded: /\b(re ?recorded|rerecorded|regravada|regravacao|new version|nova versao)\b/,
    medley: /\b(medley|mashup|pot ?pourri)\b/,
  };
  const VERSION_LABELS = {
    live: 'ao vivo', acoustic: 'acústica', remix: 'remix', demo: 'demo', instrumental: 'instrumental',
    orchestral: 'orquestrada ou no piano', rerecorded: 'regravação', medley: 'medley',
  };
  // Não é a gravação do artista, ou não é só a música.
  const COVER = /\b(cover|covers|covered|tribute|tributo)\b/;
  const REJECT = new RegExp('\\b(karaoke|tutorial|lesson|how to play|como tocar|reaction|reacts|react|backing track|nightcore|slowed|sped up|reverb|8d|' +
    'full album|album completo|album full|full concert|show completo|playthrough|play along|guitar tab|tabs|teaser|trailer|interview|entrevista|in the style of|originally performed|made famous|' +
    'parody|parodia|8 ?bit|ringtone|1 hour|10 hours|making of|guitar solo|drum cam|vocals only|isolated)\\b');
  // Título que sozinho não diz qual é a música.
const GENERIC = /^(?:(?:intro|introduction|outro|interlude|prelude|prologue|epilogue|overture|untitled|allegro|adagio|andante|largo|presto|menuet|minuet|sonata|symphony|sinfonia|concerto|suite|fugue|fuga|aria|finale|instrumental|solo|track|faixa|no|op|in|major|minor|\d+|[ivx]+|[a-g])(?: |$))+$/;

  const LONG_S = 20 * 60;
  const SHORT_S = 45;

  const simple = (s) => S().normalizeArtist(s);              // sem acento, pontuação, maiúsculas, "The" inicial e feat.
  const squash = (s) => s.replace(/ /g, '');
  const same = (a, b) => !!a && squash(a) === squash(b);
  const isNoise = (token) => NOISE.has(token) || /^(19|20)\d\d$/.test(token);

  function versionsIn(text) { return Object.keys(VERSIONS).filter((k) => VERSIONS[k].test(text)); }

  // Divide um título em partes: trechos entre colchetes ou parênteses e trechos separados por traço, barra etc.
  function split(title) {
    const parts = [];
    const push = (text, kind) => { const key = simple(text); if (key) parts.push({ key, kind, raw: text }); };
    const rest = String(title || '')
      .replace(/\.(wmv|avi|mp4|mpe?g|flv|mkv)\b/gi, ' ');
    for (const piece of rest.split(/([(\[{【][^()\[\]{}【】]*[)\]}】])/)) {
      if (/^[(\[{【]/.test(piece)) {
        if (!/^.\s*(feat|ft|featuring)\b/i.test(piece)) push(piece.slice(1, -1), 'bracket');
        continue;
      }
      piece.split(/(\s+[-–—]+\s*|\s*[–—]\s*|[-–—]\s+|\s*[|｜]\s*|\s+\/+\s*|\/\s+|:\s+|["“”«»])/).forEach((text, i, all) => {
        if (i % 2 === 0) push(text, /\//.test(all[i - 1] || '') || /\//.test(all[i + 1] || '') ? 'slash' : 'segment');
      });
    }
    return parts;
  }

  /**
   * Tira de um título o nome do artista, as palavras neutras e as marcas de versão.
   * Devolve { name: partes que sobram como nome, extras: trechos entre parênteses que sobram, versions, rejected,
   *           cover: trecho que diz ser cover, artist: o artista aparece no título, other: aparece "by" outra pessoa }.
   */
  function reduce(title, artists, wanted = null) {
    const out = { name: [], extras: [], versions: new Set(), rejected: false, cover: '', artist: false, other: '', slash: false };
    const tag = (text) => versionsIn(text).forEach((v) => out.versions.add(v));
    const isWanted = (key) => wanted && wanted.some((w) => same(w, key));
    for (const p of split(title)) {
      let { key } = p;
      if (artists.some((a) => same(a, key))) { out.artist = true; continue; }
      if (isWanted(key)) { out.name.push(key); continue; }
      if (REJECT.test(key)) { out.rejected = true; continue; }
      if (COVER.test(key)) { out.cover = key; continue; }
      const tokens = key.split(' ');
      if (tokens.every(isNoise)) continue;
      if (p.kind === 'bracket') {
        if (versionsIn(key).length) { tag(key); continue; }
        if (/^(part|participacao|participacion|com|con|with|prod)\b/.test(key) && !/^part( of)?( \d+| [ivx]+)?$/.test(key)) continue; // convidados
        if (/\b(remaster|remastered|bonus|edition|version|video|audio|lyrics?)\b/.test(key)) continue;
        out.extras.push(key);
        continue;
      }
      // "Música by Artista"
      const by = key.match(/^(.+) by (.+)$/);
      if (by) {
        if (artists.some((a) => same(a, by[2]))) { out.artist = true; key = by[1]; } else if (isWanted(by[1])) { out.other = by[2]; key = by[1]; }
      }
      // "Artista Música" sem separador
      const lead = artists.find((a) => key.startsWith(`${a} `));
      if (lead && !isWanted(key)) { out.artist = true; key = key.slice(lead.length + 1); }
      // palavras soltas no fim: "Música live 2006", "Música lyrics"
      if (!isWanted(key)) {
        if (wanted) {
          const words = key.split(' ');
          const cut = [];
          const loose = () => isNoise(words[words.length - 1]) || versionsIn(words.slice(-2).join(' ')).length || versionsIn(words[words.length - 1]).length;
          while (words.length > 1 && !isWanted(words.join(' ')) && loose()) cut.unshift(words.pop());
          tag(cut.join(' '));
          key = words.join(' ');
          if (!isWanted(key) && versionsIn(key).length) { tag(key); continue; } // "ao vivo em Tal Lugar"
          if (!isWanted(key) && out.name.length && p.kind !== 'slash' && versionsIn(cut.join(' ')).length) continue; // depois do nome: "on The Big Show"
        } else if (/ ao vivo$/.test(key)) { out.versions.add('live'); key = key.replace(/ ao vivo$/, ''); } else if (out.name.length && versionsIn(key).length) { tag(key); continue; }
      }
      if (p.kind === 'slash') out.slash = true;
      out.name.push(key);
    }
    return out;
  }

  // Semelhança entre 0 e 1 (distância de edição).
  function similarity(a, b) {
    const m = a.length, n = b.length;
    if (!m || !n) return 0;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const row = [i];
      for (let j = 1; j <= n; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = row;
    }
    return 1 - prev[n] / Math.max(m, n);
  }
  const numbers = (s) => (s.match(/\b(\d+|i{1,3}|iv|vi{0,3}|ix|x)\b/g) || []).filter((x) => x !== 'i').join(',');

  // O que se sabe da música pedida: os nomes e as versões de todas as grafias ouvidas.
  const wantedCache = new WeakMap(); // a mesma música é comparada com muitos vídeos
  function wantedOf(track) {
    if (wantedCache.has(track)) return wantedCache.get(track);
    const variants = [{ artist: track.artist, title: track.title }, ...(track.variants || [])];
    const artists = [...new Set(variants.map((v) => simple(v.artist)).filter(Boolean))];
    const songs = variants.map((v) => {
      const r = reduce(v.title, artists);
      const base = r.name.join(' ');
      return { base: base || simple(v.title), full: [base, ...r.extras].join(' ').trim() || simple(v.title), versions: [...r.versions].sort().join(',') };
    });
    const result = { artists, songs, wanted: [...new Set(songs.flatMap((s) => [s.full, s.base]))] };
    wantedCache.set(track, result);
    return result;
  }

  function channelOf(channel) {
    const name = String(channel || '');
    const topic = / - Topic$/i.test(name);
    const key = simple(name.replace(/ - Topic$/i, '').replace(/\((band|banda|official|oficial)\)/i, '').replace(/VEVO$/i, ''))
      .replace(/ (official|oficial|band|music|channel|canal)+$/, '');
    return { topic, key };
  }

  /**
   * track: { artist, title, variants? }; video: { title, channel, durationS? }.
   * Devolve { verdict: 'sure' | 'doubt' | 'no', score, official, reasons: [texto], kinds: [tipo de cada motivo],
   *           sameArtist: é do artista, mas o título é outro, sameTitle: o título confere }.
   */
  function judge(track, video) {
    const { artists, songs, wanted } = wantedOf(track);
    const got = reduce(video.title, artists, wanted);
    const no = (reason, { sameArtist = false } = {}) => ({
      verdict: 'no', score: 0, official: false, reasons: [reason], kinds: [], sameArtist, sameTitle: !sameArtist && got.name.some((p) => wanted.some((w) => same(w, p))),
    });
    if (got.rejected) return no('é karaokê, aula, álbum inteiro ou algo que não é só a música');

    // Artista
    const ch = channelOf(video.channel);
    const official = artists.some((a) => same(a, ch.key));
    const contains = (big, small) => ` ${big} `.includes(` ${small} `);
    const surname = (a) => a.split(' ').length > 2 && a.split(' ').pop();
    const near = artists.some((a) => contains(ch.key, a) || (ch.key.length > 3 && contains(a, ch.key)) || (surname(a) && got.name.includes(surname(a))));
    if (!official && !got.artist && (ch.topic || got.other) && !near) return no('é de outro artista');
    let name = got.name;
    if (!official && !got.artist && near) name = name.filter((p) => !artists.some((a) => surname(a) === p));

    // "(Fulano cover)": pode ser cover feito por outro ou uma música alheia que o próprio artista gravou.
    const reasons = [];
    if (got.cover) {
      const own = (official || got.artist) && !/\b(by|por)\b/.test(got.cover) && !artists.some((a) => contains(got.cover, a));
      if (!own) return no('é cover');
      reasons.push(['cover', 'o título diz que é cover']);
    }

    // Título
    const joined = name.join(' ');
    const all = [joined, ...got.extras].join(' ').trim();
    const exact = songs.some((s) => same(all, s.full)) || (!got.extras.length && songs.some((s) => same(joined, s.full)));
    if (!exact) {
      const base = songs.find((s) => same(joined, s.base) || same(joined, s.full));
      if (base) {
        const rest = [...got.extras, base.full.slice(base.base.length)].join(' ').trim();
        if (numbers(rest) || /\b(part|parte|pt|reprise|chapter|act)\b/.test(rest)) return no('é outra parte ou outra música');
        reasons.push(['subtitle', 'o subtítulo é diferente']);
      } else if (name.length > 1 && name.some((p) => wanted.some((w) => same(w, p)))) {
        if (!official && !got.artist) return no('é de outro artista');
        reasons.push(got.slash ? ['multi', 'o vídeo tem mais de uma música'] : ['extra', 'o título do vídeo tem algo a mais']);
      } else {
        const best = songs.find((s) => [joined, all].some((x) => similarity(x, s.full) >= 0.85 && numbers(x) === numbers(s.full)));
        if (!best) return no('o título é outro', { sameArtist: official || got.artist });
        reasons.push(['typo', 'o título é parecido, mas não igual']);
      }
    }
    if (!official && !got.artist) {
      if (!near && !exact) return no('o artista não aparece');
      reasons.push(['artist', near ? 'o nome do artista só aparece em parte' : 'o artista não aparece no vídeo']);
    }
    if (GENERIC.test(songs[0].full)) reasons.push(['generic', 'o nome da música é genérico demais']);

    // Versão: tem que ser a de alguma das grafias ouvidas
    const versions = [...got.versions].sort();
    if (!songs.some((s) => s.versions === versions.join(','))) {
      reasons.push(['version', versions.length ? `é versão ${versions.map((v) => VERSION_LABELS[v]).join(' e ')}`
        : `não parece ser a versão ${songs[0].versions.split(',').map((v) => VERSION_LABELS[v]).join(' e ')}`]);
    }
    if (video.durationS > LONG_S) reasons.push(['long', 'é longo demais para uma música']);
    else if (video.durationS && video.durationS < SHORT_S) reasons.push(['short', 'é curto demais']);

    const weight = { subtitle: 10, version: 15, typo: 12, extra: 20, multi: 30, cover: 25, artist: 35, generic: 15, long: 30, short: 30 };
    const score = 100 + (official ? 20 : 0) + (ch.topic ? 5 : 0) - reasons.reduce((sum, [k]) => sum + weight[k], 0);
    return { verdict: reasons.length ? 'doubt' : 'sure', score, official, reasons: reasons.map((r) => r[1]), kinds: reasons.map((r) => r[0]), sameArtist: false, sameTitle: true };
  }

  /**
   * Escolhe entre os resultados de uma busca (na ordem em que vieram).
   * Devolve { pick: vídeo ou null, options: [{ ...vídeo, reasons }] para a pessoa decidir }.
   */
  function choose(track, videos, { max = 5 } = {}) {
    const all = videos.map((video, i) => ({ video, i, ...judge(track, video) }));
    const judged = all.filter((j) => j.verdict !== 'no')
      .sort((a, b) => b.score - a.score || a.i - b.i);
    const sure = judged.find((j) => j.verdict === 'sure');
    if (sure) return { pick: sure.video, options: [] };
    // Só o subtítulo difere, é do canal do artista e não há outro título dele com esse começo: é a mesma música.
    const subtitled = judged.filter((j) => j.official && j.kinds.join() === 'subtitle');
    if (subtitled.length && new Set(subtitled.map((j) => S().normalizeTitle(j.video.title))).size === 1) return { pick: subtitled[0].video, options: [] };
    // Nada parecido: a música pode ter outro nome lá, então mostra o que há do próprio artista.
    const shown = judged.length ? judged.slice(0, max) : all.filter((j) => j.sameArtist).slice(0, 3);
    return { pick: null, options: shown.map((j) => ({ ...j.video, reasons: j.reasons })) };
  }

  const api = { judge, choose, similarity };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ForgottenMatcher = api;
})(typeof window !== 'undefined' ? window : globalThis);
