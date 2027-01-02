// Rodar com: node --test tests/tracklist.test.cjs
const test = require('node:test');
const assert = require('node:assert');
const { parse, readFile, MAX_BYTES } = require('../tracklist.js');

const track = (i, extra = {}) => ({ artist: 'A', title: `M${i}`, plays: 9, recentPlays: 1, lastPlayed: 1500000000, variants: [{ artist: 'A', title: `M${i}`, plays: 9 }], ...extra });
const file = (extra = {}) => ({
  format: 'forgotten-tracks-list', version: 1,
  period: { startTs: 1400000000, endTs: 1600000000 }, options: { limit: 50, maxRecent: 1 }, source: { listens: 1234, lastListen: 1700000000 },
  tracks: [track(1), track(2)], ...extra,
});
const read = (x) => parse(JSON.stringify(x));

test('lê a lista do script no formato que a tela e a playlist usam', () => {
  const r = read(file());
  assert.deepStrictEqual(r.range, { startTs: 1400000000, endTs: 1600000000 });
  assert.deepStrictEqual(r.options, { limit: 50, maxRecent: 1 });
  assert.deepStrictEqual(r.source, { listens: 1234, lastListen: 1700000000 });
  assert.deepStrictEqual(r.tracks[0], { ...track(1), youtubeId: '', spellings: 1 });
});

test('só passa adiante os campos conhecidos', () => {
  const r = read(file({ tracks: [track(1, { youtubeId: 'https://x', html: '<b>', __proto__: null })], extra: 1 }));
  assert.deepStrictEqual(Object.keys(r.tracks[0]).sort(), ['artist', 'lastPlayed', 'plays', 'recentPlays', 'spellings', 'title', 'variants', 'youtubeId']);
  assert.strictEqual(r.tracks[0].youtubeId, '');
});

test('histórico do Last.fm aberto por engano: explica o que fazer', () => {
  assert.throws(() => read([[{ artist: { '#text': 'A' }, name: 'B' }]]), /forgotten_tracks\.py/);
  assert.throws(() => read([{ track: [] }]), /forgotten_tracks\.py/);
});

test('recusa arquivo inválido com mensagem clara', () => {
  assert.throws(() => parse('{"format"'), /não é um JSON válido/);
  for (const x of [null, 3, {}, { format: 'outro' }]) assert.throws(() => read(x), /não é uma lista/);
  assert.throws(() => read(file({ version: 2 })), /versão/);
  assert.throws(() => read(file({ tracks: [] })), /nenhuma música/);
  assert.throws(() => read(file({ tracks: 'x' })), /danificada/);
  assert.throws(() => read(file({ tracks: Array.from({ length: 101 }, (_, i) => track(i)) })), /100/);
  assert.throws(() => parse('x'.repeat(MAX_BYTES + 1)), /grande/);
  for (const bad of [{ title: '' }, { title: 5 }, { artist: null }, { title: 'x'.repeat(2000) }, { plays: -1 }, { plays: 'muitas' }, { plays: 1.5 }, { lastPlayed: 1e18 }, { variants: 'x' }, { variants: [{}] }]) {
    assert.throws(() => read(file({ tracks: [track(1), track(2, bad)] })), /música 2/, JSON.stringify(bad));
  }
  for (const period of [null, {}, { startTs: 5, endTs: 1 }, { startTs: 'a', endTs: 2 }]) assert.throws(() => read(file({ period })), /período/);
});

test('opções e origem são opcionais', () => {
  const r = read(file({ options: undefined, source: { listens: 'x' } }));
  assert.strictEqual(r.options, null);
  assert.strictEqual(r.source, null);
});

test('arquivo grande é recusado pelo tamanho, sem ser lido', async () => {
  const big = { size: 200e6, text: () => { throw new Error('não devia ler'); } };
  await assert.rejects(readFile(big), /forgotten_tracks\.py/);
  assert.strictEqual((await readFile({ size: 10, text: async () => JSON.stringify(file()) })).tracks.length, 2);
});
