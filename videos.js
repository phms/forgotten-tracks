// Acha o vídeo certo de cada música e lembra do que já foi conferido ou escolhido pela pessoa.
// Uma busca (search.list) custa 1 das 100 do dia, não importa quantos resultados traga; por isso cada busca
// traz muitos, e a conferência (matcher.js) usa título, canal e duração de videos.list, que custa 1 unidade por 50.
(function (root) {
  const DETAILS_PAGE = 50;

  const keyOf = (t) => root.ForgottenSelection.textKey(t.artist, t.title);
  const isVideo = (v) => !!v && typeof v.videoId === 'string' && !!v.videoId;

  /**
   * yt: { search(track) -> [videoId], videos([videoId]) -> [{ videoId, title, channel, durationS }] } (os que não existem mais não vêm)
   * store: { get(key), set(key, entrada) }, entrada = { v: vídeo, by: 'rule' | 'person' } ou { o: [opções em dúvida] },
   *   e no: [videoId] com os que a pessoa disse que não são a música.
   * legacy: { get(key) -> videoId }, vídeos guardados até a v20 sem conferência nenhuma.
   */
  function createFinder({ yt, store, legacy }) {
    const details = new Map(); // videoId -> vídeo, ou null se saiu do ar
    const dropped = new Set();
    const direct = (fn) => fn();
    const M = () => root.ForgottenMatcher;

    const entryOf = (t) => {
      const e = store.get(keyOf(t));
      if (isVideo(e?.v)) return { video: e.v, by: e.by };
      const options = Array.isArray(e?.o) ? e.o.filter(isVideo) : [];
      return options.length ? { options } : {};
    };
    const refused = (t) => { const no = store.get(keyOf(t))?.no; return Array.isArray(no) ? no : []; };
    const save = (t, entry, no = refused(t)) => store.set(keyOf(t), { ...entry, ...(no.length ? { no } : {}) });
    const alive = (id) => !!id && !dropped.has(id);
    const usable = (t, id) => alive(id) && !refused(t).includes(id);

    async function load(ids, retry = direct) {
      const unknown = [...new Set(ids)].filter((id) => alive(id) && !details.has(id));
      for (let i = 0; i < unknown.length; i += DETAILS_PAGE) {
        const page = unknown.slice(i, i + DETAILS_PAGE);
        const found = new Map((await retry(() => yt.videos(page))).map((v) => [v.videoId, v]));
        for (const id of page) details.set(id, found.get(id) || null);
      }
    }

    // O que já foi aprovado continua valendo, a não ser que a regra mude ou a grafia pedida seja de outra versão.
    function approved(t) {
      const { video, by } = entryOf(t);
      if (!video || !usable(t, video.videoId)) return null;
      if (by === 'person') return video;
      const r = M().judge(t, video);
      return r.verdict === 'sure' || (r.verdict === 'doubt' && r.kinds.every((k) => k === 'subtitle')) ? video : null;
    }

    const remember = (t, video, by, no) => save(t, {
      v: { videoId: video.videoId, title: video.title, channel: video.channel, ...(video.durationS ? { durationS: video.durationS } : {}) }, by,
    }, no);

    // Vídeos que já se conhece de uma música e ainda precisam de conferência.
    const unchecked = (t) => (approved(t) ? [] : [t.youtubeId, legacy.get(keyOf(t))].filter((id) => usable(t, id)));

    return {
      // Carrega de uma vez os dados dos vídeos já conhecidos (1 unidade por 50).
      prefetch: (tracks, retry) => load(tracks.flatMap(unchecked), retry),

      // Devolve { video } quando não há dúvida, ou { options } para a pessoa escolher (vazio: não achou).
      async find(t, retry = direct) {
        const known = approved(t);
        if (known) return { video: known };
        await load(unchecked(t), retry);
        const heard = usable(t, t.youtubeId) && details.get(t.youtubeId);
        if (heard && M().judge(t, heard).verdict !== 'no') return { video: heard }; // foi este que a pessoa ouviu
        const old = legacy.get(keyOf(t));
        const oldVideo = usable(t, old) && details.get(old);
        if (oldVideo && M().judge(t, oldVideo).verdict === 'sure') { remember(t, oldVideo, 'rule'); return { video: oldVideo }; }
        const waiting = entryOf(t).options?.filter((o) => usable(t, o.videoId));
        if (waiting?.length) return { options: waiting };

        const ids = (await retry(() => yt.search(t))).filter((id) => usable(t, id));
        await load(ids, retry);
        const { pick, options } = M().choose(t, ids.map((id) => details.get(id)).filter(Boolean));
        if (pick) { remember(t, pick, 'rule'); return { video: pick }; }
        if (options.length) save(t, { o: options });
        return { options };
      },

      // A pessoa disse que este vídeo é a música.
      approve(t, video) { dropped.delete(video.videoId); remember(t, video, 'person', refused(t).filter((id) => id !== video.videoId)); },

      // A pessoa disse que este vídeo não é a música.
      reject(t, videoId) {
        const { video, by, options } = entryOf(t);
        const no = [...refused(t).filter((id) => id !== videoId), videoId];
        if (video && video.videoId !== videoId) remember(t, video, by, no);
        else save(t, options ? { o: options.filter((o) => o.videoId !== videoId) } : {}, no);
      },

      // O vídeo saiu do ar: não usar mais.
      drop(t, videoId) { dropped.add(videoId); if (entryOf(t).video?.videoId === videoId) save(t, {}); },

      options: (t) => (entryOf(t).options || []).filter((o) => usable(t, o.videoId)),
      needsSearch: (t) => !approved(t) && !entryOf(t).options && !unchecked(t).length,

      // Um item de playlist é esta música? Mesmo formato de judge().
      check(t, item) {
        const { video, by } = entryOf(t);
        if (by === 'person' && video.videoId === item.videoId) return { verdict: 'sure', reasons: [], kinds: [], sameTitle: true };
        if (refused(t).includes(item.videoId)) return { verdict: 'no', reasons: ['você disse que não é esta'], kinds: [], sameTitle: false };
        return M().judge(t, item);
      },

      // Vídeos que o app já usou para esta música, certos ou não: servem para reconhecer o que ele mesmo pôs.
      rememberedIds: (t) => new Set([entryOf(t).video?.videoId, legacy.get(keyOf(t)), t.youtubeId, ...refused(t)].filter(Boolean)),
    };
  }

  // Duração no formato do YouTube ("PT4M13S") em segundos.
  function seconds(iso) {
    const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso || '');
    return m ? Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0) : 0;
  }

  const api = { createFinder, seconds };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ForgottenVideos = api;
})(typeof window !== 'undefined' ? window : globalThis);
