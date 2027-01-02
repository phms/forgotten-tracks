// Rodar com: node --test tests/playlist.test.cjs
const test = require('node:test');
const assert = require('node:assert');
require('../selection.js');
const playlist = require('../playlist.js');
const estimate = (tracks, videoCache, o) => playlist.estimate(tracks, finderOf({ videoCache }), o);

// Relógio falso: as esperas entre chamadas não gastam tempo de verdade.
function clock() { let t = 0; const waits = []; return { waits, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } }; }

// Achador falso em cima da busca do YouTube falso e de um cache chave -> id (o de verdade tem testes em videos.test.cjs).
const { textKey } = require('../selection.js');
const { judge } = require('../matcher.js');
const cacheKey = (t) => textKey(t.artist, t.title);
const finderOf = ({ yt, videoCache }) => ({
  prefetch: async () => {},
  needsSearch: (t) => !t.youtubeId && !videoCache.get(cacheKey(t)),
  rememberedIds: (t) => new Set([t.youtubeId, videoCache.get(cacheKey(t))].filter(Boolean)),
  check: (t, item) => (item.title ? judge(t, item) : { verdict: 'no', kinds: [], reasons: [] }),
  async find(t, retry) {
    let id = t.youtubeId || videoCache.get(cacheKey(t));
    if (!id) { id = await retry(() => yt.search(t)); if (id && !Array.isArray(id)) videoCache.set(cacheKey(t), id); }
    return Array.isArray(id) ? { options: id } : id ? { video: { videoId: id } } : { options: [] };
  },
  drop: (t) => videoCache.set(cacheKey(t), ''),
});
const withFinder = ({ videoCache = mkCache(), ...o }) => ({ ...o, finder: o.finder || finderOf({ yt: o.yt, videoCache }) });
const buildPlaylist = (o) => playlist.buildPlaylist({ ...clock(), ...withFinder(o) });

const mkCache = (init = {}) => { const m = new Map(Object.entries(init)); return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), m }; };
const track = (i, extra = {}) => ({ artist: 'A', title: `Song ${i}`, ...extra });

// YouTube falso com cota: cada operação gasta unidades; buscas têm limite próprio.
function fakeYt({ units = 10000, searches = 100, notFound = [] } = {}) {
  const playlists = new Map();
  const calls = { search: 0, add: 0, create: 0, list: 0 };
  const quota = () => Object.assign(new Error('YouTube (403): quotaExceeded'), { reason: 'quotaExceeded' });
  const spend = (n) => { if (units < n) throw quota(); units -= n; };
  return {
    calls, playlists,
    get units() { return units; },
    async createPlaylist() { spend(50); calls.create++; const id = `PL${playlists.size + 1}`; playlists.set(id, []); return id; },
    async listItems(id) { spend(1); calls.list++; return playlists.get(id).map((videoId) => ({ videoId })); },
    async search(t) { if (searches <= 0) throw quota(); searches--; calls.search++; return notFound.includes(t.title) ? '' : `vid_${t.title.replace(/\W/g, '')}`.padEnd(11, 'x').slice(0, 11); },
    async addItem(id, v) { spend(50); calls.add++; playlists.get(id).push(v); },
  };
}

test('estimativa: vídeo conhecido não gasta busca', () => {
  const tracks = Array.from({ length: 50 }, (_, i) => track(i, i < 10 ? { youtubeId: 'abcdefghijk' } : {}));
  const cache = mkCache({ [require('../selection.js').textKey('A', 'Song 10')]: 'zzzzzzzzzzz' });
  assert.deepStrictEqual(
    { ...estimate(tracks, cache), dailyUnits: undefined, dailySearches: undefined },
    { units: 50 + 50 * 50 + 39, searches: 39, dailyUnits: undefined, dailySearches: undefined });
});

test('cria a playlist com 50, usa o vídeo do ListenBrainz e guarda os achados', async () => {
  const yt = fakeYt();
  const cache = mkCache();
  const tracks = Array.from({ length: 50 }, (_, i) => track(i, i % 5 === 0 ? { youtubeId: `lbvideo${String(i).padStart(4, '0')}` } : {}));
  const r = await buildPlaylist({ tracks, yt, videoCache: cache, title: 't' });
  assert.strictEqual(r.added, 50);
  assert.strictEqual(yt.calls.search, 40);
  assert.strictEqual(cache.m.size, 40);
  assert.strictEqual(yt.units, 10000 - 2550);
  // segunda playlist com as mesmas músicas: nenhuma busca
  const r2 = await buildPlaylist({ tracks, yt, videoCache: cache, title: 't2' });
  assert.strictEqual(r2.added, 50);
  assert.strictEqual(yt.calls.search, 40);
});

test('cota acaba no meio: guarda o que entrou e continua sem duplicar', async () => {
  const yt = fakeYt({ units: 50 + 20 * 50 + 10 }); // dá para a playlist e 20 músicas
  const cache = mkCache();
  const tracks = Array.from({ length: 50 }, (_, i) => track(i));
  const r = await buildPlaylist({ tracks, yt, videoCache: cache, title: 't' });
  assert.strictEqual(r.quotaHit, true);
  assert.strictEqual(r.added, 20);
  assert.strictEqual(r.remaining.length, 30);
  // a busca da 21ª já foi feita e guardada
  assert.strictEqual(cache.m.size, 21);
  // no dia seguinte a cota volta; continua na mesma playlist, a partir das que faltam (ou da lista toda)
  const yt2 = Object.assign(fakeYt(), {});
  yt2.playlists.set(r.playlistId, yt.playlists.get(r.playlistId).slice());
  const r2 = await buildPlaylist({ tracks, yt: yt2, videoCache: cache, pending: { playlistId: r.playlistId }, title: 't' });
  assert.strictEqual(r2.quotaHit, false);
  assert.strictEqual(r2.skipped, 20, 'as 20 que já estavam não entram de novo');
  assert.strictEqual(r2.added, 30);
  assert.strictEqual(yt2.calls.create, 0, 'não cria outra playlist');
  assert.strictEqual(yt2.calls.search, 29, 'não busca de novo o que já achou');
  const items = yt2.playlists.get(r.playlistId);
  assert.strictEqual(items.length, 50);
  assert.strictEqual(new Set(items).size, 50);
});

test('acaba a cota de buscas: para e avisa, sem perder o que entrou', async () => {
  const yt = fakeYt({ searches: 5 });
  const tracks = Array.from({ length: 8 }, (_, i) => track(i));
  const r = await buildPlaylist({ tracks, yt, videoCache: mkCache(), title: 't' });
  assert.strictEqual(r.quotaHit, true);
  assert.strictEqual(r.added, 5);
  assert.strictEqual(r.remaining.length, 3);
});

test('música não encontrada no YouTube fica listada e o resto segue', async () => {
  const yt = fakeYt({ notFound: ['Song 2'] });
  const r = await buildPlaylist({ tracks: [track(1), track(2), track(3)], yt, videoCache: mkCache(), title: 't' });
  assert.strictEqual(r.added, 2);
  assert.deepStrictEqual(r.missing.map((t) => t.title), ['Song 2']);
});

// ---------- falhas passageiras, progresso salvo e playlist já começada ----------
const { isTransient, isQuotaError, explainStop, findStarted, SIGNATURE } = require('../playlist.js');
const err = (status, reason = '', message = '') => Object.assign(new Error(`YouTube (${status}): ${message || reason}`), { status, reason });
const aborted = () => err(409, 'SERVICE_UNAVAILABLE', 'The operation was aborted.');
const network = () => Object.assign(new Error('sem resposta'), { network: true });

// YouTube falso que guarda playlists com título e falha quando mandado: fail(op, n) devolve { error, applied } ou nada.
function flakyYt(fail = () => null) {
  const playlists = new Map();
  const n = {};
  const op = async (name, apply) => {
    n[name] = (n[name] || 0) + 1;
    const f = fail(name, n[name]);
    if (f?.applied) apply();
    if (f) throw f.error;
    return apply();
  };
  return {
    n, playlists,
    createPlaylist: (title, description) => op('create', () => { const id = `PL${playlists.size + 1}`; playlists.set(id, { id, title, description, publishedAt: '2027-01-02T20:00:00Z', items: [] }); return id; }),
    listMine: () => op('mine', () => [...playlists.values()].map(({ items, ...p }) => ({ ...p, count: items.length }))),
    listItems: (id) => op('list', () => playlists.get(id).items.map((videoId) => (typeof videoId === 'string' ? { videoId } : videoId))),
    hasVideo: (id, v) => op('has', () => playlists.get(id).items.includes(v)),
    search: (t) => op('search', () => `v_${t.title}`),
    addItem: (id, v) => op('add', () => { playlists.get(id).items.push(v); }),
    removeItem: (itemId) => op('remove', () => {
      for (const p of playlists.values()) { const i = p.items.findIndex((x) => x.itemId === itemId); if (i >= 0) { p.items.splice(i, 1); return; } }
      throw err(404, 'playlistItemNotFound');
    }),
  };
}
const build = (o) => buildPlaylist({ videoCache: mkCache(), title: 'T', description: `x ${SIGNATURE}`, ...o });
const list = (k) => Array.from({ length: k }, (_, i) => track(i));

test('quais erros são passageiros', () => {
  for (const e of [aborted(), err(500, 'backendError'), err(503, 'backendError'), err(429, 'rateLimitExceeded'), err(403, 'userRateLimitExceeded'), network(),
    err(429, 'rateLimitExceeded', "Quota exceeded for quota metric 'Queries' and limit 'Queries per minute per user'")]) assert.strictEqual(isTransient(e), true, e.message);
  for (const e of [err(401, 'authError'), err(403, 'quotaExceeded'), err(403, 'playlistForbidden'), err(404, 'videoNotFound'), err(400, 'invalid'), new Error('bug')]) assert.strictEqual(isTransient(e), false, e.message);
  assert.strictEqual(isQuotaError(err(429, 'rateLimitExceeded', "Quota exceeded for quota metric 'Search Queries' and limit 'Search Queries per day'")), true);
  assert.strictEqual(isQuotaError(err(429, 'rateLimitExceeded', "Quota exceeded for quota metric 'Queries' and limit 'Queries per minute'")), false);
});

test('409 ao adicionar: espera cada vez mais, tenta de novo e termina', async () => {
  const yt = flakyYt((op, k) => (op === 'add' && k >= 3 && k <= 5 ? { error: aborted() } : null));
  const seen = [];
  const r = await build({ tracks: list(4), yt, onRetry: (x) => seen.push(x.waitS) });
  assert.strictEqual(r.stopped, null);
  assert.strictEqual(r.added, 4);
  assert.deepStrictEqual(yt.playlists.get('PL1').items, ['v_Song 0', 'v_Song 1', 'v_Song 2', 'v_Song 3']);
  assert.strictEqual(seen.length, 3);
  assert.ok(seen[0] < seen[1] && seen[1] < seen[2]);
  assert.strictEqual(yt.n.search, 4, 'não busca de novo');
});

test('a chamada valeu apesar do erro: não põe a música duas vezes', async () => {
  for (const error of [aborted(), network(), err(503, 'backendError')]) {
    const yt = flakyYt((op, k) => (op === 'add' && k === 2 ? { error, applied: true } : null));
    const r = await build({ tracks: list(3), yt });
    assert.strictEqual(r.added, 3);
    assert.deepStrictEqual(yt.playlists.get('PL1').items, ['v_Song 0', 'v_Song 1', 'v_Song 2']);
  }
});

test('sem conseguir conferir se valeu, não insere de novo às cegas', async () => {
  const yt = flakyYt((op, k) => (op === 'add' && k === 1 ? { error: network(), applied: true } : op === 'has' && k <= 2 ? { error: network() } : null));
  const r = await build({ tracks: list(2), yt });
  assert.strictEqual(r.added, 2);
  assert.strictEqual(yt.playlists.get('PL1').items.length, 2);
});

test('criar a playlist falhou mas valeu: usa a que nasceu, sem criar outra', async () => {
  const yt = flakyYt((op, k) => (op === 'create' && k === 1 ? { error: aborted(), applied: true } : null));
  const r = await build({ tracks: list(2), yt, knownIds: [] });
  assert.strictEqual(yt.playlists.size, 1);
  assert.strictEqual(r.playlistId, 'PL1');
  // uma antiga de mesmo nome não é confundida com a nova
  const yt2 = flakyYt((op, k) => (op === 'create' && k === 2 ? { error: aborted() } : null));
  await yt2.createPlaylist('T', SIGNATURE);
  const r2 = await build({ tracks: list(2), yt: yt2, knownIds: ['PL1'] });
  assert.strictEqual(r2.playlistId, 'PL2');
  assert.strictEqual(yt2.playlists.get('PL1').items.length, 0);
});

test('parou de vez: devolve o que falta e continua na mesma playlist, sem repetir', async () => {
  for (const [error, kind] of [[aborted(), 'busy'], [network(), 'network'], [err(401, 'authError'), 'auth'], [err(403, 'quotaExceeded'), 'quota'], [err(403, 'forbidden', 'Nope'), 'other']]) {
    let on = true;
    const yt = flakyYt((op, k) => (on && op === 'add' && k >= 3 ? { error } : null));
    const cache = mkCache();
    const saves = [];
    const r = await build({ tracks: list(5), yt, videoCache: cache, onSave: (p) => saves.push(p) });
    assert.strictEqual(r.stopped.kind, kind);
    assert.strictEqual(r.added, 2);
    assert.deepStrictEqual(r.remaining.map((t) => t.title), ['Song 2', 'Song 3', 'Song 4']);
    // o progresso foi salvo a cada passo, e não só no fim
    assert.deepStrictEqual(saves.map((p) => [p.playlistId, p.tracks.length]), [['PL1', 5], ['PL1', 4], ['PL1', 3]]);
    assert.ok(explainStop(r.stopped, 3).length > 20);
    on = false;
    const r2 = await build({ tracks: r.remaining, yt, videoCache: cache, pending: { playlistId: r.playlistId } });
    assert.strictEqual(r2.stopped, null);
    assert.strictEqual(yt.playlists.size, 1);
    assert.deepStrictEqual(yt.playlists.get('PL1').items, [0, 1, 2, 3, 4].map((i) => `v_Song ${i}`));
  }
});

test('parou logo ao criar: nada se perde e a próxima tentativa cria', async () => {
  const yt = flakyYt((op) => (op === 'create' ? { error: err(503, 'backendError') } : null));
  const r = await build({ tracks: list(2), yt, knownIds: [] });
  assert.strictEqual(r.stopped.kind, 'busy');
  assert.strictEqual(r.playlistId, '');
  assert.strictEqual(r.remaining.length, 2);
});

test('falha passageira na busca também tenta de novo', async () => {
  const yt = flakyYt((op, k) => (op === 'search' && k === 1 ? { error: err(503, 'backendError') } : null));
  assert.strictEqual((await build({ tracks: list(1), yt })).added, 1);
});

test('vídeo que não existe mais não trava a playlist e sai do cache', async () => {
  const yt = flakyYt((op, k) => (op === 'add' && k === 1 ? { error: err(404, 'videoNotFound') } : null));
  const cache = mkCache();
  const r = await build({ tracks: list(3), yt, videoCache: cache });
  assert.deepStrictEqual(r.missing.map((t) => t.title), ['Song 0']);
  assert.strictEqual(r.added, 2);
  assert.ok(!cache.get(require('../selection.js').textKey('A', 'Song 0')));
});

test('playlist recém-criada ainda não encontrada: espera; apagada pela pessoa: para e explica', async () => {
  const yt = flakyYt((op, k) => (op === 'add' && k === 1 ? { error: err(404, 'playlistNotFound') } : null));
  assert.strictEqual((await build({ tracks: list(2), yt })).added, 2);
  const gone = flakyYt((op) => (op === 'list' ? { error: err(404, 'playlistNotFound') } : null));
  const r = await build({ tracks: list(2), yt: gone, pending: { playlistId: 'PLx' } });
  assert.strictEqual(r.stopped.kind, 'gone');
  assert.strictEqual(r.remaining.length, 2);
  assert.match(explainStop(r.stopped, 2), /não existe mais/);
});

test('alterações na playlist saem com pelo menos 1 segundo entre uma e outra', async () => {
  const c = clock();
  const times = [];
  const yt = flakyYt();
  const add = yt.addItem;
  yt.addItem = (...a) => { times.push(c.now()); return add(...a); };
  await buildPlaylist({ tracks: list(4), yt, videoCache: mkCache(), title: 'T', description: '', ...c });
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 1000);
});

test('acha a playlist já começada pelo nome e pela assinatura do app, e diz quanto dela bate com a lista', async () => {
  const yt = flakyYt();
  const tracks = list(4);
  const cache = mkCache(Object.fromEntries([0, 1, 2].map((i) => [require('../selection.js').textKey('A', `Song ${i}`), `v_Song ${i}`])));
  const mine = await yt.createPlaylist('T', `x ${SIGNATURE}`); // a que parou
  await yt.addItem(mine, 'v_Song 0'); await yt.addItem(mine, 'v_Song 1');
  await yt.createPlaylist('T', 'feita à mão');                 // mesmo nome, outra origem
  await yt.createPlaylist('Outro período', `x ${SIGNATURE}`);
  const empty = await yt.createPlaylist('T', `x ${SIGNATURE}`);
  const found = await findStarted({ yt, title: 'T', tracks, finder: finderOf({ yt, videoCache: cache }), ...clock() });
  assert.deepStrictEqual(found.map((f) => [f.id, f.count, f.matches]), [[mine, 2, 2], [empty, 0, 0]]);
  const r = await build({ tracks, yt, videoCache: cache, pending: { playlistId: mine } });
  assert.strictEqual(r.skipped, 2);
  assert.strictEqual(r.added, 2);
  assert.strictEqual(yt.n.search, 1, 'só busca a que ainda não tinha vídeo');
  assert.deepStrictEqual(yt.playlists.get(mine).items, [0, 1, 2, 3].map((i) => `v_Song ${i}`));
});

// ---------- o que já entrou, música a música, e playlist escolhida pelo nome ----------
const { trackStatuses, startRecord, markTrack, findByName } = playlist;

test('avisa o resultado de cada música: adicionada, já estava ou não encontrada', async () => {
  const yt = flakyYt();
  const id = await yt.createPlaylist('T', '');
  await yt.addItem(id, 'v_Song 1');
  const search = yt.search;
  yt.search = (t) => (t.title === 'Song 2' ? '' : search(t));
  const seen = [];
  await build({ tracks: list(4), yt, pending: { playlistId: id }, onTrack: (t, status) => seen.push(`${t.title}:${status}`) });
  assert.deepStrictEqual(seen, ['Song 0:added', 'Song 1:added', 'Song 2:missing', 'Song 3:added']);
});

test('música que já está na playlist com outro vídeo não entra de novo nem gasta busca', async () => {
  const yt = flakyYt();
  const id = await yt.createPlaylist('T', '');
  yt.playlists.get(id).items.push(
    { videoId: 'outro1', title: 'Let It Be (Remastered 2009)', channel: 'The Beatles - Topic' },
    { videoId: 'outro2', title: 'Nina Simone - Sinnerman (Live)', channel: 'Fã' },
    { videoId: 'outro3', title: 'Blue Lantern', channel: 'Invented Band - Topic' });
  const tracks = [{ artist: 'Beatles', title: 'Let It Be' }, { artist: 'Nina Simone', title: 'Sinnerman' }, { artist: 'Invented Band', title: 'Blue Window' }];
  const r = await build({ tracks, yt, pending: { playlistId: id } });
  assert.deepStrictEqual([r.skipped, r.added, yt.n.search], [2, 1, 1]);
});

test('situação de cada música da lista', () => {
  const tracks = list(4);
  const s = (o) => trackStatuses({ tracks, list: 'L', records: [], pending: null, videoCache: mkCache(), ...o });
  assert.deepStrictEqual(s({}), ['', '', '', ''], 'sem playlist, sem marca');
  let records = startRecord([], { playlistId: 'P', title: 'T', list: 'L' });
  assert.deepStrictEqual(s({ records }), ['left', 'left', 'left', 'left']);
  markTrack(records[0], tracks[0], 'added');
  markTrack(records[0], tracks[1], 'missing');
  assert.deepStrictEqual(s({ records }), ['added', 'missing', 'left', 'left']);
  assert.deepStrictEqual(s({ records, list: 'Outra' }), ['', '', '', ''], 'outra lista não herda');
  // outra playlist para a mesma lista: vale a mais nova; voltar à primeira recupera o que ela tinha
  records = startRecord(records, { playlistId: 'P2', title: 'T', list: 'L' });
  assert.deepStrictEqual(s({ records }), ['left', 'left', 'left', 'left']);
  records = startRecord(records, { playlistId: 'P', title: 'T', list: 'L' });
  assert.deepStrictEqual(s({ records }), ['added', 'missing', 'left', 'left']);
  assert.strictEqual(records.length, 2);
  for (let i = 0; i < 60; i++) records = startRecord(records, { playlistId: `X${i}`, title: 'T', list: `L${i}` });
  assert.ok(records.length <= 40, 'guarda só as mais recentes');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(records)), records);
});

test('progresso guardado pela versão anterior: o que não está entre as que faltam já tinha entrado', () => {
  const key = (i) => require('../selection.js').textKey('A', `Song ${i}`);
  const tracks = list(5);
  const videoCache = mkCache({ [key(0)]: 'v0', [key(1)]: 'v1', [key(3)]: 'v3' });
  const pending = { playlistId: 'P', title: 'L', tracks: tracks.slice(3) }; // sem "list", como era salvo
  const s = (o) => trackStatuses({ tracks, list: 'L', records: [], pending, videoCache, ...o });
  assert.deepStrictEqual(s({}), ['added', 'added', 'missing', 'left', 'left']);
  // continuou sem abrir a lista: o registro começa só com as que faltavam, mas sabe o que a playlist já tinha
  const records = startRecord([], { playlistId: 'P', title: 'L', list: 'L', before: true });
  records[0].had = ['v0', 'v1'];
  markTrack(records[0], tracks[3], 'added');
  markTrack(records[0], tracks[4], 'added');
  assert.deepStrictEqual(s({ records, pending: null }), ['added', 'added', 'missing', 'added', 'added']);
});

test('acha a playlist pelo nome exato; se não achar, sugere parecidas', async () => {
  const yt = flakyYt();
  for (const t of ['Metal', 'Metal', 'Canções', 'metal antigo']) await yt.createPlaylist(t, '');
  const find = (name) => findByName({ yt, name, ...clock() });
  assert.deepStrictEqual((await find(' Canções '.normalize('NFD'))).matches.map((p) => p.id), ['PL3']);
  assert.deepStrictEqual((await find('Metal')).matches.map((p) => p.id), ['PL1', 'PL2']);
  assert.deepStrictEqual(await find('cancoes'), { matches: [], similar: ['Canções'] });
  assert.deepStrictEqual(await find('Nada disso'), { matches: [], similar: [] });
});

test('playlist em que não dá para adicionar, ou cheia: para e diz o que fazer', async () => {
  for (const [reason, kind] of [['playlistItemsNotAccessible', 'readonly'], ['playlistOperationUnsupported', 'readonly'], ['playlistContainsMaximumNumberOfVideos', 'full']]) {
    const yt = flakyYt((op) => (op === 'add' ? { error: err(403, reason) } : null));
    const id = await yt.createPlaylist('T', '');
    const r = await build({ tracks: list(2), yt, pending: { playlistId: id } });
    assert.strictEqual(r.stopped.kind, kind);
    assert.match(explainStop(r.stopped, 2), /outra playlist/);
  }
});

test('avisa o que a playlist já tinha antes de começar', async () => {
  const yt = flakyYt();
  const id = await yt.createPlaylist('T', '');
  await yt.addItem(id, 'x1');
  const had = [];
  await build({ tracks: list(1), yt, pending: { playlistId: id }, onPresent: (items) => had.push(...items.map((i) => i.videoId)) });
  assert.deepStrictEqual(had, ['x1']);
});

// ---------- em dúvida, conferência da playlist e troca do que está errado ----------
const { checkPlaylist, replaceWrong, applyCheck } = playlist;
const item = (videoId, title, channel, itemId = `i_${videoId}`) => ({ itemId, videoId, title, channel });

test('música em dúvida não entra: fica para a pessoa escolher, e o resto segue', async () => {
  const yt = flakyYt();
  const search = yt.search;
  yt.search = (t) => (t.title === 'Song 1' ? [{ videoId: 'a' }, { videoId: 'b' }] : search(t));
  const seen = [];
  const r = await build({ tracks: list(3), yt, onTrack: (t, s) => seen.push(s) });
  assert.deepStrictEqual(seen, ['added', 'review', 'added']);
  assert.deepStrictEqual(r.review.map((t) => t.title), ['Song 1']);
  assert.deepStrictEqual(r.missing, []);
  assert.deepStrictEqual(yt.playlists.get('PL1').items, ['v_Song 0', 'v_Song 2']);
});

test('vídeo errado que já está na playlist não conta como a música: a certa entra', async () => {
  const yt = flakyYt();
  const id = await yt.createPlaylist('T', '');
  yt.playlists.get(id).items.push(item('velho', 'Another Thing', 'A - Topic'));
  const finder = { ...finderOf({ yt, videoCache: mkCache() }), rememberedIds: () => new Set(['velho']) };
  const r = await build({ tracks: list(1), yt, finder, pending: { playlistId: id } });
  assert.deepStrictEqual([r.added, r.skipped], [1, 0]);
});

test('conferência: certas, duvidosas, erradas, faltando, fora do ar, repetidas e de fora da lista', () => {
  const tracks = [...list(5), { artist: 'B', title: 'Blue Night' }];
  const videoCache = mkCache({ [cacheKey(track(2))]: 'err' });
  const items = [
    item('ok0', 'Song 0', 'A - Topic'), item('live1', 'Song 1 (Live)', 'A - Topic'), item('err', 'Other Name', 'A - Topic'),
    item('dead', 'Deleted video', ''), item('ok0', 'Song 0', 'A - Topic', 'i_rep'), item('mine', 'My Own Song', 'C - Topic'),
    item('cov', 'Blue Night', 'Z - Topic'),
  ];
  const r = checkPlaylist({ tracks, items, finder: finderOf({ videoCache }) });
  assert.deepStrictEqual(r.right.map((x) => [x.track.title, x.item.itemId]), [['Song 0', 'i_ok0']]);
  assert.deepStrictEqual(r.doubt.map((x) => [x.track.title, x.item.videoId]), [['Song 1', 'live1']]);
  assert.match(r.doubt[0].reasons.join(), /ao vivo/);
  // errada: o app a tinha posto para esta música (sure), ou tem o mesmo título e outro artista (só suspeita)
  assert.deepStrictEqual(r.wrong.map((x) => [x.track.title, x.item.videoId, x.ours]), [['Song 2', 'err', true], ['Blue Night', 'cov', false]]);
  assert.deepStrictEqual(r.missing.map((t) => t.title), ['Song 2', 'Song 3', 'Song 4', 'Blue Night']);
  assert.deepStrictEqual(r.gone.map((i) => i.videoId), ['dead']);
  assert.deepStrictEqual(r.repeated.map((i) => i.itemId), ['i_rep']);
  assert.deepStrictEqual(r.others.map((i) => i.videoId), ['mine']);
});

test('conferência: o erro continua apontado depois que a certa entrou', () => {
  const videoCache = mkCache({ [cacheKey(track(0))]: 'err' });
  const r = checkPlaylist({ tracks: list(1), items: [item('err', 'Other Name', 'A - Topic'), item('ok', 'Song 0', 'A - Topic')], finder: finderOf({ videoCache }) });
  assert.deepStrictEqual(r.wrong.map((x) => x.item.videoId), ['err']);
  assert.deepStrictEqual(r.missing, []);
});

test('conferência: o vídeo de uma música da lista nunca é dado como errado por causa de outra', () => {
  const videoCache = mkCache({ [cacheKey(track(0))]: 'x' });
  const r = checkPlaylist({ tracks: list(2), items: [item('x', 'Song 1', 'A - Topic')], finder: finderOf({ videoCache }) });
  assert.deepStrictEqual(r.wrong, []);
  assert.deepStrictEqual(r.missing.map((t) => t.title), ['Song 0']);
});

test('a conferência atualiza a situação de cada música', () => {
  const tracks = list(5);
  const records = startRecord([], { playlistId: 'P', title: 'T', list: 'L', before: true });
  records[0].had = ['x'];
  markTrack(records[0], tracks[3], 'review');
  markTrack(records[0], tracks[4], 'missing');
  applyCheck(records[0], { right: [{ track: tracks[0] }], doubt: [{ track: tracks[1] }], wrong: [{ track: tracks[2], ours: true }], missing: [tracks[2], tracks[3], tracks[4]] });
  assert.deepStrictEqual(trackStatuses({ tracks, list: 'L', records, pending: null, videoCache: mkCache() }), ['added', 'added', 'wrong', 'review', 'missing']);
});

test('troca: primeiro entra a certa, depois sai a errada; sem a certa, a errada fica', async () => {
  const yt = flakyYt();
  const id = await yt.createPlaylist('T', '');
  const bad = [item('e0', 'Zeta', 'A - Topic'), item('e1', 'Eta', 'A - Topic'), item('e2', 'Iota', 'A - Topic')];
  yt.playlists.get(id).items.push(...bad, item('ok2', 'Song 2', 'A - Topic'));
  const search = yt.search;
  yt.search = (t) => (t.title === 'Song 1' ? [{ videoId: 'talvez' }] : search(t));
  const finder = finderOf({ yt, videoCache: mkCache() });
  const wrong = list(3).map((t, i) => ({ track: t, item: bad[i] }));
  const r = await replaceWrong({ playlistId: id, wrong, yt, finder, ...clock() });
  assert.deepStrictEqual(r.removed.map((w) => w.item.videoId), ['e0', 'e2']);
  assert.deepStrictEqual(r.review.map((t) => t.title), ['Song 1']);
  assert.deepStrictEqual(yt.playlists.get(id).items.map((x) => x.videoId || x), ['e1', 'ok2', 'v_Song 0']);
});

test('troca: remoção que já valeu conta como feita; cota no meio devolve o que parou', async () => {
  const run = async (fail) => {
    const yt = flakyYt(fail);
    const id = await yt.createPlaylist('T', '');
    const bad = [item('e0', 'Zeta', 'A - Topic'), item('e1', 'Eta', 'A - Topic')];
    yt.playlists.get(id).items.push(...bad);
    const r = await replaceWrong({ playlistId: id, wrong: list(2).map((t, i) => ({ track: t, item: bad[i] })), yt, finder: finderOf({ yt, videoCache: mkCache() }), ...clock() });
    return { r, items: yt.playlists.get(id).items.map((x) => x.videoId || x) };
  };
  const a = await run((op, k) => (op === 'remove' && k === 1 ? { error: network(), applied: true } : null));
  assert.strictEqual(a.r.removed.length, 2);
  assert.deepStrictEqual(a.items, ['v_Song 0', 'v_Song 1']);
  const b = await run((op, k) => (op === 'add' && k === 2 ? { error: err(403, 'quotaExceeded') } : null));
  assert.deepStrictEqual([b.r.stopped.kind, b.r.removed.length], ['quota', 1]);
  assert.deepStrictEqual(b.items, ['e1', 'v_Song 0']);
  const c = await run((op) => (op === 'remove' ? { error: err(403, 'quotaExceeded') } : null));
  assert.deepStrictEqual([c.r.stopped.kind, c.r.removed.length], ['quota', 0]);
});

test('lê a playlist até aparecer o que acabou de entrar', async () => {
  const yt = flakyYt();
  const id = await yt.createPlaylist('T', '');
  let reads = 0;
  yt.listItems = async () => (++reads < 3 ? [] : [item('v1', 'Song 1', 'A')]);
  const r = await playlist.readPlaylist({ yt, playlistId: id, expect: 1, ...clock() });
  assert.deepStrictEqual([reads, r.length], [3, 1]);
  reads = -50;
  assert.deepStrictEqual(await playlist.readPlaylist({ yt, playlistId: id, expect: 1, ...clock() }), [], 'não espera para sempre');
});
