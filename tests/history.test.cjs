// Rodar com: node --test tests/history.test.cjs
const test = require('node:test');
const assert = require('node:assert');
require('../selection.js'); // define ForgottenSelection, usado por history.js
const { createClient, PAGE } = require('../listenbrainz.js');
const { ensureHistory, memoryStore, resilientStore } = require('../history.js');

// API falsa com histórico mutável; conta as chamadas.
function fakeApi(initial) {
  const db = [...initial];
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    if (opts.signal?.aborted) throw new Error('aborted');
    const u = new URL(url);
    calls.push(u.search);
    const count = Number(u.searchParams.get('count') || 25);
    const max = Number(u.searchParams.get('max_ts'));
    const items = db.filter((l) => l.listened_at < max).sort((a, b) => b.listened_at - a.listened_at).slice(0, count);
    return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ payload: { listens: items } }) };
  };
  return { db, calls, fetchImpl };
}
const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };
const L = (ts, i) => ({ listened_at: ts, track_metadata: { artist_name: 'A', track_name: `T${i}` } });
const history = (n, from, step) => Array.from({ length: n }, (_, i) => L(from + i * step, i));
const ids = (listens) => listens.map((l) => `${l.ts}|${l.title}`).sort();

test('segunda visita com o mesmo período não chama a API', async () => {
  const api = fakeApi(history(2500, 1000, 10)); // ts 1000..25990
  const client = createClient({ fetchImpl: api.fetchImpl, ...clock() });
  const store = memoryStore();
  const a = await ensureHistory({ user: 'u', fromTs: 5000, nowTs: 30000, client, store, totalCount: 2500 });
  const first = api.calls.length;
  assert.ok(first >= 3);
  assert.strictEqual(a.listens.length, 2100);
  const b = await ensureHistory({ user: 'u', fromTs: 5000, nowTs: 30000, client, store, totalCount: 2500 });
  assert.strictEqual(api.calls.length, first, 'nenhuma chamada nova');
  assert.deepStrictEqual(ids(b.listens), ids(a.listens));
});

test('escutas novas: lê só o trecho depois da última visita', async () => {
  const api = fakeApi(history(1500, 1000, 10));
  const client = createClient({ fetchImpl: api.fetchImpl, ...clock() });
  const store = memoryStore();
  await ensureHistory({ user: 'u', fromTs: 0, nowTs: 20000, client, store, totalCount: 1500 });
  api.db.push(L(20500, 'nova1'), L(21000, 'nova2'));
  const before = api.calls.length;
  const r = await ensureHistory({ user: 'u', fromTs: 0, nowTs: 22000, client, store, totalCount: 1502 });
  assert.strictEqual(api.calls.length - before, 1, 'uma chamada para o trecho novo');
  assert.strictEqual(r.calls.older, 0);
  assert.strictEqual(r.listens.length, 1502);
  assert.strictEqual(new Set(ids(r.listens)).size, 1502, 'sem repetir');
  assert.strictEqual(r.countDiff, 0);
});

test('período ampliado para trás: lê só o que falta', async () => {
  const api = fakeApi(history(3000, 1000, 10)); // 1000..30990
  const client = createClient({ fetchImpl: api.fetchImpl, ...clock() });
  const store = memoryStore();
  await ensureHistory({ user: 'u', fromTs: 25000, nowTs: 40000, client, store, totalCount: 3000 });
  const before = api.calls.length;
  const r = await ensureHistory({ user: 'u', fromTs: 0, nowTs: 40000, client, store, totalCount: 3000 });
  // faltavam 2400 escutas (1000..24990): 3 páginas
  assert.strictEqual(api.calls.length - before, 3);
  assert.strictEqual(r.calls.newer, 0);
  assert.strictEqual(r.listens.length, 3000);
  assert.strictEqual(new Set(ids(r.listens)).size, 3000);
});

test('leitura interrompida guarda só o que foi lido por completo', async () => {
  const api = fakeApi(history(5000, 1000, 10)); // 1000..50990
  const c = clock();
  const store = memoryStore();
  const ctrl = new AbortController();
  let pages = 0;
  const fetchImpl = async (url, opts) => { if (++pages === 3) ctrl.abort(); return api.fetchImpl(url, opts); };
  const client = createClient({ fetchImpl, ...c });
  await assert.rejects(ensureHistory({ user: 'u', fromTs: 0, nowTs: 60000, client, store, signal: ctrl.signal, totalCount: 5000 }));
  const saved = await store.load('u');
  assert.ok(saved.listens.length > 0 && saved.listens.length < 5000);
  // o trecho marcado como lido tem exatamente as escutas do histórico nesse trecho
  const expected = api.db.filter((l) => l.listened_at >= saved.fromTs && l.listened_at < saved.toTs).length;
  assert.strictEqual(saved.listens.length, expected);
  // a visita seguinte completa sem repetir
  const client2 = createClient({ fetchImpl: api.fetchImpl, ...clock() });
  const r = await ensureHistory({ user: 'u', fromTs: 0, nowTs: 60000, client: client2, store, totalCount: 5000 });
  assert.strictEqual(r.listens.length, 5000);
  assert.strictEqual(new Set(ids(r.listens)).size, 5000);
});

test('importação trouxe escutas antigas: avisa a diferença, não relê sozinho', async () => {
  const api = fakeApi(history(500, 10000, 10));
  const client = createClient({ fetchImpl: api.fetchImpl, ...clock() });
  const store = memoryStore();
  await ensureHistory({ user: 'u', fromTs: 0, nowTs: 20000, client, store, totalCount: 500 });
  api.db.push(L(5000, 'importada'), L(5001, 'importada2'));
  api.db.push(L(20500, 'nova'));
  const before = api.calls.length;
  const r = await ensureHistory({ user: 'u', fromTs: 0, nowTs: 21000, client, store, totalCount: 503 });
  assert.strictEqual(api.calls.length - before, 1, 'só o trecho novo, sem reler tudo');
  assert.strictEqual(r.countDiff, 2, 'duas escutas antigas a mais');
  assert.strictEqual(r.listens.length, 501);
  // na análise seguinte, sem mudança nova, continua sem reler e o aviso segue igual
  const r2 = await ensureHistory({ user: 'u', fromTs: 0, nowTs: 21000, client, store, totalCount: 503 });
  assert.strictEqual(api.calls.length - before, 1);
  assert.strictEqual(r2.countDiff, 2);
  // reler tudo (o botão apaga o guardado): inclui as importadas e zera a diferença
  await store.clear('u');
  const r3 = await ensureHistory({ user: 'u', fromTs: 0, nowTs: 21000, client, store, totalCount: 503 });
  assert.strictEqual(r3.listens.length, 503);
  const r4 = await ensureHistory({ user: 'u', fromTs: 0, nowTs: 21000, client, store, totalCount: 503 });
  assert.strictEqual(r4.countDiff, 0);
});

test('cache separado por usuário', async () => {
  const api = fakeApi(history(100, 1000, 10));
  const client = createClient({ fetchImpl: api.fetchImpl, ...clock() });
  const store = memoryStore();
  await ensureHistory({ user: 'ana', fromTs: 0, nowTs: 5000, client, store });
  const before = api.calls.length;
  await ensureHistory({ user: 'bia', fromTs: 0, nowTs: 5000, client, store });
  assert.ok(api.calls.length > before, 'outro usuário lê do zero');
  assert.ok(await store.load('ana'));
  assert.ok(await store.load('bia'));
});

test('sem armazenamento no navegador: segue funcionando na memória', async () => {
  const broken = { kind: 'indexeddb', load: async () => { throw new Error('bloqueado'); }, save: async () => { throw new Error('bloqueado'); }, clear: async () => {}, clearAll: async () => {} };
  let warned = null;
  const store = resilientStore(broken, { onFallback: (e) => (warned = e.message) });
  const api = fakeApi(history(50, 1000, 10));
  const client = createClient({ fetchImpl: api.fetchImpl, ...clock() });
  const r = await ensureHistory({ user: 'u', fromTs: 0, nowTs: 5000, client, store });
  assert.strictEqual(r.listens.length, 50);
  assert.strictEqual(warned, 'bloqueado');
  assert.strictEqual(store.kind, 'memory');
});
