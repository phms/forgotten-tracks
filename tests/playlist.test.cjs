// Rodar com: node --test tests/playlist.test.cjs
const test = require('node:test');
const assert = require('node:assert');
require('../selection.js');
const playlist = require('../playlist.js');
const { estimate } = playlist;

// Relógio falso: as esperas entre chamadas não gastam tempo de verdade.
function clock() { let t = 0; const waits = []; return { waits, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } }; }
const buildPlaylist = (o) => playlist.buildPlaylist({ ...clock(), ...o });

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
    async listVideoIds(id) { spend(1); calls.list++; return playlists.get(id).slice(); },
    async search(t) { if (searches <= 0) throw quota(); searches--; calls.search++; return notFound.includes(t.title) ? '' : `vid_${t.title.replace(/\W/g, '')}`.padEnd(11, 'x').slice(0, 11); },
    async addItem(id, v) { spend(50); calls.add++; playlists.get(id).push(v); },
  };
}

test('estimativa: vídeo conhecido não gasta busca', () => {
  const tracks = Array.from({ length: 50 }, (_, i) => track(i, i < 10 ? { youtubeId: 'abcdefghijk' } : {}));
  const cache = mkCache({ [require('../selection.js').textKey('A', 'Song 10')]: 'zzzzzzzzzzz' });
  assert.deepStrictEqual(
    { ...estimate(tracks, cache), dailyUnits: undefined, dailySearches: undefined },
    { units: 50 + 50 * 50, searches: 39, dailyUnits: undefined, dailySearches: undefined });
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
    listVideoIds: (id) => op('list', () => playlists.get(id).items.slice()),
    hasVideo: (id, v) => op('has', () => playlists.get(id).items.includes(v)),
    search: (t) => op('search', () => `v_${t.title}`),
    addItem: (id, v) => op('add', () => { playlists.get(id).items.push(v); }),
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
  const found = await findStarted({ yt, title: 'T', tracks, videoCache: cache, ...clock() });
  assert.deepStrictEqual(found.map((f) => [f.id, f.count, f.matches]), [[mine, 2, 2], [empty, 0, 0]]);
  const r = await build({ tracks, yt, videoCache: cache, pending: { playlistId: mine } });
  assert.strictEqual(r.skipped, 2);
  assert.strictEqual(r.added, 2);
  assert.strictEqual(yt.n.search, 1, 'só busca a que ainda não tinha vídeo');
  assert.deepStrictEqual(yt.playlists.get(mine).items, [0, 1, 2, 3].map((i) => `v_Song ${i}`));
});
