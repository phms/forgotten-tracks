// Rodar com: node --test tests/videos.test.cjs
const test = require('node:test');
const assert = require('node:assert');
const { textKey } = require('../selection.js');
require('../matcher.js');
const { createFinder } = require('../videos.js');

const mkMap = (init = {}) => { const m = new Map(Object.entries(init)); return { m, get: (k) => m.get(k), set: (k, v) => m.set(k, v) }; };
const song = (title, extra = {}) => ({ artist: 'Banda Azul', title, ...extra });
const key = (t) => textKey(t.artist, t.title);

// catálogo: id -> [título, canal, duração]; results: o que a busca devolve para cada título pedido
function fakeYt(catalog, results = {}) {
  const calls = { search: 0, details: [] };
  return {
    calls,
    async search(t) { calls.search++; return results[t.title] || []; },
    async videos(ids) {
      calls.details.push(ids.length);
      assert.ok(ids.length <= 50);
      return ids.filter((id) => catalog[id]).map((id) => ({ videoId: id, title: catalog[id][0], channel: catalog[id][1], durationS: catalog[id][2] || 200 }));
    },
  };
}
const setup = (catalog, results, { store, legacy } = {}) => {
  const yt = fakeYt(catalog, results);
  const o = { yt, store: mkMap(store), legacy: mkMap(legacy) };
  return { ...o, finder: createFinder(o) };
};

const CATALOG = {
  ok: ['Noite Clara', 'Banda Azul - Topic'],
  live: ['Noite Clara (Live)', 'Banda Azul - Topic'],
  wrong: ['Noite Escura', 'Banda Azul - Topic'],
  cover: ['Noite Clara', 'Outra Banda - Topic'],
};

test('confere todos os resultados da busca e escolhe o certo, não o primeiro', async () => {
  const { finder, yt, store } = setup(CATALOG, { 'Noite Clara': ['cover', 'wrong', 'live', 'ok'] });
  const r = await finder.find(song('Noite Clara'));
  assert.strictEqual(r.video.videoId, 'ok');
  assert.deepStrictEqual(yt.calls, { search: 1, details: [4] });
  // guardado: da próxima vez não gasta nada
  const again = await createFinder({ yt, store, legacy: mkMap() }).find(song('Noite Clara'));
  assert.strictEqual(again.video.videoId, 'ok');
  assert.strictEqual(yt.calls.search, 1);
});

test('na dúvida devolve as opções, guarda e não busca de novo; a escolha da pessoa vale', async () => {
  const { finder, yt, store } = setup(CATALOG, { 'Noite Clara': ['live', 'wrong'] });
  const t = song('Noite Clara');
  const r = await finder.find(t);
  assert.strictEqual(r.video, undefined);
  assert.deepStrictEqual(r.options.map((o) => o.videoId), ['live']);
  assert.deepStrictEqual((await finder.find(t)).options.map((o) => o.videoId), ['live']);
  assert.strictEqual(yt.calls.search, 1);
  assert.deepStrictEqual(finder.options(t).map((o) => o.videoId), ['live']);
  finder.approve(t, r.options[0]);
  const later = createFinder({ yt, store: mkMap(JSON.parse(JSON.stringify(Object.fromEntries(store.m)))), legacy: mkMap() });
  assert.strictEqual((await later.find(t)).video.videoId, 'live');
  assert.strictEqual(yt.calls.search, 1);
});

test('nada do artista: nenhuma opção, e a próxima vez busca de novo', async () => {
  const { finder, yt } = setup(CATALOG, { 'Noite Clara': ['cover'] });
  assert.deepStrictEqual(await finder.find(song('Noite Clara')), { options: [] });
  await finder.find(song('Noite Clara'));
  assert.strictEqual(yt.calls.search, 2);
});

test('vídeos guardados pela versão antiga: confere em lote antes de usar; só o errado gasta busca', async () => {
  const catalog = {}; const legacy = {}; const tracks = [];
  for (let i = 0; i < 60; i++) { catalog[`v${i}`] = [`Faixa Azul ${i}`, 'Banda Azul - Topic']; tracks.push(song(`Faixa Azul ${i}`)); legacy[key(tracks[i])] = `v${i}`; }
  legacy[key(tracks[7])] = 'v8'; // gravado errado
  const { finder, yt, store } = setup(catalog, { 'Faixa Azul 7': ['v8', 'v7'] }, { legacy });
  await finder.prefetch(tracks);
  assert.deepStrictEqual(yt.calls.details, [50, 9]);
  for (let i = 0; i < 60; i++) assert.strictEqual((await finder.find(tracks[i])).video.videoId, `v${i}`);
  assert.strictEqual(yt.calls.search, 1);
  assert.strictEqual(store.m.size, 60);
  assert.strictEqual(finder.rememberedIds(tracks[7]).has('v8'), true, 'lembra o que tinha posto no lugar');
});

test('vídeo que veio da escuta: vale mesmo sendo outra versão, mas não se for outra música ou estiver fora do ar', async () => {
  const { finder, yt } = setup(CATALOG, { 'Noite Clara': ['ok'] });
  assert.strictEqual((await finder.find(song('Noite Clara', { youtubeId: 'live' }))).video.videoId, 'live');
  assert.strictEqual(yt.calls.search, 0);
  assert.strictEqual((await finder.find(song('Noite Clara', { youtubeId: 'wrong' }))).video.videoId, 'ok');
  assert.strictEqual((await finder.find(song('Noite Clara', { youtubeId: 'sumiu' }))).video.videoId, 'ok');
});

test('vídeo que saiu do ar é esquecido e a próxima vez busca outro', async () => {
  const { finder } = setup(CATALOG, { 'Noite Clara': ['ok'] }, { legacy: { [key(song('Noite Clara'))]: 'ok' } });
  const t = song('Noite Clara');
  assert.strictEqual((await finder.find(t)).video.videoId, 'ok');
  finder.drop(t, 'ok');
  assert.strictEqual(finder.needsSearch(t), true);
  assert.deepStrictEqual(await finder.find(t), { options: [] }, 'não devolve o mesmo vídeo de novo');
});

test('diz se um item de playlist é a música, e se ainda vai precisar de busca', async () => {
  const t = song('Noite Clara');
  const { finder } = setup(CATALOG, {}, { legacy: { [key(song('Outra'))]: 'x' } });
  const item = (id) => ({ videoId: id, title: CATALOG[id][0], channel: CATALOG[id][1] });
  assert.strictEqual(finder.check(t, item('ok')).verdict, 'sure');
  assert.strictEqual(finder.check(t, item('live')).verdict, 'doubt');
  assert.strictEqual(finder.check(t, item('wrong')).verdict, 'no');
  finder.approve(t, item('wrong'));
  assert.strictEqual(finder.check(t, item('wrong')).verdict, 'sure', 'a pessoa disse que é');
  assert.strictEqual(finder.needsSearch(t), false);
  assert.strictEqual(finder.needsSearch(song('Outra')), false);
  assert.strictEqual(finder.needsSearch(song('Nova')), true);
});

test('registro guardado estragado não derruba', async () => {
  const t = song('Noite Clara');
  for (const bad of ['texto', 5, {}, { v: null }, { v: {} }, { o: 'x' }, { o: [null] }]) {
    const { finder } = setup(CATALOG, { 'Noite Clara': ['ok'] }, { store: { [key(t)]: bad } });
    assert.strictEqual((await finder.find(t)).video.videoId, 'ok');
  }
});

test('"não é esta": o vídeo recusado não volta, nem na busca nem na conferência', async () => {
  const { finder, yt, store } = setup(CATALOG, { 'Noite Clara': ['ok', 'live'] });
  const t = song('Noite Clara');
  finder.reject(t, 'ok');
  assert.strictEqual(finder.check(t, { videoId: 'ok', title: CATALOG.ok[0], channel: CATALOG.ok[1] }).verdict, 'no');
  assert.strictEqual(finder.rememberedIds(t).has('ok'), true);
  assert.deepStrictEqual((await finder.find(t)).options.map((o) => o.videoId), ['live']);
  const later = createFinder({ yt, store, legacy: mkMap({ [key(t)]: 'ok' }) });
  later.approve(t, { videoId: 'live', title: 'x', channel: 'y' });
  assert.strictEqual(later.rememberedIds(t).has('ok'), true, 'a recusa sobrevive à escolha');
  assert.strictEqual((await later.find(t)).video.videoId, 'live');
  later.approve(t, { videoId: 'ok', title: 'x', channel: 'y' });
  assert.strictEqual(later.check(t, { videoId: 'ok' }).verdict, 'sure', 'mudou de ideia');
});

test('duração do YouTube em segundos', () => {
  const { seconds } = require('../videos.js');
  assert.deepStrictEqual(['PT4M13S', 'PT1H2M', 'PT45S', 'P1DT1S', 'P0D', '', undefined].map(seconds), [253, 3720, 45, 86401, 0, 0, 0]);
});
