// Rodar com: TZ=America/Sao_Paulo node --test tests/period.test.cjs
const test = require('node:test');
const assert = require('node:assert');
const { createMonths } = require('../period.js');
const { selectForgotten } = require('../selection.js');

const local = (y, m, d, h = 0, mi = 0, s = 0) => Math.floor(new Date(y, m - 1, d, h, mi, s).getTime() / 1000);

test('meses do primeiro registro até o mês atual, no fuso local', () => {
  const oldest = local(2019, 3, 17, 15);          // 17/03/2019
  const now = local(2027, 1, 1, 11, 42);           // 01/01/2027 11:42
  const p = createMonths(oldest, now);
  assert.strictEqual(p.count, (2027 - 2019) * 12 - 2 + 1); // mar/2019 .. jan/2027 = 95
  assert.strictEqual(p.startTs(0), local(2019, 3, 1));   // começa no dia 1 do mês da primeira escuta
  assert.strictEqual(p.endTs(0), local(2019, 3, 31, 23, 59, 59));
  assert.strictEqual(p.startTs(11), local(2020, 2, 1));
  assert.strictEqual(p.endTs(11), local(2020, 2, 29, 23, 59, 59)); // bissexto
  assert.strictEqual(p.endTs(p.last), now);       // mês atual termina agora
  assert.match(p.label(0), /mar/);
  assert.match(p.label(0), /2019/);
});

test('virada de ano e dezembro', () => {
  const p = createMonths(local(2020, 11, 5), local(2021, 2, 10));
  assert.strictEqual(p.count, 4); // nov, dez, jan, fev
  assert.strictEqual(p.endTs(1), local(2020, 12, 31, 23, 59, 59));
  assert.strictEqual(p.startTs(2), local(2021, 1, 1));
});

test('escuta às 23:30 do último dia do mês final conta no período; 00:10 do mês seguinte tira a música', () => {
  const p = createMonths(local(2024, 1, 1), local(2025, 1, 1));
  const start = p.startTs(0), end = p.endTs(5); // jan..jun/2024
  const a = [{ ts: local(2024, 6, 30, 23, 30), artist: 'X', title: 'Fica' }];
  assert.strictEqual(selectForgotten(a, start, end).length, 1);
  const b = [{ ts: local(2024, 3, 1), artist: 'Y', title: 'Sai' }, { ts: local(2024, 7, 1, 0, 10), artist: 'Y', title: 'Sai' }];
  assert.strictEqual(selectForgotten(b, start, end).length, 0);
});

test('padrão: do começo até 12 meses atrás', () => {
  const p = createMonths(local(2019, 1, 1), local(2027, 1, 1));
  assert.deepStrictEqual(p.defaults(), { start: 0, end: p.last - 12 });
  const short = createMonths(local(2026, 9, 1), local(2027, 1, 1));
  assert.deepStrictEqual(short.defaults(), { start: 0, end: 2 });
});

test('mês e ano para índice, limitado ao histórico', () => {
  const p = createMonths(local(2019, 3, 17), local(2027, 1, 1, 11));
  assert.deepStrictEqual(p.ym(0), { year: 2019, month: 2 });
  assert.strictEqual(p.indexOf(2019, 2), 0);
  assert.strictEqual(p.indexOf(2019, 0), 0);          // jan/2019 antes da 1ª escuta -> mar/2019
  assert.strictEqual(p.indexOf(2020, 0), 10);
  assert.strictEqual(p.indexOf(2027, 5), p.last);     // jun/2027 ainda não chegou -> mês atual
  assert.strictEqual(p.firstYear, 2019);
  assert.strictEqual(p.lastYear, 2027);
});
