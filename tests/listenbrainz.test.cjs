// Rodar com: node --test tests/listenbrainz.test.cjs
const test = require('node:test');
const assert = require('node:assert');
const { createClient, PAGE } = require('../listenbrainz.js');

// Servidor falso: responde como a API (ordem decrescente, max_ts exclusivo, no máximo `count`).
function fakeApi(listens, { rateLimitOnce = false } = {}) {
  const sorted = [...listens].sort((a, b) => b.listened_at - a.listened_at);
  const calls = [];
  let limited = false;
  const fetchImpl = async (url) => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    const headers = new Map([['X-RateLimit-Remaining', '50'], ['X-RateLimit-Reset-In', '3']]);
    const mk = (status, body) => ({ status, ok: status < 400, statusText: '', headers: { get: (k) => headers.get(k) ?? null }, json: async () => body });
    if (rateLimitOnce && !limited) { limited = true; return mk(429, {}); }
    const count = Number(u.searchParams.get('count') || 25);
    const max = u.searchParams.get('max_ts');
    const min = u.searchParams.get('min_ts');
    let items = sorted;
    if (max !== null) items = items.filter((l) => l.listened_at < Number(max)).slice(0, count);
    else if (min !== null) items = items.filter((l) => l.listened_at > Number(min)).slice(-count);
    else items = items.slice(0, count);
    return mk(200, { payload: { count: items.length, listens: items } });
  };
  return { fetchImpl, calls };
}

function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; }, elapsed: () => t };
}

const mk = (ts, i = 0) => ({ listened_at: ts, track_metadata: { artist_name: 'A', track_name: `T${i}` } });

test('pagina por todo o período sem perder nem repetir escutas', async () => {
  // 2500 escutas, com várias no mesmo segundo perto das bordas das páginas
  const listens = [];
  for (let i = 0; i < 2500; i++) listens.push(mk(100000 + Math.floor(i / 3), i));
  const { fetchImpl, calls } = fakeApi(listens);
  const clock = fakeClock();
  const lb = createClient({ fetchImpl, ...clock });
  const got = await lb.listensBetween('u', 0, 10 ** 9);
  assert.strictEqual(got.length, 2500);
  assert.strictEqual(new Set(got.map((l) => l.track_metadata.track_name)).size, 2500);
  assert.ok(calls.length >= 3);
  assert.ok(clock.elapsed() >= (calls.length - 1) * 1000, 'espera 1 s entre chamadas');
});

test('para no início do período', async () => {
  const listens = [];
  for (let i = 0; i < 3000; i++) listens.push(mk(i + 1, i));
  const { fetchImpl, calls } = fakeApi(listens);
  const lb = createClient({ fetchImpl, ...fakeClock() });
  const got = await lb.listensBetween('u', 2500, 10 ** 9);
  assert.strictEqual(got.length, 501); // 2500..3000
  assert.ok(got.every((l) => l.listened_at >= 2500));
  assert.strictEqual(calls.length, 1);
});

test('espera e tenta de novo quando recebe 429', async () => {
  const { fetchImpl, calls } = fakeApi([mk(10), mk(20)], { rateLimitOnce: true });
  const clock = fakeClock();
  const lb = createClient({ fetchImpl, ...clock });
  const got = await lb.listensBetween('u', 0, 100);
  assert.strictEqual(got.length, 2);
  assert.strictEqual(calls.length, 2);
  assert.ok(clock.elapsed() >= 3000);
});

test('acha a escuta mais antiga', async () => {
  const listens = [mk(500), mk(42), mk(900)];
  const { fetchImpl } = fakeApi(listens);
  const lb = createClient({ fetchImpl, ...fakeClock() });
  assert.strictEqual(await lb.oldestListenTs('u'), 42);
});

test('erro de rede e 5xx: tenta de novo com espera crescente', async () => {
  const { fetchImpl } = fakeApi([mk(10), mk(20)]);
  let n = 0;
  const flaky = async (url, o) => {
    n++;
    if (n === 1) throw new TypeError('NetworkError when attempting to fetch resource.');
    if (n === 2) return { status: 503, ok: false, statusText: '', headers: { get: () => null }, json: async () => ({}) };
    return fetchImpl(url, o);
  };
  const clock = fakeClock();
  const retries = [];
  const lb = createClient({ fetchImpl: flaky, ...clock, onRetry: (r) => retries.push(r) });
  const got = await lb.listensBetween('u', 0, 100);
  assert.strictEqual(got.length, 2);
  assert.deepStrictEqual(retries.map((r) => [r.problem, r.waitS]), [['erro de rede', 2], ['servidor respondeu 503', 5]]);
});

test('falha que persiste com página grande: tenta páginas menores', async () => {
  const listens = [];
  for (let i = 0; i < 300; i++) listens.push(mk(i + 1, i));
  const { fetchImpl } = fakeApi(listens);
  const sizes = [];
  const bigFails = async (url, o) => {
    const c = Number(new URL(url).searchParams.get('count'));
    sizes.push(c);
    if (c > 250) throw new TypeError('NetworkError');
    return fetchImpl(url, o);
  };
  const lb = createClient({ fetchImpl: bigFails, ...fakeClock() });
  const got = await lb.listensBetween('u', 0, 10 ** 9);
  assert.strictEqual(got.length, 300);
  assert.strictEqual(new Set(got.map((l) => l.listened_at)).size, 300);
  assert.ok(sizes.includes(250));
});

test('desiste com mensagem em português depois das tentativas', async () => {
  const lb = createClient({ fetchImpl: async () => { throw new TypeError('NetworkError'); }, ...fakeClock() });
  await assert.rejects(lb.listensBetween('u', 0, 100), (e) => e.name === 'ListenBrainzUnavailable' && /Não consegui falar com o ListenBrainz/.test(e.message));
});
