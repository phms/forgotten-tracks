// Rodar com: node --test tests/selection.test.cjs
const test = require('node:test');
const assert = require('node:assert');
const { selectForgotten, textKey, fromListenBrainz, youtubeIdFromUrl } = require('../selection.js');

const day = 86400;
const START = 1000 * day;   // início do período
const END = 1100 * day;     // fim do período
const L = (d, artist, title, extra = {}) => ({ ts: d * day, artist, title, ...extra });

test('conta só dentro do período e tira o que foi ouvido depois do fim', () => {
  const listens = [
    // A: 3 vezes no período, nunca depois -> entra
    L(1010, 'Radiohead', 'Reckoner'), L(1020, 'Radiohead', 'Reckoner'), L(1030, 'Radiohead', 'Reckoner'),
    // B: 5 vezes no período, mas de novo depois do fim -> fica fora
    ...[1011, 1012, 1013, 1014, 1015].map((d) => L(d, 'Björk', 'Jóga')), L(1200, 'Björk', 'Jóga'),
    // C: 1 vez no período -> entra atrás de A
    L(1050, 'Nina Simone', 'Sinnerman'),
    // D: só antes do período -> fica fora
    L(900, 'Portishead', 'Roads'), L(901, 'Portishead', 'Roads'),
    // E: tocada exatamente no último segundo do período -> conta; uma escuta 1s depois do fim tiraria
    { ts: END, artist: 'Air', title: 'La Femme d\'Argent' },
  ];
  const out = selectForgotten(listens, START, END);
  // Reckoner (3), depois as de 1 escuta pela mais recente: La Femme (fim do período), Sinnerman
  assert.deepStrictEqual(out.map((t) => t.title), ['Reckoner', "La Femme d'Argent", 'Sinnerman']);
  assert.strictEqual(out[0].plays, 3);
  assert.ok(!out.some((t) => t.title === 'Jóga'));
  assert.ok(!out.some((t) => t.title === 'Roads'));
});

test('escuta um segundo depois do fim tira a música', () => {
  const listens = [{ ts: END - day, artist: 'Air', title: 'Playground Love' }, { ts: END + 1, artist: 'Air', title: 'Playground Love' }];
  assert.strictEqual(selectForgotten(listens, START, END).length, 0);
});

test('grafias diferentes da mesma música viram uma só', () => {
  assert.strictEqual(textKey('The Beatles', 'Let It Be - Remastered 2009'), textKey('Beatles', 'Let It Be'));
  assert.strictEqual(textKey('Beyoncé', 'Halo'), textKey('BEYONCE', 'halo'));
  assert.strictEqual(textKey('Daft Punk', 'Get Lucky (feat. Pharrell Williams)'), textKey('Daft Punk', 'Get Lucky'));
  assert.strictEqual(textKey('Simon & Garfunkel', 'The Boxer [Mono]'), textKey('Simon and Garfunkel', 'The Boxer'));
  // versão ao vivo é outra música
  assert.notStrictEqual(textKey('Nirvana', 'Lithium (Live)'), textKey('Nirvana', 'Lithium'));

  const listens = [
    L(1010, 'The Beatles', 'Let It Be - Remastered 2009'),
    L(1011, 'Beatles', 'Let It Be'),
    L(1012, 'The Beatles', 'Let It Be'),
    L(1013, 'Queen', 'Bohemian Rhapsody'),
    L(1014, 'Queen', 'Bohemian Rhapsody'),
  ];
  const out = selectForgotten(listens, START, END);
  assert.strictEqual(out[0].plays, 3);
  assert.strictEqual(out[0].title, 'Let It Be');
  assert.strictEqual(out[0].spellings, 3);
});

test('grafia diferente ouvida depois do fim também tira a música', () => {
  const listens = [
    L(1010, 'The Beatles', 'Let It Be'), L(1011, 'The Beatles', 'Let It Be'),
    L(1150, 'Beatles', 'Let It Be (Remastered)'),
  ];
  assert.strictEqual(selectForgotten(listens, START, END).length, 0);
});

test('mesmo recording_mbid com textos bem diferentes vira uma só', () => {
  const listens = [
    L(1010, 'Os Mutantes', 'Panis et Circenses', { recordingMbid: 'm1' }),
    L(1011, 'Mutantes', 'Panis Et Circensis', { recordingMbid: 'm1' }),
    L(1012, 'Os Mutantes', 'Panis et Circenses'), // sem mbid, junta pelo texto
  ];
  const out = selectForgotten(listens, START, END);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].plays, 3);
});

test('limita a 10 e desempata pela escuta mais recente no período', () => {
  const listens = [];
  for (let i = 0; i < 15; i++) listens.push(L(1001 + i, 'Artista', `Música ${i}`));
  const out = selectForgotten(listens, START, END);
  assert.strictEqual(out.length, 10);
  assert.strictEqual(out[0].title, 'Música 14');
});

test('converte o formato da API do ListenBrainz', () => {
  const t = fromListenBrainz({
    listened_at: 123,
    track_metadata: {
      artist_name: 'A', track_name: 'T', release_name: 'R',
      mbid_mapping: { recording_mbid: 'rec', caa_release_mbid: 'rel' },
    },
  });
  assert.deepStrictEqual(t, { ts: 123, artist: 'A', title: 'T', album: 'R', recordingMbid: 'rec', releaseMbid: 'rel', youtubeId: '' });
});

test('grafias: só artista e título contam; álbum, mbid e espaços não', () => {
  const listens = [
    L(1010, 'Iron Maiden', 'Run to the Hills', { album: 'The Number of the Beast', recordingMbid: 'x' }),
    L(1011, 'Iron Maiden', 'Run to the Hills', { album: 'Best of the Beast', recordingMbid: 'y' }),
    L(1012, 'Iron Maiden ', ' Run to the  Hills', { recordingMbid: 'x' }),
  ];
  const out = selectForgotten(listens, START, END);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].spellings, 1);
  assert.deepStrictEqual(out[0].variants, [{ artist: 'Iron Maiden', title: 'Run to the Hills', plays: 3 }]);
});

test('grafias: lista cada forma com a contagem, a mais usada primeiro', () => {
  const listens = [
    L(1010, 'Iron Maiden', 'Run to the Hills'),
    L(1011, 'Iron Maiden', 'Run to the Hills'),
    L(1012, 'Iron Maiden', 'Run To The Hills (2015 Remaster)'),
  ];
  const [t] = selectForgotten(listens, START, END);
  assert.strictEqual(t.spellings, 2);
  assert.deepStrictEqual(t.variants, [
    { artist: 'Iron Maiden', title: 'Run to the Hills', plays: 2 },
    { artist: 'Iron Maiden', title: 'Run To The Hills (2015 Remaster)', plays: 1 },
  ]);
});

test('escutas recentes permitidas: até N depois do fim ainda entra', () => {
  const listens = [
    L(1010, 'A', 'Zero'), L(1011, 'A', 'Zero'),
    L(1010, 'B', 'Uma'), L(1011, 'B', 'Uma'), L(1012, 'B', 'Uma'), L(1200, 'B', 'Uma'),
    L(1010, 'C', 'Duas'), L(1201, 'C', 'Duas'), L(1202, 'C', 'Duas'),
  ];
  const titles = (o) => selectForgotten(listens, START, END, o).map((t) => `${t.title}:${t.recentPlays}`);
  assert.deepStrictEqual(titles({ maxRecent: 0 }), ['Zero:0']);
  assert.deepStrictEqual(titles({ maxRecent: 1 }), ['Uma:1', 'Zero:0']);
  assert.deepStrictEqual(titles({ maxRecent: 2 }), ['Uma:1', 'Zero:0', 'Duas:2']);
});

test('quantidade: devolve até limit, ou menos se não houver', () => {
  const listens = [];
  for (let i = 0; i < 70; i++) listens.push(L(1001 + (i % 90), 'A', `M${i}`));
  assert.strictEqual(selectForgotten(listens, START, END, { limit: 50 }).length, 50);
  assert.strictEqual(selectForgotten(listens, START, END, { limit: 100 }).length, 70);
  assert.strictEqual(selectForgotten(listens, START, END, 10).length, 10); // forma antiga
});

test('vídeo do YouTube vindo do origin_url', () => {
  assert.strictEqual(youtubeIdFromUrl('https://www.youtube.com/watch?v=JKFBiaoFHoY'), 'JKFBiaoFHoY');
  assert.strictEqual(youtubeIdFromUrl('https://music.youtube.com/watch?v=JKFBiaoFHoY&list=RD'), 'JKFBiaoFHoY');
  assert.strictEqual(youtubeIdFromUrl('https://youtu.be/JKFBiaoFHoY?t=3'), 'JKFBiaoFHoY');
  assert.strictEqual(youtubeIdFromUrl('https://open.spotify.com/track/abc'), '');
  assert.strictEqual(youtubeIdFromUrl('https://evil.example/watch?v=JKFBiaoFHoY'), '');
  assert.strictEqual(youtubeIdFromUrl('javascript:alert(1)'), '');
  const l = fromListenBrainz({ listened_at: 1, track_metadata: { artist_name: 'A', track_name: 'T', additional_info: { origin_url: 'https://www.youtube.com/watch?v=JKFBiaoFHoY' } } });
  assert.strictEqual(l.youtubeId, 'JKFBiaoFHoY');
  const [t] = selectForgotten([{ ...l, ts: START + 10 }, { ts: START + 20, artist: 'A', title: 'T' }], START, END);
  assert.strictEqual(t.youtubeId, 'JKFBiaoFHoY');
});

test('outros alfabetos: músicas diferentes não se misturam', () => {
  const different = [
    ['Кино', 'Звезда'], ['Ария', 'Штиль'], ['Кино', 'Группа крови'], ['久石譲', '夜'], ['久石譲', '朝'], ['久石譲', 'Summer'], ['坂本龍一', 'Summer'],
    ['B', '夜 (TV size)'], ['B', '朝 (TV size)'], ['B', 'か'], ['B', 'が'], ['방탄소년단', '봄날'], ['방탄소년단', '불타오르네'],
    ['أم كلثوم', 'إنت عمري'], ['أم كلثوم', 'الأطلال'], ['Χατζιδάκις', 'Μητέρα'], ['ลำไย', 'ผู้สาว'], ['𠮷野', '雨'],
  ];
  const keys = different.map((x) => textKey(...x));
  assert.strictEqual(new Set(keys).size, different.length, keys.join('\n'));
  const out = selectForgotten(different.map((x, i) => L(1001 + i, ...x)), START, END, { limit: 100 });
  assert.strictEqual(out.length, different.length);
});

test('nomes só com símbolos ou letras latinas especiais também se separam', () => {
  const different = [['Ed', '÷'], ['Ed', '×'], ['Ed', '+'], ['Ed', '÷ ×'], ['!!!', 'Hello'], ['???', 'Hello'], ['Ed', '★'], ['Ed', '🎵'], ['Ed', '🎶'], ['Ed', 'Ø'], ['Ed', 'Æ'], ['Ed', '...']];
  assert.strictEqual(new Set(different.map((x) => textKey(...x))).size, different.length);
  assert.ok(different.every((x) => !/^\||\|$/.test(textKey(...x))));
});

test('outros alfabetos: a mesma música com grafias diferentes continua junta', () => {
  assert.strictEqual(textKey('КИНО', 'ЗВЕЗДА ПО ИМЕНИ СОЛНЦЕ'), textKey('Кино', 'Звезда по имени Солнце (Remastered 2019)'));
  assert.strictEqual(textKey('Кино', 'Ёлка!'), textKey('Кино', 'елка'));
  assert.strictEqual(textKey('ΜΆΝΟΣ', 'ΔΡΌΜΟΣ'), textKey('Μανος', 'Δρομος'));
  assert.strictEqual(textKey('久石譲', '「夜」 feat. 麻衣'), textKey('久石譲', '夜'));
  assert.strictEqual(textKey('Ed', '÷ (Deluxe)'), textKey('Ed', ' ÷ '));
  assert.strictEqual(textKey('B', 'が'.normalize('NFC')), textKey('B', 'が'.normalize('NFD')));
});

// A chave também é a do cache de vídeos: nome em alfabeto latino tem que continuar com a chave de sempre.
test('chaves de nomes em alfabeto latino não mudam', () => {
  const same = {
    'beatles|let it be': ['The Beatles', 'Let It Be - Remastered 2009'],
    'r yksopp|eple': ['Røyksopp', 'Eple'],
    'simon and garfunkel|boxer': ['Simon & Garfunkel', 'The Boxer [Mono]'],
    'ac dc|t n t': ['AC/DC', 'T.N.T.'],
    'bjork|joga': ['Björk', 'Jóga'],
    'sigur ros|hopp polla': ['Sigur Rós', 'Hopp–Pólla ★'],
    'ke ha|tik tok': ['Ke$ha', 'TiK ToK™'],
    'mot rhead|stra e 1 2': ['Motørhead', 'Straße ½ 1/2'],
    'a|x': ['A', 'X ² Ⅳ 🎵'],
  };
  for (const [key, x] of Object.entries(same)) assert.strictEqual(textKey(...x), key);
});
