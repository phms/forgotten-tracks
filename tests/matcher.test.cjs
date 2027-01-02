// Rodar com: node --test tests/matcher.test.cjs
// Pares inventados ou genéricos: nenhuma lista real de ninguém.
const test = require('node:test');
const assert = require('node:assert');
require('../selection.js');
const { judge, choose } = require('../matcher.js');

const song = (artist, title, variants) => ({ artist, title, ...(variants ? { variants } : {}) });
const video = (title, channel, durationS) => ({ videoId: 'v', title, channel, ...(durationS ? { durationS } : {}) });
const verdict = (t, v) => judge(t, v).verdict;
const T = song('Banda Azul', 'Noite Clara');

test('entra sozinho: mesmo artista, mesmo título e mesma versão', () => {
  for (const v of [
    video('Noite Clara', 'Banda Azul - Topic', 240),
    video('Noite Clara', 'Banda Azul'),
    video('Banda Azul - Noite Clara', 'Banda Azul'),
    video('Banda Azul - Noite Clara (Official Video)', 'Gravadora Tal'),
    video('BANDA AZUL – NOITE CLARA [HD] lyrics', 'fulano123'),
    video('Noite Clara - Banda Azul', 'fulano123'),
    video('Banda Azul "Noite Clara"', 'fulano123'),
    video('Noite Clara by Banda Azul', 'fulano123'),
    video('Banda Azul Noite Clara', 'fulano123'),
    video('Noite Clara (2011 Remaster)', 'Banda Azul - Topic'),
    video('Noite Clara (feat. Maria Rosa)', 'Banda Azul - Topic'),
    video('Noite Clara', 'BandaAzulVEVO'),
    video('Noite Clara', 'Banda Azul (Band) - Topic'),
  ]) assert.strictEqual(verdict(T, v), 'sure', `${v.title} | ${v.channel}: ${judge(T, v).reasons}`);
});

test('é recusado: outro título, outro artista, cover, karaokê, álbum inteiro ou outra parte', () => {
  for (const v of [
    video('Noite Escura', 'Banda Azul - Topic'),
    video('Heading Somewhere', 'Banda Azul - Topic'),
    video('Noite Clara', 'Outra Banda - Topic'),
    video('Noite Clara by Outra Banda', 'fulano123'),
    video('Outra Banda - Noite Clara', 'Outra Banda'),
    video('Banda Azul - Noite Clara (cover by Fulano)', 'Fulano'),
    video('Noite Clara (Banda Azul cover)', 'Fulano'),
    video('Banda Azul - Noite Clara (Karaoke Version)', 'Canal de Karaokê'),
    video('Banda Azul - Noite Clara guitar lesson', 'Professor'),
    video('Banda Azul - Noite Clara (Full Album)', 'fulano123'),
    video('Noite Clara (Part II)', 'Banda Azul - Topic'),
    video('Um vídeo qualquer', 'fulano123'),
  ]) assert.strictEqual(verdict(T, v), 'no', `${v.title} | ${v.channel}`);
});

test('fica em dúvida: outra versão, subtítulo, erro de digitação, artista incerto, duração estranha', () => {
  const doubt = [
    [video('Noite Clara (Live in Lisbon)', 'Banda Azul - Topic'), /ao vivo/],
    [video('Noite Clara (Acoustic)', 'Banda Azul - Topic'), /acústica/],
    [video('Banda Azul - Noite Clara Live 2006', 'fulano123'), /ao vivo/],
    [video('Noite Clara (Remix)', 'Banda Azul - Topic'), /remix/],
    [video('Noite Clara (A Balada do Mar)', 'Banda Azul - Topic'), /subtítulo/],
    [video('Noitte Clara', 'Banda Azul - Topic'), /parecido/],
    [video('Banda Azul - Dia Longo / Noite Clara', 'fulano123'), /mais de uma música/],
    [video('Coletânea 6 - 07 - Banda Azul - Noite Clara', 'fulano123'), /algo a mais/],
    [video('Noite Clara', 'fulano123'), /não aparece/],
    [video('Noite Clara', 'Banda Azul - Topic', 3600), /longo/],
    [video('Noite Clara', 'Banda Azul - Topic', 20), /curto/],
  ];
  for (const [v, why] of doubt) {
    const r = judge(T, v);
    assert.strictEqual(r.verdict, 'doubt', `${v.title} | ${v.channel}: ${r.verdict} ${r.reasons}`);
    assert.match(r.reasons.join('; '), why);
  }
});

test('cover de outra banda que o próprio artista gravou: fica em dúvida, não é recusado', () => {
  const r = judge(T, video('Banda Azul - Noite Clara (Outra Banda cover)', 'fulano123'));
  assert.strictEqual(r.verdict, 'doubt');
  assert.match(r.reasons.join(), /cover/);
});

test('a versão certa é a que a pessoa ouviu', () => {
  const live = song('Banda Azul', 'Noite Clara (Ao Vivo)');
  assert.strictEqual(verdict(live, video('Noite Clara (Live in Lisbon)', 'Banda Azul - Topic')), 'sure');
  assert.strictEqual(verdict(live, video('Noite Clara', 'Banda Azul - Topic')), 'doubt');
  // ouviu as duas: qualquer uma serve
  const both = song('Banda Azul', 'Noite Clara', [{ artist: 'Banda Azul', title: 'Noite Clara', plays: 3 }, { artist: 'Banda Azul', title: 'Noite Clara (Live)', plays: 2 }]);
  assert.strictEqual(verdict(both, video('Noite Clara (Live)', 'Banda Azul - Topic')), 'sure');
  assert.strictEqual(verdict(both, video('Noite Clara', 'Banda Azul - Topic')), 'sure');
  assert.strictEqual(verdict(song('Banda Azul', 'Noite Clara (Acoustic)'), video('Noite Clara - Acoustic', 'Banda Azul - Topic')), 'sure');
});

test('palavras de versão que fazem parte do nome da música não atrapalham', () => {
  assert.strictEqual(verdict(song('Banda Azul', 'Live Until Dawn'), video('Banda Azul - Live Until Dawn (Official Video)', 'x')), 'sure');
  assert.strictEqual(verdict(song('Banda Azul', 'Cover My Eyes'), video('Cover My Eyes', 'Banda Azul - Topic')), 'sure');
  assert.strictEqual(verdict(song('Banda Azul', 'The Piano'), video('The Piano', 'Banda Azul - Topic')), 'sure');
});

test('partes numeradas não se confundem', () => {
  const t = song('Banda Azul', 'Jornada, Pt. 2');
  assert.strictEqual(verdict(t, video('Jornada, Pt. 2', 'Banda Azul - Topic')), 'sure');
  assert.notStrictEqual(verdict(t, video('Jornada, Pt. 1', 'Banda Azul - Topic')), 'sure');
  assert.notStrictEqual(verdict(t, video('Jornada', 'Banda Azul - Topic')), 'sure');
  assert.notStrictEqual(verdict(song('Banda Azul', 'Jornada'), video('Jornada 2', 'Banda Azul - Topic')), 'sure');
});

test('nome genérico não basta: fica em dúvida', () => {
  assert.strictEqual(verdict(song('Banda Azul', 'Intro'), video('Intro', 'Banda Azul - Topic')), 'doubt');
  assert.strictEqual(verdict(song('Compositor Antigo', 'Allegro'), video('Allegro', 'Compositor Antigo - Topic')), 'doubt');
  assert.strictEqual(verdict(song('Compositor Antigo', 'Sonata No. 2 in C Major'), video('Sonata No. 2 in C Major', 'Compositor Antigo - Topic')), 'doubt');
  assert.strictEqual(verdict(song('Banda Azul', 'Vengeance'), video('Vengeance', 'Banda Azul - Topic')), 'sure', 'palavra inteira, não letras soltas');
});

test('outros alfabetos', () => {
  const t = song('Кино', 'Группа крови');
  assert.strictEqual(verdict(t, video('Группа крови', 'Кино - Topic')), 'sure');
  assert.strictEqual(verdict(t, video('Звезда по имени Солнце', 'Кино - Topic')), 'no');
});

test('escolha: o certo ganha mesmo que não seja o primeiro resultado', () => {
  const r = choose(T, [
    { ...video('Noite Clara (Live)', 'Banda Azul - Topic'), videoId: 'live' },
    { ...video('Banda Azul - Noite Clara', 'fulano123'), videoId: 'fan' },
    { ...video('Noite Clara', 'Banda Azul - Topic'), videoId: 'official' },
  ]);
  assert.strictEqual(r.pick.videoId, 'official');
});

test('escolha: na dúvida não escolhe e devolve as opções com o motivo', () => {
  const r = choose(T, [
    { ...video('Noite Clara', 'Outra Banda - Topic'), videoId: 'other' },
    { ...video('Noite Clara (Live)', 'Banda Azul - Topic'), videoId: 'live' },
  ]);
  assert.strictEqual(r.pick, null);
  assert.deepStrictEqual(r.options.map((o) => o.videoId), ['live']);
  assert.match(r.options[0].reasons.join(), /ao vivo/);
});

test('escolha: só o subtítulo difere, no canal do artista e sem concorrente, entra sozinho', () => {
  const sub = { ...video('Noite Clara (A Balada do Mar)', 'Banda Azul - Topic'), videoId: 'sub' };
  assert.strictEqual(choose(T, [sub, { ...sub, videoId: 'sub2' }]).pick.videoId, 'sub');
  assert.strictEqual(choose(T, [sub, { ...video('Noite Clara (Outra História)', 'Banda Azul - Topic'), videoId: 'z' }]).pick, null);
});

test('escolha: sem nada parecido, mostra até 3 músicas do próprio artista; sem o artista, nada', () => {
  const r = choose(T, [1, 2, 3, 4].map((n) => ({ ...video(`Faixa ${n} Diferente`, 'Banda Azul - Topic'), videoId: `d${n}` })));
  assert.strictEqual(r.pick, null);
  assert.deepStrictEqual(r.options.map((o) => o.videoId), ['d1', 'd2', 'd3']);
  assert.match(r.options[0].reasons.join(), /título é outro/);
  assert.deepStrictEqual(choose(T, [video('Noite Clara', 'Outra Banda - Topic')]), { pick: null, options: [] });
  assert.deepStrictEqual(choose(T, []), { pick: null, options: [] });
});

test('textos estranhos não derrubam a conferência', () => {
  for (const t of ['', '()', '★', '- - -', '((((', 'a'.repeat(500), null]) {
    for (const c of ['', null, '★', ' - Topic']) assert.ok(['no', 'doubt', 'sure'].includes(judge(T, { title: t, channel: c }).verdict));
  }
  assert.strictEqual(verdict(song('★', '÷'), video('÷', '★ - Topic')), 'sure');
});

test('trecho que só diz onde foi gravada não vira parte do nome', () => {
  const r = judge(song('Banda Azul', 'Noite Clara (ao vivo)'), video('Banda Azul "Noite Clara" on The Big Show', 'Programa'));
  assert.strictEqual(r.verdict, 'sure', r.reasons.join());
  assert.match(judge(T, video('Banda Azul "Noite Clara" on The Big Show', 'Programa')).reasons.join(), /ao vivo/);
  assert.notStrictEqual(verdict(T, video('Banda Azul - Noite Clara / Dia Longo live', 'fulano123')), 'sure');
});
