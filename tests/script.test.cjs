// Script local forgotten_tracks.py: leitura dos arquivos do Last.fm e comparação com o app.
// Rodar com: TZ=America/Sao_Paulo node --test tests/script.test.cjs  (precisa do python3)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { selectForgotten, normalizeTitle, normalizeArtist } = require('../selection.js');
const { createMonths } = require('../period.js');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'forgotten_tracks.py');
const PY = process.platform === 'win32' ? 'python' : 'python3';
const skip = spawnSync(PY, ['--version']).status === 0 ? false : 'python3 não encontrado';
const check = (name, fn) => test(name, { skip }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return fn(dir);
});

const local = (y, m, d, h = 12) => Math.floor(new Date(y, m - 1, d, h).getTime() / 1000);
// Uma escuta como a API do Last.fm devolve.
const scrobble = (ts, artist, name, mbid = '') => ({
  artist: { mbid: '', '#text': artist }, streamable: '0', image: [{ size: 'small', '#text': '' }], mbid,
  album: { mbid: '', '#text': 'Álbum' }, name, url: 'https://www.last.fm/music/x', date: { uts: String(ts), '#text': 'x' },
});
const playing = (artist, name) => { const s = scrobble(0, artist, name); delete s.date; return { '@attr': { nowplaying: 'true' }, ...s }; };
const asLists = (list, size = 50) => { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; };
const asObjects = (list, size = 50) => asLists(list, size).map((track, i, all) => ({ track, '@attr': { page: String(i + 1), totalPages: String(all.length) } }));
const write = (dir, name, data) => { const f = path.join(dir, name); fs.writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data)); return f; };
const run = (dir, ...args) => spawnSync(PY, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
function list(dir, ...args) {
  const out = path.join(dir, 'lista.json');
  const r = run(dir, ...args, '--saida', out);
  assert.strictEqual(r.status, 0, r.stderr);
  return { ...JSON.parse(fs.readFileSync(out, 'utf8')), stdout: r.stdout };
}
const PERIOD = ['--inicio', '2015-01', '--fim', '2016-12'];
const pick = (t) => ({ artist: t.artist, title: t.title, plays: t.plays, recentPlays: t.recentPlays, lastPlayed: t.lastPlayed, variants: t.variants });

const SAMPLE = [
  scrobble(local(2020, 1, 1), 'B', 'Ouvida depois'),
  scrobble(local(2015, 3, 3), 'A', 'Um'), scrobble(local(2015, 3, 2), 'A', 'Um'),
  scrobble(local(2015, 3, 1), 'B', 'Ouvida depois'), scrobble(local(2015, 2, 1), 'C', 'Dois'),
];

check('lê páginas como listas e como objetos, e ignora a faixa tocando agora', (dir) => {
  const a = write(dir, 'a.json', asLists([playing('Z', 'Agora'), ...SAMPLE], 2));
  const b = write(dir, 'b.json', asObjects([playing('Z', 'Agora'), ...SAMPLE], 2));
  for (const f of [a, b]) {
    const r = list(dir, f, ...PERIOD);
    assert.deepStrictEqual(r.tracks.map((t) => `${t.title}:${t.plays}`), ['Um:2', 'Dois:1']);
  }
});

check('junta o completo com o incremental sem contar a mesma escuta duas vezes', (dir) => {
  const full = write(dir, 'full.json', asObjects(SAMPLE));
  const inc = write(dir, 'inc.json', asLists([scrobble(local(2015, 3, 4), 'C', 'Dois'), scrobble(local(2015, 3, 4), 'D', 'Mesmo segundo'), ...SAMPLE.slice(0, 3)]));
  const r = list(dir, full, inc, ...PERIOD);
  assert.deepStrictEqual(r.tracks.map((t) => `${t.title}:${t.plays}`), ['Dois:2', 'Um:2', 'Mesmo segundo:1']);
  // a ordem dos arquivos não muda a lista
  assert.deepStrictEqual(list(dir, inc, full, ...PERIOD).tracks, r.tracks);
  assert.match(r.stdout, /3 repetidas/);
});

check('período, quantidade e escutas recentes', (dir) => {
  const f = write(dir, 'a.json', asLists(SAMPLE));
  const r = list(dir, f, ...PERIOD, '--recentes', '1', '--quantidade', '2');
  assert.deepStrictEqual(r.tracks.map((t) => `${t.title}:${t.recentPlays}`), ['Um:0', 'Ouvida depois:1']);
  assert.strictEqual(r.period.startTs, local(2015, 1, 1, 0));
  assert.strictEqual(r.period.endTs, local(2017, 1, 1, 0) - 1);
  assert.deepStrictEqual(r.options, { limit: 2, maxRecent: 1 });
});

check('sem período, usa o mesmo padrão do app', (dir) => {
  const r = list(dir, write(dir, 'a.json', asLists(SAMPLE)));
  const p = createMonths(local(2015, 2, 1), Math.floor(Date.now() / 1000));
  const d = p.defaults();
  assert.deepStrictEqual([r.period.startTs, r.period.endTs], [p.startTs(d.start), p.endTs(d.end)]);
});

check('erros explicados, sem rastro de erro do Python', (dir) => {
  const f = write(dir, 'a.json', asLists(SAMPLE));
  const bad = (re, ...args) => {
    const r = run(dir, ...args);
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, re);
    assert.doesNotMatch(r.stderr, /Traceback/);
  };
  bad(/não encontrei/i, 'nao-existe.json');
  bad(/incompleto|JSON/i, write(dir, 'cortado.json', JSON.stringify(asLists(SAMPLE)).slice(0, -40)));
  bad(/nenhuma escuta/i, write(dir, 'outro.json', { a: 1 }));
  bad(/AAAA-MM/, f, '--inicio', '2015-13');
  bad(/depois do fim/, f, '--inicio', '2016-02', '--fim', '2016-01');
  bad(/1 a 100/, f, '--quantidade', '101');
  bad(/0 a 9999/, f, '--recentes', '-1');
  const before = fs.readFileSync(f, 'utf8');
  bad(/não vou gravar por cima/i, f, ...PERIOD, '--saida', f);
  bad(/não vou gravar por cima/i, f, ...PERIOD, '--saida', write(dir, 'foto.json', '{"x":1}'));
  assert.strictEqual(fs.readFileSync(f, 'utf8'), before);
});

check('músicas em outros alfabetos ficam separadas', (dir) => {
  const extra = [scrobble(local(2015, 5, 1), 'Кино', 'Звезда'), scrobble(local(2015, 5, 2), 'Ария', 'Штиль')];
  const r = list(dir, write(dir, 'a.json', asLists([...extra, ...SAMPLE])), ...PERIOD);
  assert.deepStrictEqual(r.tracks.map((t) => `${t.title}:${t.plays}`), ['Um:2', 'Штиль:1', 'Звезда:1', 'Dois:1']);
});

// ---------- mesmas regras do app ----------
function rng(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }

const TRICKY = ['The ', 'the', ' - ', '-', '(', ')', '[', ']', 'Remastered', 'Remastered 2011', '2009 Remaster', 'feat.', 'Feat ', 'ft', 'featuring', '&', ' and ',
  'Mono', 'Stereo Mix', 'Deluxe Edition', 'Radio Edit', 'Live', 'bonus track', 'é', 'É', 'ção', 'ñ', 'ß', 'ø', 'İ', 'ı', 'Σ', 'ς', '’', '`', '´', "'", '…', 'ﬁ', 'Ⅳ', '²', '٣',
  'Кино', '久石譲', '방탄', 'Ω', '🎵', '\u00a0', '\u3000', '\ufeff', '\u0085', '\u001c', '\n', '\u2028', '\t', ' ', '  ', 'Song', 'Beatles', '1999', '12', 'a', 'B', '!', '/', '.', '\u0301', '_', 'K'];

check('normalização idêntica à do app em textos difíceis', (dir) => {
  const r = rng(7);
  // marcas de ao vivo, combinadas ao acaso
  const LIVE = ['Live', 'live', 'Ao Vivo', 'ao vivo', 'En Vivo', ' (', ')', ' [', ']', ' - ', ' – ', '-', ' ', ' ', ' at ', ' in ', ' on ', ' no ', ' more', 'Version', 'Acoustic', 'Acústico', 'Remix',
    '1985', "'85", 'Recorded ', 'Remastered', 'Song', 'Forever', ' & ', ' and ', ', ', '/', '東京', '\u00a0', '\n', 'Alive', '!'];
  const texts = ['', 'AC/DC', 'The The', '!!!', ...TRICKY];
  for (let i = 0; i < 30000; i++) texts.push('Song ' + Array.from({ length: 1 + Math.floor(r() * 8) }, () => LIVE[Math.floor(r() * LIVE.length)]).join(''));
  for (let i = 0; i < 20000; i++) texts.push(Array.from({ length: 1 + Math.floor(r() * 8) }, () => TRICKY[Math.floor(r() * TRICKY.length)]).join(''));
  // e caracteres sorteados de todo o Unicode, com mais peso para as faixas em que há letras
  const anyChar = () => { const c = Math.floor(r() * (r() < 0.8 ? 0x3400 : 0x32000)); return c >= 0xd800 && c < 0xe000 ? '-' : String.fromCodePoint(c); };
  for (let i = 0; i < 20000; i++) texts.push(Array.from({ length: 1 + Math.floor(r() * 5) }, () => (r() < 0.3 ? TRICKY[Math.floor(r() * TRICKY.length)] : anyChar())).join(''));
  const code = 'import sys,json;sys.path.insert(0,sys.argv[1]);import forgotten_tracks as f;print(json.dumps([None if any(f.unicodedata.category(c)=="Cn" for c in x) else [f.normalize_artist(x),f.normalize_title(x)] for x in json.load(sys.stdin)]))';
  const p = spawnSync(PY, ['-B', '-c', code, ROOT], { input: JSON.stringify(texts), encoding: 'utf8', maxBuffer: 1e9, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  assert.strictEqual(p.status, 0, p.stderr);
  // Caractere que só existe no Unicode mais novo de um dos dois lados não entra na comparação.
  let compared = 0;
  JSON.parse(p.stdout).forEach((got, i) => {
    if (!got || /\p{Cn}/u.test(texts[i])) return;
    assert.deepStrictEqual(got, [normalizeArtist(texts[i]), normalizeTitle(texts[i])], JSON.stringify(texts[i]));
    compared += 1;
  });
  assert.ok(compared > 60000, `só ${compared} textos comparados`);
});

check('mesma lista que o app, com históricos inventados', (dir) => {
  const songs = [
    ['The Beatles', 'Let It Be'], ['Beatles', 'Let It Be - Remastered 2009'], ['The Beatles', 'Let It Be (Live)'], ['Beyoncé', 'Halo'], ['BEYONCE', 'halo'],
    ['Simon & Garfunkel', 'The Boxer'], ['Simon and Garfunkel', 'The Boxer [Mono]'], ['Daft Punk', 'Get Lucky (feat. Pharrell Williams)'], ['Daft Punk', 'Get Lucky'],
    ['Os Mutantes', 'Panis et Circenses (Ao Vivo)'], ['Os Mutantes', 'Panis et Circenses', 'm1'], ['Mutantes', 'Panis Et Circensis', 'm1'], ['Os Mutantes ', 'Panis et  Circenses'], ['Кино', 'Звезда'], ['Ария', 'Штиль'],
    ['久石譲', 'Summer'], ['Björk', 'Jóga', 'm2'], ['Bjork', 'Joga (2015 Remaster)', 'm3'], ['Outra', 'Ponte', 'm3'], ['Ramones', 'Rock 🎵'], ['Ramones', 'Rock \u3000!'],
    ['!!!', 'Me and Giuliani'], ['Sigur Rós', 'Untitled'], ['A', 'Música 1'], ['A', 'Música 2'], ['A', 'Música 3'], ['A', 'Musica 3'],
  ];
  const now = Math.floor(Date.now() / 1000);
  const months = [['2012-01', '2012-12'], ['2013-03', '2015-06'], ['2016-10', '2018-02'], ['2012-01', null]];
  let compared = 0;
  for (let seed = 1; seed <= 36; seed++) {
    const r = rng(seed);
    const seen = new Set();
    const listens = [];
    for (let i = 0; i < 900; i++) {
      const n = Math.floor(r() * r() * songs.length);
      const [artist, title, mbid = ''] = songs[n];
      // datas em poucos dias e horas redondas, para haver muitos empates
      const ts = local(2012 + Math.floor(r() * (2 + n % 8)), 1 + Math.floor(r() * 12), 1 + Math.floor(r() * 3), Math.floor(r() * 24));
      const k = [ts, artist, title].map((x) => String(x).replace(/\s+/g, ' ').trim()).join('|');
      if (seen.has(k)) continue; // a mesma escuta duas vezes: o script conta uma só
      seen.add(k);
      listens.push({ ts, artist, title, recordingMbid: mbid });
    }
    listens.sort((a, b) => b.ts - a.ts); // a API entrega da mais nova para a mais antiga
    const f = write(dir, 'h.json', (seed % 2 ? asLists : asObjects)(listens.map((l) => scrobble(l.ts, l.artist, l.title, l.recordingMbid))));
    const [from, to] = months[seed % months.length];
    const limit = [5, 50, 100][seed % 3];
    const maxRecent = [0, 3, 40][Math.floor(seed / 3) % 3];
    // como no app: meses de period.js e só as escutas a partir do início do período
    const p = createMonths(listens.at(-1).ts, now);
    const idx = (s) => p.indexOf(Number(s.slice(0, 4)), Number(s.slice(5)) - 1);
    const startTs = p.startTs(idx(from));
    const endTs = p.endTs(idx(to || '2020-12'));
    const want = selectForgotten(listens.filter((l) => l.ts >= startTs), startTs, endTs, { limit, maxRecent });
    const args = [f, '--inicio', from, '--fim', to || '2020-12', '--quantidade', String(limit), '--recentes', String(maxRecent)];
    if (!want.length) { assert.match(run(dir, ...args).stderr, /Nenhuma música/); continue; }
    assert.deepStrictEqual(list(dir, ...args).tracks, want.map(pick), `semente ${seed}`);
    compared += want.length;
  }
  assert.ok(compared > 200, `só ${compared} músicas comparadas`);
});
