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
    if (e?.reason === 'playlistContainsMaximumNumberOfVideos') return 'full';
    if (['playlistItemsNotAccessible', 'playlistOperationUnsupported', 'playlistForbidden'].includes(e?.reason)) return 'readonly';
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
      case 'readonly': return 'O YouTube não deixa adicionar músicas a essa playlist. Escolha outra playlist ou crie uma nova.';
      case 'full': return 'Essa playlist chegou ao limite de vídeos do YouTube. Escolha outra playlist ou crie uma nova.';
      default: return `O YouTube recusou o pedido (${message}). ${left} Para tentar de novo, ${again}.`;
    }
  }

  // Quanto vai custar: vídeo já conhecido (vindo do ListenBrainz ou achado antes) não gasta busca.
  // Cada busca é seguida de 1 unidade para ler título, canal e duração dos resultados.
  function estimate(tracks, finder, { resume = false } = {}) {
    const searches = tracks.filter((t) => finder.needsSearch(t)).length;
    const units = searches + (resume ? Math.ceil(tracks.length / 50) * COST.listPage : COST.playlist) + tracks.length * COST.item;
    return { units, searches, dailyUnits: DAILY_UNITS, dailySearches: DAILY_SEARCHES };
  }

  // O que já está numa playlist. Um item conta como a música se passar na conferência de artista e título, mesmo
  // que seja outra versão (para não repetir); só o nome parecido, sem o artista, não conta.
  const isSong = (finder, t, item) => {
    const r = finder.check(t, item);
    return r.verdict === 'sure' || (r.verdict === 'doubt' && !r.kinds.includes('artist'));
  };
  function contentsOf(items, finder) {
    const ids = new Set(items.map((i) => i.videoId));
    return {
      has: (t, videoId) => (!!videoId && ids.has(videoId)) || items.some((i) => i.title && isSong(finder, t, i)),
      hasVideo: (videoId) => ids.has(videoId),
      add: (videoId) => ids.add(videoId),
    };
  }

  // ---------- registro do que já entrou, por lista e playlist ----------
  // records: [{ playlistId, title, list, done: { chave da música: 'added' | 'missing' | 'review' | 'wrong' | 'left' }, before?, had? }], a mais nova primeiro.
  // list: nome da lista de músicas (o do período), que não é o da playlist quando a pessoa escolhe uma existente.
  // before: o começo foi feito por uma versão sem registro; had: vídeos que a playlist já tinha ao continuar.
  const MAX_RECORDS = 40;

  function startRecord(records, { playlistId, title, list, before = false }) {
    const same = (r) => r.playlistId === playlistId && r.list === list;
    const record = records.find(same) || { playlistId, title, list, done: {}, ...(before ? { before } : {}) };
    return [record, ...records.filter((r) => !same(r))].slice(0, MAX_RECORDS);
  }

  function markTrack(record, track, status) { record.done[keyOf(track)] = status; }

  // Situação de cada música da lista: 'added' (está na playlist), 'missing' (não achada no YouTube), 'review' (em
  // dúvida, para a pessoa escolher), 'wrong' (há outro vídeo no lugar dela), 'left' (ainda não foi) ou '' (nenhuma playlist começada com esta lista).
  function trackStatuses({ tracks, list, records, pending, videoCache }) {
    const mine = pending && (pending.list || pending.title) === list ? pending : null;
    const record = mine ? records.find((r) => r.playlistId === mine.playlistId && r.list === list) : records.find((r) => r.list === list);
    if (!mine && !record) return tracks.map(() => '');
    const waiting = new Set((mine?.tracks || []).map(keyOf));
    const before = record ? record.before : true;
    const had = record?.had && new Set(record.had);
    return tracks.map((t) => {
      const key = keyOf(t);
      if (record?.done[key]) return record.done[key];
      if (waiting.has(key) || !before) return 'left';
      // feita antes de haver registro: se não está entre as que faltam, já passou por ela
      const video = t.youtubeId || videoCache.get(key);
      if (!video) return 'missing';
      return !had || had.has(video) ? 'added' : 'left';
    });
  }

  /**
   * Playlists da conta com exatamente este nome (sem contar espaços nas pontas). Se não houver,
   * similar traz nomes que só diferem em maiúsculas, acentos ou pontuação.
   */
  async function findByName({ yt, name, sleep = realSleep, onRetry }) {
    const exact = (s) => String(s || '').normalize('NFC').trim();
    const loose = (s) => root.ForgottenSelection.normalizeArtist(s);
    const mine = await withRetry(() => yt.listMine(), { sleep, onRetry });
    const matches = mine.filter((p) => exact(p.title) === exact(name));
    const similar = matches.length ? [] : [...new Set(mine.filter((p) => loose(p.title) === loose(name)).map((p) => p.title))].slice(0, 3);
    return { matches, similar };
  }

  /**
   * Playlists da conta que este app criou com o mesmo nome: uma delas pode ser a que parou no meio.
   * Devolve [{ id, title, publishedAt, count, matches }], a que mais bate com a lista primeiro.
   * matches: quantas músicas da lista já estão nela.
   */
  async function findStarted({ yt, title, tracks, finder, sleep = realSleep, onRetry }) {
    const retry = (fn) => withRetry(fn, { sleep, onRetry });
    const mine = (await retry(() => yt.listMine())).filter((p) => p.title === title && String(p.description || '').includes(SIGNATURE));
    const found = [];
    for (const p of mine) {
      const items = p.count !== 0 ? await retry(() => yt.listItems(p.id)) : [];
      const inside = contentsOf(items, finder);
      const matches = tracks.filter((t) => [...finder.rememberedIds(t)].some(inside.hasVideo) || inside.has(t)).length;
      found.push({ id: p.id, title: p.title, publishedAt: p.publishedAt || '', count: items.length, matches });
    }
    return found.sort((a, b) => b.matches - a.matches || (a.publishedAt < b.publishedAt ? 1 : -1));
  }

  /**
   * yt: { createPlaylist(title, description) -> id, listMine() -> [{ id, title, description, publishedAt, count }],
   *       listItems(playlistId) -> [{ itemId, videoId, title, channel }], hasVideo(playlistId, videoId) -> boolean,
   *       addItem(playlistId, videoId), removeItem(itemId) }
   *     Os erros trazem `status` e `reason` da API, ou `network: true` se não houve resposta.
   * finder: quem acha e confere o vídeo de cada música (videos.js).
   * pending: { playlistId } para usar uma playlist que já existe (a que parou no meio ou a escolhida pela pessoa).
   * knownIds: playlists que já existiam antes de criar esta (para reconhecer a nova se a resposta se perder).
   * onSave({ playlistId, tracks }): chamado a cada passo com o que falta, para guardar o progresso.
   * onTrack(track, 'added' | 'missing' | 'review'): o resultado de cada música. onPresent(items): o que a playlist já tinha.
   * Devolve { playlistId, added, skipped, missing, review, remaining, quotaHit, stopped }. Erro da API não sobe: vem em
   * stopped = { kind, message }, com o que falta em remaining.
   */
  async function buildPlaylist({ tracks, yt, finder, pending, title, description, knownIds = [], onProgress, onRetry, onSave, onTrack, onPresent, sleep = realSleep, now = () => Date.now() }) {
    const result = { playlistId: pending?.playlistId || '', added: 0, skipped: 0, missing: [], review: [], remaining: [], quotaHit: false, stopped: null };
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
    let present = contentsOf([], finder);
    try {
      if (fresh) {
        const before = new Set(knownIds);
        result.playlistId = await withRetry(() => write(() => yt.createPlaylist(title, description)), {
          sleep, onRetry,
          applied: async () => (await yt.listMine()).find((p) => p.title === title && !before.has(p.id) && String(p.description || '').includes(SIGNATURE))?.id,
        });
      } else {
        // Ao continuar, não repete o que já está na playlist.
        const items = await withRetry(() => yt.listItems(result.playlistId), { sleep, onRetry });
        present = contentsOf(items, finder);
        onPresent?.(items);
      }
    } catch (e) { return stop(e, tracks); }
    save(tracks);

    const retry = (fn) => withRetry(fn, { sleep, onRetry });
    // Adianta, de 50 em 50, a conferência dos vídeos já conhecidos. Se falhar, cada um é conferido na sua vez.
    try { await finder.prefetch(tracks.filter((t) => !present.has(t)), retry); } catch (e) { return stop(e, tracks); }

    const missing = (t) => { result.missing.push(t); onTrack?.(t, 'missing'); };

    // Uma playlist recém-criada pode levar alguns segundos para ser encontrada.
    const retryable = (e) => isTransient(e) || (fresh && isMissingPlaylist(e));

    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      onProgress?.({ index: i, total: tracks.length, track: t });
      let videoId;
      try {
        const { video, options } = present.has(t) ? {} : await finder.find(t, retry);
        videoId = video?.videoId;
        if (present.has(t, videoId)) {
          result.skipped += 1;
          onTrack?.(t, 'added');
        } else if (options?.length) {
          result.review.push(t);
          onTrack?.(t, 'review');
        } else if (!videoId) missing(t);
        else {
          await withRetry(() => write(() => yt.addItem(result.playlistId, videoId)), {
            sleep, onRetry, retryable,
            applied: async () => ((await yt.hasVideo(result.playlistId, videoId)) ? true : undefined),
          });
          present.add(videoId);
          result.added += 1;
          onTrack?.(t, 'added');
        }
      } catch (e) {
        if (e?.reason === 'videoNotFound') { // o vídeo saiu do ar: segue sem ele, e a próxima playlist busca outro
          finder.drop(t, videoId);
          missing(t);
        } else return stop(e, tracks.slice(i));
      }
      if (i + 1 < tracks.length) save(tracks.slice(i + 1));
    }
    return result;
  }

  // ---------- conferência de uma playlist pronta ----------

  // Lê a playlist. O que acabou de entrar pode levar alguns segundos para aparecer na leitura.
  async function readPlaylist({ yt, playlistId, expect = 0, sleep = realSleep, onRetry }) {
    for (let attempt = 0; ; attempt++) {
      const items = await withRetry(() => yt.listItems(playlistId), { sleep, onRetry });
      if (items.length >= expect || attempt >= 4) return items;
      await sleep(3000);
    }
  }

  /**
   * Compara uma playlist com a lista. Serve para qualquer playlist, feita pelo app ou não.
   * right e doubt: [{ track, item, reasons }]; missing: [track]; gone: itens fora do ar; repeated: itens repetidos;
   * wrong: [{ track, item, reasons, ours }], itens que não são a música no lugar da qual estão: ours diz que foi o
   *   app que os pôs para ela; sem ours é suspeita (mesmo título, de outro artista ou cover);
   * others: itens que não têm a ver com a lista.
   */
  function checkPlaylist({ tracks, items, finder }) {
    const r = { right: [], doubt: [], wrong: [], missing: [], gone: [], repeated: [], others: [] };
    const free = new Set();
    const seen = new Set();
    for (const i of items) {
      if (!i.channel) r.gone.push(i); // vídeo apagado ou privado vem sem canal
      else if (seen.has(i.videoId)) r.repeated.push(i);
      else { seen.add(i.videoId); free.add(i); }
    }
    const judged = tracks.map((track) => ({ track, all: [...free].map((item) => ({ item, ...finder.check(track, item) })) }));
    const take = (verdict, into) => {
      for (const j of judged) {
        if (j.item) continue;
        const hit = j.all.find((x) => free.has(x.item) && x.verdict === verdict && !x.kinds.includes('artist'));
        if (!hit) continue;
        j.item = hit.item;
        free.delete(hit.item);
        into.push({ track: j.track, item: hit.item, reasons: hit.reasons });
      }
    };
    take('sure', r.right);
    take('doubt', r.doubt);
    for (const { track, item, all } of judged) {
      if (!item) r.missing.push(track);
      const remembered = finder.rememberedIds(track);
      const ours = all.find((x) => free.has(x.item) && remembered.has(x.item.videoId));
      const hit = ours || (!item && all.find((x) => free.has(x.item) && x.sameTitle));
      if (!hit) continue;
      free.delete(hit.item);
      r.wrong.push({ track, item: hit.item, reasons: hit.reasons, ours: !!ours });
    }
    r.others = [...free];
    return r;
  }

  // Passa o resultado da conferência para o registro. Quem falta continua como já estava se não tinha sido achada.
  function applyCheck(record, { right, doubt, wrong, missing }) {
    delete record.before;
    delete record.had;
    const absent = new Set(missing);
    for (const { track } of [...right, ...doubt]) markTrack(record, track, 'added');
    for (const t of missing) if (!['missing', 'review'].includes(record.done[keyOf(t)])) markTrack(record, t, 'left');
    for (const { track, ours } of wrong) if (ours && absent.has(track)) markTrack(record, track, 'wrong');
  }

  /**
   * Troca os itens errados que a pessoa marcou: põe a música certa (se ainda não estiver lá) e só então tira a errada.
   * Música que ficou em dúvida ou não foi achada mantém o item atual.
   * Devolve o resultado de buildPlaylist com removed: [{ track, item }].
   */
  async function replaceWrong({ playlistId, wrong, yt, finder, onTrack, onRemoved, sleep = realSleep, now = () => Date.now(), ...o }) {
    const inPlace = new Set();
    const r = await buildPlaylist({
      ...o, tracks: wrong.map((w) => w.track), yt, finder, sleep, now, pending: { playlistId },
      onTrack: (t, status) => { if (status === 'added') inPlace.add(t); onTrack?.(t, status); },
    });
    r.removed = [];
    for (const w of wrong.filter((x) => inPlace.has(x.track))) {
      await sleep(WRITE_GAP_MS);
      try {
        await withRetry(() => yt.removeItem(w.item.itemId), { sleep, onRetry: o.onRetry });
      } catch (e) {
        if (e?.status !== 404) { // 404: já saiu, por exemplo numa tentativa cuja resposta se perdeu
          if (!e?.status && !e?.network) throw e;
          r.stopped = r.stopped || { kind: stopKind(e), message: e.message };
          break;
        }
      }
      r.removed.push(w);
      onRemoved?.(w);
    }
    return r;
  }

  const api = { readPlaylist, checkPlaylist, applyCheck, replaceWrong, COST, DAILY_UNITS, DAILY_SEARCHES, SIGNATURE, estimate, buildPlaylist, findStarted, findByName, startRecord, markTrack, trackStatuses, explainStop, isQuotaError, isTransient };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ForgottenPlaylist = api;
})(typeof window !== 'undefined' ? window : globalThis);
