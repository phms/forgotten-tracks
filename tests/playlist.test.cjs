// Rodar com: node --test tests/playlist.test.cjs
const test = require('node:test');
const assert = require('node:assert');
require('../selection.js');
const { estimate, buildPlaylist } = require('../playlist.js');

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
