// Forgotten Tracks: músicas mais ouvidas num período e não ouvidas desde então -> playlist no YouTube Music.
// Roda 100% no navegador. A configuração pública vem de config.js e o Client ID do Google,
// de cada pessoa, fica no localStorage; nada vai para servidor próprio.
// A lógica de seleção está em selection.js e a leitura do histórico em listenbrainz.js (com testes em tests/).

const MB_AUTHORIZE = 'https://musicbrainz.org/oauth2/authorize';
const MB_TOKEN = 'https://musicbrainz.org/oauth2/token';
const MB_USERINFO = 'https://musicbrainz.org/oauth2/userinfo';
const YT_API = 'https://www.googleapis.com/youtube/v3';
const YT_SCOPE = 'https://www.googleapis.com/auth/youtube';
const YT_TIMEOUT_MS = 30000;
const CONFIG_KEY = 'lb-ytmusic-config';
const USER_KEY = 'lb-ytmusic-user';
const PKCE_KEY = 'lb-ytmusic-pkce';
const VIDEOS_KEY = 'lb-ytmusic-videos';     // vídeos guardados até a v20, sem conferência: só leitura (videos.js confere antes de usar)
const CHECKED_KEY = 'lb-ytmusic-checked';   // vídeos conferidos ou escolhidos pela pessoa, e opções em dúvida, por música
const PENDING_KEY = 'lb-ytmusic-pending';   // playlist em andamento ou que parou no meio: { playlistId, title, list, tracks que faltam }
const PROGRESS_KEY = 'lb-ytmusic-progress'; // situação de cada música, por lista e playlist (playlist.js, startRecord)

const BUILT_IN = window.APP_CONFIG || {};
const $ = (id) => document.getElementById(id);
const state = {
  accessToken: null, tokenClient: null,
  oldestTs: null,           // primeira escuta do usuário (segundos)
  tracks: [],               // resultado da análise
  listens: null,            // escutas desde o início do período (para refazer a seleção sem ler de novo)
  range: null,              // { startTs, endTs } da análise mostrada
  list: null,               // lista do forgotten_tracks.py aberta no lugar da análise (tracklist.js)
  abort: null,
  building: false,          // criando ou continuando uma playlist agora
};
// ?demo na URL: histórico inventado, sem chamar o ListenBrainz (para testar a página).
const DEMO_PARAMS = new URLSearchParams(location.search);
const DEMO = DEMO_PARAMS.has('demo');
// No ListenBrainz: quando uma chamada falha, o cliente espera e tenta de novo; a espera aparece na tela.
const onRetry = ({ attempt, waitS, problem }) => {
  $('progress').textContent = `O ListenBrainz não respondeu (${problem}). Tentando de novo em ${waitS} s (tentativa ${attempt})...`;
};
const lbClient = DEMO ? demoClient() : ListenBrainz.createClient({ onRetry });
// Histórico guardado no navegador (IndexedDB); se não der para guardar, fica só na memória da aba.
const historyStore = DEMO ? ForgottenHistory.memoryStore() : ForgottenHistory.resilientStore(ForgottenHistory.indexedDbStore(), {
  onFallback: (e) => log(`Não consegui guardar o histórico neste navegador (${e.message}). Ele fica só enquanto a aba estiver aberta.`),
});

function demoClient() {
  const now = Math.floor(Date.now() / 1000);
  const songs = [['Radiohead', 'Reckoner'], ['Björk', 'Jóga'], ['Nina Simone', 'Sinnerman'], ['Air', 'La Femme d\'Argent'], ['Portishead', 'Roads'],
    ['Os Mutantes', 'Panis et Circenses'], ['Caetano Veloso', 'Alegria, Alegria'], ['Daft Punk', 'Digital Love'], ['Massive Attack', 'Teardrop'], ['Gal Costa', 'Vapor Barato'],
    ['Beach House', 'Myth'], ['The Beatles', 'Let It Be'], ['Tim Maia', 'Azul da Cor do Mar'], ['Bon Iver', 'Holocene']];
  const listens = [];
  let t = now - 6 * 365 * 86400;
  for (let i = 0; t < now; i++) {
    t += 3600 * (3 + (i % 7));
    let [artist, title] = songs[(i * 7 + Math.floor(i / 50)) % songs.length];
    // algumas grafias diferentes da mesma música, como vêm de players diferentes
    if (title === 'Let It Be' && i % 3 === 1) title = 'Let It Be - Remastered 2009';
    if (title === 'Let It Be' && i % 3 === 2) artist = 'Beatles';
    if (title === 'Teardrop' && i % 4 === 0) title = 'Teardrop (feat. Elizabeth Fraser)';
    const stopAt = now - ((songs.findIndex((x) => title.startsWith(x[1])) % 6) * 300 * 86400);
    if (t > stopAt) continue; // cada música para de tocar numa época
    // algumas escutas vieram do YouTube e trazem o vídeo (origin_url), como no ListenBrainz
    const extra = i % 2 === 0 && artist === 'Air' ? { additional_info: { origin_url: 'https://www.youtube.com/watch?v=demoVideo01' } } : undefined;
    listens.push({ listened_at: t, track_metadata: { artist_name: artist, track_name: title, ...(extra || {}) } });
  }
  listens.sort((a, b) => b.listened_at - a.listened_at);
  // ?demo&falha: a primeira leitura longa cai no meio (como uma queda de rede), para testar o "Continuar".
  // ?demo&importa: a partir da segunda análise o total da conta tem escutas antigas a mais (como durante uma importação).
  let failOnce = DEMO_PARAMS.has('falha');
  let countCalls = 0;
  return {
    async get(path) {
      const extra = DEMO_PARAMS.has('importa') && countCalls++ > 0 ? 1234 : 0;
      return { payload: { count: listens.length + extra } };
    },
    async oldestListenTs() { return listens[listens.length - 1].listened_at; },
    async listensBetween(user, fromTs, toTs, { onPage, onProgress } = {}) {
      const out = listens.filter((l) => l.listened_at >= fromTs && l.listened_at < toTs);
      if (failOnce && out.length > 200) {
        failOnce = false;
        const half = out.slice(0, Math.floor(out.length / 2));
        const covered = half[half.length - 1].listened_at;
        onPage?.(half.filter((l) => l.listened_at > covered), covered + 1);
        onRetry({ attempt: 1, waitS: 2, problem: 'erro de rede' });
        await new Promise((r) => setTimeout(r, 1500));
        throw new ListenBrainz.ListenBrainzUnavailable('erro de rede');
      }
      onPage?.(out, fromTs);
      onProgress?.({ count: out.length, oldestTs: fromTs });
      return out;
    },
  };
}

function log(msg) {
  const time = new Date().toLocaleTimeString();
  $('log').textContent = `[${time}] ${msg}\n` + $('log').textContent;
}

// ---------- Configuração ----------
function loadLocalConfig() {
  try { return JSON.parse(localStorage.getItem(CONFIG_KEY)) || {}; } catch { return {}; }
}
function googleClientId() {
  return loadLocalConfig().googleClientId || '';
}
function hasMusicBrainzLogin() {
  return !!BUILT_IN.musicbrainzClientId;
}
function loadUser() {
  try { return JSON.parse(localStorage.getItem(USER_KEY)); } catch { return null; }
}
function saveUser(user) {
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

// ---------- Login pelo MusicBrainz (OAuth2 com PKCE) ----------
// Contas do ListenBrainz são contas do MusicBrainz. O login só serve para saber o nome da conta
// sem a pessoa digitar; as escutas do ListenBrainz são públicas e não precisam de token.
function callbackUrl() {
  return location.origin + location.pathname;
}
function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function randomString() {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}
async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

async function startMusicBrainzLogin() {
  const verifier = randomString();
  const stateParam = randomString();
  sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state: stateParam }));
  const url = new URL(MB_AUTHORIZE);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: BUILT_IN.musicbrainzClientId,
    redirect_uri: callbackUrl(),
    scope: 'profile',
    state: stateParam,
    code_challenge: base64url(await sha256(verifier)),
    code_challenge_method: 'S256',
  });
  location.assign(url);
}

async function finishMusicBrainzLogin(params) {
  history.replaceState(null, '', callbackUrl()); // tira o código da barra de endereço
  const saved = JSON.parse(sessionStorage.getItem(PKCE_KEY) || 'null');
  sessionStorage.removeItem(PKCE_KEY);
  if (params.get('error')) throw new Error(`MusicBrainz: ${params.get('error_description') || params.get('error')}`);
  if (!saved || saved.state !== params.get('state')) throw new Error('Login do MusicBrainz não confere. Tente de novo.');

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.get('code'),
    client_id: BUILT_IN.musicbrainzClientId,
    redirect_uri: callbackUrl(),
    code_verifier: saved.verifier,
  });
  if (BUILT_IN.musicbrainzClientSecret) body.set('client_secret', BUILT_IN.musicbrainzClientSecret);

  let token;
  try {
    const res = await fetch(MB_TOKEN, { method: 'POST', body });
    token = await res.json();
    if (!res.ok || token.error) throw new Error(token.error_description || token.error || res.statusText);
  } catch (e) {
    throw new Error(`Não consegui concluir o login do MusicBrainz (${e.message}). Digite o usuário do ListenBrainz abaixo.`);
  }
  const res = await fetch(MB_USERINFO, { headers: { Authorization: `Bearer ${token.access_token}` } });
  const info = await res.json();
  if (!res.ok || !info.sub) throw new Error('MusicBrainz não devolveu o nome da conta.');
  saveUser({ name: info.sub, via: 'musicbrainz' });
  log(`Entrou como ${info.sub}.`);
}

function useUsername() {
  const name = $('lbUser').value.trim();
  if (!name) throw new Error('Digite o usuário do ListenBrainz.');
  resetAnalysis(); // fecha a lista aberta, se houver: agora vale o ListenBrainz
  saveUser({ name, via: 'username' });
  log(`Usando o usuário ${name}.`);
}

function resetAnalysis() {
  hideFound();
  hideCheck();
  state.oldestTs = null;
  state.listens = null;
  state.tracks = [];
  state.range = null;
  state.list = null;
  $('listMsg').textContent = '';
  $('tracks').hidden = true;
  for (const id of ['tracksStatus', 'listStatus']) $(id).hidden = true;
  $('result').hidden = true;
  $('progress').textContent = '';
  $('ytProgress').textContent = '';
  $('readError').hidden = true;
  $('countNotice').hidden = true;
}

function logout() {
  localStorage.removeItem(USER_KEY);
  resetAnalysis();
  updateUi();
  log('Saiu neste navegador.');
}

// ---------- Período ----------
const fmtDate = (ts) => new Date(ts * 1000).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });

// Os controles andam em meses, do mês da primeira escuta até o mês atual (period.js).
function months() {
  return ForgottenPeriod.createMonths(state.oldestTs, Math.floor(Date.now() / 1000));
}

let slider = null;

function setupSliders() {
  const p = months();
  const d = p.defaults();
  if (!slider) {
    slider = createRangeSlider($('periodSlider'), {
      max: p.last, start: d.start, end: d.end,
      labels: ['Mês de início', 'Mês de fim'],
      onInput: updateSliderLabels,
    });
  } else {
    slider.setMax(p.last);
    slider.setValues(d.start, d.end);
  }
  fillDateFields(p);
  updateSliderLabels();
}

// Campos de mês e ano (listas, porque o campo nativo de mês não tem seletor em todo navegador).
const MONTHS = Array.from({ length: 12 }, (_, m) => new Date(2000, m, 1).toLocaleDateString('pt-BR', { month: 'long' }));

function fillDateFields(p) {
  for (const side of ['start', 'end']) {
    const month = $(side + 'Month');
    const year = $(side + 'Year');
    month.replaceChildren(...MONTHS.map((name, m) => new Option(name, String(m))));
    const years = [];
    for (let y = p.firstYear; y <= p.lastYear; y++) years.push(new Option(String(y), String(y)));
    year.replaceChildren(...years);
  }
}

// Barra -> campos
function syncDateFields() {
  const p = months();
  const [a, b] = slider.values;
  for (const [side, i] of [['start', a], ['end', b]]) {
    const { year, month } = p.ym(i);
    $(side + 'Month').value = String(month);
    $(side + 'Year').value = String(year);
  }
}

// Campos -> barra. Mês fora do histórico vai para o válido mais próximo; se o início passar do fim,
// o outro lado acompanha.
function onDateField(side) {
  const p = months();
  const i = p.indexOf(Number($(side + 'Year').value), Number($(side + 'Month').value));
  let [a, b] = slider.values;
  if (side === 'start') { a = i; if (a > b) b = a; } else { b = i; if (b < a) a = b; }
  slider.setValues(a, b);
  updateSliderLabels();
}

function updateSliderLabels() {
  if (!slider) return;
  const p = months();
  const [a, b] = slider.values;
  $('startLabel').textContent = p.label(a);
  $('endLabel').textContent = b === p.last ? `${p.label(b)} (hoje)` : p.label(b);
  syncDateFields();
}

function periodTs() {
  const p = months();
  const [a, b] = slider.values;
  return { startTs: p.startTs(a), endTs: p.endTs(b) };
}

async function loadOldest() {
  const user = loadUser();
  $('progress').textContent = 'Procurando sua primeira escuta no ListenBrainz...';
  state.oldestTs = await lbClient.oldestListenTs(user.name);
  if (!state.oldestTs) {
    $('progress').textContent = 'Ainda não há escutas nessa conta do ListenBrainz (a importação pode estar rodando).';
    return;
  }
  setupSliders();
  $('progress').textContent = `Sua primeira escuta é de ${fmtDate(state.oldestTs)}.`;
  updateUi(); // libera os controles já, sem esperar o histórico guardado
  historyStore.load(user.name).then(showCacheInfo, () => {});
}

// ---------- Análise ----------
// Lê as escutas do início do período até agora (o que vem depois do fim também importa: tira músicas).
// O histórico fica guardado no navegador; a API só é chamada para os trechos que ainda não foram lidos.
async function listensFrom(fromTs, signal) {
  const user = loadUser().name;
  const nowTs = Math.floor(Date.now() / 1000);
  let totalCount;
  try {
    const c = await lbClient.get(`/user/${encodeURIComponent(user)}/listen-count`, signal);
    if (typeof c.payload?.count === 'number') totalCount = c.payload.count;
  } catch (e) {
    if (signal?.aborted || e.name === 'ListenBrainzUnavailable') throw e;
  }
  const result = await ForgottenHistory.ensureHistory({
    user, fromTs, nowTs, totalCount, signal,
    client: lbClient,
    store: historyStore,
    onProgress: ({ phase, count, oldestTs }) => {
      $('progress').textContent = phase === 'newer'
        ? `Buscando escutas novas desde a última visita: ${count.toLocaleString('pt-BR')}...`
        : `Lendo seu histórico: ${count.toLocaleString('pt-BR')} escutas novas lidas, já em ${fmtDate(oldestTs)}...`;
    },
  });
  showCountNotice(result.countDiff);
  const read = result.calls.newer + result.calls.older;
  if (!DEMO) log(read ? `Li ${read} ${read === 1 ? 'página' : 'páginas'} da API; o resto veio do histórico guardado.` : 'Tudo veio do histórico guardado, sem chamar a API.');
  showCacheInfo(result.record);
  return result.listens;
}

// O total da conta mudou além das escutas novas: escutas antigas entraram (importação) ou saíram.
// Não relê sozinho (durante uma importação isso leria tudo a cada análise); oferece reler tudo.
function showCountNotice(diff) {
  const box = $('countNotice');
  if (!diff) { box.hidden = true; return; }
  const n = Math.abs(diff).toLocaleString('pt-BR');
  $('countNoticeMsg').textContent = diff > 0
    ? `Seu ListenBrainz tem ${n} escutas antigas que não estão no histórico guardado (uma importação pode estar rodando). A análise usou o que já estava guardado. Quando a importação terminar, use "Reler tudo" para incluí-las.`
    : `Seu ListenBrainz tem ${n} escutas a menos do que o histórico guardado (algo foi apagado lá). Use "Reler tudo" para atualizar.`;
  box.hidden = false;
}

// Leitura interrompida (rede ou ListenBrainz fora do ar): o que foi lido fica guardado.
function showReadError(e) {
  const stopped = e.name === 'ListenBrainzUnavailable' || e instanceof TypeError;
  $('readErrorMsg').textContent = stopped
    ? `A leitura parou: ${e.message.replace(/^Não consegui/, 'não consegui')}`
    : `A leitura parou: ${e.message}`;
  $('readError').hidden = false;
}

async function rereadAll() {
  await forgetHistory();
  $('countNotice').hidden = true;
  await analyze();
}

function showCacheInfo(rec) {
  const where = DEMO ? 'de demonstração' : historyStore.kind === 'indexeddb' ? 'guardado neste navegador' : 'só nesta aba (o navegador não deixou guardar)';
  $('cacheInfo').textContent = rec && rec.listens.length
    ? `Histórico ${where}: ${rec.listens.length.toLocaleString('pt-BR')} escutas, de ${fmtDate(rec.fromTs)} até ${fmtDate(rec.toTs)}.`
    : '';
  $('forgetHistory').hidden = !(rec && rec.listens.length);
}

async function forgetHistory() {
  const user = loadUser();
  if (user) await historyStore.clear(user.name);
  $('cacheInfo').textContent = '';
  $('forgetHistory').hidden = true;
  log('Histórico guardado apagado deste navegador. A próxima análise lê tudo de novo.');
}

// ---------- Lista pronta, feita no computador ----------
// Entra no lugar da análise: o resto (lista na tela, estimativa, playlist, cota) é o mesmo.
async function openList(file) {
  const list = await ForgottenTrackList.readFile(file);
  const { oldestTs } = state; // o período do ListenBrainz continua pronto para quando a lista for fechada
  resetAnalysis();
  Object.assign(state, { oldestTs, list, tracks: list.tracks, range: list.range });
  const { range, options, source, tracks } = list;
  $('listInfo').textContent = `${tracks.length} ${tracks.length === 1 ? 'música' : 'músicas'}, de ${fmtDate(range.startTs)} a ${fmtDate(range.endTs)}.` +
    (options ? ` Escutas recentes permitidas: ${options.maxRecent}.` : '') +
    (source ? ` Histórico com ${source.listens.toLocaleString('pt-BR')} escutas, até ${fmtDate(source.lastListen)}.` : '');
  renderTracks();
  updateEstimate();
  updateUi();
  $('listMsg').textContent = 'Lista aberta. Confira as músicas abaixo e crie a playlist.';
  log(`Lista aberta: ${tracks.length} músicas.`);
}

async function onListFile(ev) {
  const input = ev.currentTarget;
  const file = input.files[0];
  if (!file) return;
  try { await openList(file); } catch (e) {
    $('listMsg').textContent = e.message + (state.list ? ' A lista anterior continua aberta.' : '');
    log(e.message);
  }
  input.value = ''; // deixa abrir de novo o mesmo arquivo, depois de rodar o script outra vez
}

function closeList() {
  const { oldestTs } = state;
  resetAnalysis();
  state.oldestTs = oldestTs;
  updateEstimate();
  updateUi();
  log('Lista fechada. O arquivo continua no seu computador.');
}

// Campos de quantidade e de escutas recentes. Valor inválido: avisa e não segue.
const MAX_TRACKS = 100;
function readOptions() {
  const parse = (id, min, max, name) => {
    const raw = String($(id).value).trim();
    if (!/^\d+$/.test(raw)) throw new Error(`${name}: use um número inteiro de ${min} a ${max}.`);
    const n = Number(raw);
    if (n < min || n > max) throw new Error(`${name}: use um número de ${min} a ${max}.`);
    return n;
  };
  return {
    limit: parse('trackCount', 1, MAX_TRACKS, 'Músicas na playlist'),
    maxRecent: parse('maxRecent', 0, 9999, 'Escutas recentes permitidas'),
  };
}

async function analyze() {
  const opts = readOptions();
  const { startTs, endTs } = periodTs();
  state.abort = new AbortController();
  $('cancel').hidden = false;
  $('readError').hidden = true;
  updateUi();
  try {
    state.listens = await listensFrom(startTs, state.abort.signal);
    state.range = { startTs, endTs };
    select(opts);
  } catch (e) {
    if (state.abort?.signal.aborted) throw e;
    const user = loadUser();
    if (user) historyStore.load(user.name).then(showCacheInfo, () => {});
    showReadError(e);
    $('progress').textContent = '';
    log(e.message);
  } finally {
    state.abort = null;
    $('cancel').hidden = true;
  }
}

// Refaz a seleção com as escutas já lidas (muda a quantidade ou as escutas recentes sem chamar a API).
function select(opts = readOptions()) {
  if (!state.listens || !state.range) return;
  const { startTs, endTs } = state.range;
  state.tracks = ForgottenSelection.selectForgotten(state.listens, startTs, endTs, opts);
  const inWindow = state.listens.filter((l) => l.ts <= endTs).length;
  let msg = `${state.listens.length.toLocaleString('pt-BR')} escutas desde o início do período, ${inWindow.toLocaleString('pt-BR')} dentro dele.`;
  if (!state.tracks.length) msg += ' Nenhuma música do período atende a essas condições.';
  else if (state.tracks.length < opts.limit) msg += ` Só ${state.tracks.length} ${state.tracks.length === 1 ? 'música atende' : 'músicas atendem'} às condições (você pediu ${opts.limit}).`;
  $('progress').textContent = msg;
  renderTracks();
  hideFound();
  hideCheck();
  $('result').hidden = true;
  updateEstimate();
  updateUi();
}

function renderTracks() {
  const ol = $(state.list ? 'listTracks' : 'tracks');
  ol.replaceChildren();
  state.rows = new Map();
  for (const t of state.tracks) {
    const li = document.createElement('li');
    const strong = document.createElement('strong');
    strong.textContent = t.title;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${t.plays} ${t.plays === 1 ? 'escuta' : 'escutas'} no período · última em ${fmtDate(t.lastPlayed)}` +
      (t.recentPlays > 0 ? ` · ${t.recentPlays} ${t.recentPlays === 1 ? 'escuta recente' : 'escutas recentes'}` : '');
    li.append(strong, document.createTextNode(` · ${t.artist}`), meta);
    if (t.spellings > 1) li.append(spellingsBox(t));
    state.rows.set(t, li);
    ol.append(li);
  }
  ol.hidden = !state.tracks.length;
  showStatuses();
}

// ---------- Situação de cada música na playlist ----------
const STATUS_TEXT = { added: '✓ Na playlist', left: 'Falta adicionar', review: 'Escolha o vídeo', missing: 'Não achada no YouTube', wrong: 'Parece outro vídeo' };

// Nome da lista de músicas na tela; também é o nome da playlist quando o app cria uma nova.
const listName = () => (state.range ? `Forgotten Tracks: ${fmtDate(state.range.startTs)} a ${fmtDate(state.range.endTs)}`.slice(0, 150) : '');

const progress = {
  _r: null,
  get records() {
    if (!this._r) { try { this._r = JSON.parse(localStorage.getItem(PROGRESS_KEY)); } catch { /* ilegível: começa vazio */ } if (!Array.isArray(this._r)) this._r = []; }
    return this._r;
  },
  save() { try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(this._r)); } catch { /* sem espaço: segue na memória */ } },
  start(info) { this._r = ForgottenPlaylist.startRecord(this.records, info); this.save(); return this._r[0]; },
  find: (playlistId, list) => progress.records.find((x) => x.playlistId === playlistId && x.list === list),
  ofList: (list) => progress.records.find((x) => x.list === list),
  remove(record) { this._r = this.records.filter((x) => x !== record); this.save(); },
  clear() { this._r = null; localStorage.removeItem(PROGRESS_KEY); },
};

const samePending = (pending, list) => !!pending && (pending.list || pending.title) === list;

// Playlist a que se refere a situação mostrada: { playlistId, title } ou null.
function currentPlaylist() {
  const pending = loadPending();
  return samePending(pending, listName()) ? pending : progress.ofList(listName()) || null;
}

function statuses() {
  return ForgottenPlaylist.trackStatuses({ tracks: state.tracks, list: listName(), records: progress.records, pending: loadPending(), videoCache });
}

function showStatuses() {
  const line = $(state.list ? 'listStatus' : 'tracksStatus');
  const all = statuses();
  const count = (s) => all.filter((x) => x === s).length;
  const target = currentPlaylist();
  line.hidden = !target || !all.length;
  if (!line.hidden) {
    const parts = [`${count('added')} de ${all.length} ${all.length === 1 ? 'música está' : 'músicas estão'} na playlist "${target.title}".`];
    if (count('left')) parts.push(`${count('left') === 1 ? 'Falta' : 'Faltam'} ${count('left')}.`);
    if (count('wrong')) parts.push(`${plural(count('wrong'), 'parece ter', 'parecem ter')} o vídeo errado.`);
    if (count('missing')) parts.push(`${plural(count('missing'), 'não foi achada', 'não foram achadas')} no YouTube.`);
    line.textContent = parts.join(' ');
    const first = state.tracks[all.indexOf('review')];
    if (first) {
      const go = document.createElement('a');
      go.href = '#';
      go.textContent = count('review') === 1 ? '1 espera a sua escolha' : `${count('review')} esperam a sua escolha`;
      go.addEventListener('click', (ev) => { ev.preventDefault(); state.rows.get(first).scrollIntoView({ behavior: 'smooth', block: 'center' }); });
      line.append(' ', go, '.');
    }
  }
  state.tracks.forEach((t, i) => showStatus(t, all[i]));
}

function showStatus(t, status) {
  const li = state.rows?.get(t);
  if (!li || li.dataset.status === status) return;
  li.dataset.status = status;
  li.querySelector('.status')?.remove();
  li.querySelector('.choices')?.remove();
  if (!status) return;
  const badge = document.createElement('span');
  badge.className = 'status';
  badge.textContent = STATUS_TEXT[status];
  li.querySelector('.meta').before(badge);
  if (status === 'review') li.append(choicesBox(t));
}

// Vídeo do YouTube como link para ouvir antes de decidir. Os textos vêm da API: só textContent.
function videoLink(v) {
  const a = document.createElement('a');
  a.href = `https://www.youtube.com/watch?v=${encodeURIComponent(v.videoId)}`;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = v.title || 'vídeo sem título';
  return a;
}
const videoInfo = (v) => [v.channel, v.durationS && `${Math.floor(v.durationS / 60)}:${String(v.durationS % 60).padStart(2, '0')}`].filter(Boolean).map((x) => ` · ${x}`).join('');

function smallButton(text, onClick) {
  const b = document.createElement('button');
  b.className = 'small';
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

// Música em dúvida: as opções da busca, com o motivo da dúvida, para a pessoa escolher.
function choicesBox(t) {
  const box = document.createElement('div');
  box.className = 'choices';
  const ul = document.createElement('ul');
  for (const o of finder.options(t)) {
    const li = document.createElement('li');
    const why = document.createElement('div');
    why.className = 'meta';
    why.textContent = (o.reasons || []).join('; ');
    li.append(videoLink(o), videoInfo(o), why, smallButton('Usar este', () => chooseVideo(t, o)));
    ul.append(li);
  }
  box.append(ul, smallButton('Nenhum destes', () => chooseVideo(t, null)));
  return box;
}

function chooseVideo(t, video) {
  if (state.building) return;
  const target = currentPlaylist();
  const record = target && progress.find(target.playlistId, listName());
  if (!record) return;
  if (video) finder.approve(t, video);
  ForgottenPlaylist.markTrack(record, t, video ? 'left' : 'missing');
  progress.save();
  // Há uma parada nesta mesma playlist: a escolhida entra na fila dela.
  const pending = loadPending();
  if (video && samePending(pending, listName())) savePending({ ...pending, tracks: [...pending.tracks, t] });
  showStatuses();
  updateEstimate();
  updateUi();
}

// Ícone discreto que abre as grafias juntadas. <details> funciona com toque, teclado e leitor de tela.
// Os textos vêm do ListenBrainz ou do arquivo aberto: entram só como texto (textContent), nunca como HTML.
function spellingsBox(t) {
  const box = document.createElement('details');
  box.className = 'spellings';
  const summary = document.createElement('summary');
  const icon = document.createElement('span');
  icon.className = 'spellings-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = '≋';
  const label = document.createElement('span');
  label.textContent = `${t.spellings} grafias juntadas`;
  summary.append(icon, label);
  summary.setAttribute('aria-label', `Ver as ${t.spellings} grafias juntadas de ${t.title}`);
  const ul = document.createElement('ul');
  for (const v of t.variants) {
    const item = document.createElement('li');
    item.textContent = `${v.title} · ${v.artist} (${v.plays} ${v.plays === 1 ? 'escuta' : 'escutas'})`;
    ul.append(item);
  }
  box.append(summary, ul);
  return box;
}

// ---------- Google / YouTube ----------
function getTokenClient() {
  const clientId = googleClientId();
  if (!clientId) {
    $('googleIdGuide').open = true;
    $('googleIdBox').scrollIntoView({ behavior: 'smooth' });
    throw new Error('Falta o seu Client ID do Google. Siga o guia do passo 2, cole o ID e tente de novo.');
  }
  if (!window.google?.accounts?.oauth2) throw new Error('A biblioteca de login do Google ainda não carregou. Tente de novo.');
  if (!state.tokenClient) {
    state.tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: YT_SCOPE,
      callback: (resp) => {
        if (resp.error) { log(`Google: ${resp.error_description || resp.error}`); return; }
        state.accessToken = resp.access_token;
        log('Conectado ao Google (o acesso vale por cerca de 1 hora, só nesta aba).');
        updateUi();
      },
      error_callback: (err) => log(`Google: ${err.message || err.type}`),
    });
  }
  return state.tokenClient;
}

// O token vale para o projeto do Client ID com que foi pedido: trocar o ID desconecta do Google.
function setGoogleClientId(id) {
  if (id) localStorage.setItem(CONFIG_KEY, JSON.stringify({ googleClientId: id }));
  else localStorage.removeItem(CONFIG_KEY);
  state.tokenClient = null;
  state.accessToken = null;
  showGoogleId();
  updateUi();
}

function showGoogleId({ editing = false } = {}) {
  const id = googleClientId();
  const form = editing || !id;
  $('googleIdForm').hidden = !form;
  $('googleIdSaved').hidden = form;
  $('cancelGoogleId').hidden = !(editing && id);
  $('googleClientId').value = '';
  $('googleIdShort').textContent = id ? ForgottenClientId.short(id) : '';
  $('googleIdMsg').textContent = '';
  if (editing) $('googleClientId').focus();
}

function saveGoogleId() {
  try {
    setGoogleClientId(ForgottenClientId.parse($('googleClientId').value));
    $('googleIdGuide').open = false;
    $('googleIdMsg').textContent = 'Client ID salvo. Agora dá para entrar com o Google e criar a playlist.';
  } catch (e) { $('googleIdMsg').textContent = e.message; }
}

async function yt(path, { method = 'GET', params = {}, body } = {}) {
  const url = new URL(YT_API + path);
  url.search = new URLSearchParams(params);
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${state.accessToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout?.(YT_TIMEOUT_MS),
    });
  } catch { // sem resposta: a chamada pode ter valido ou não (playlist.js confere antes de repetir)
    throw Object.assign(new Error('sem resposta do YouTube'), { network: true });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) { state.accessToken = null; updateUi(); }
    const reason = data.error?.errors?.[0]?.reason || '';
    throw Object.assign(new Error(`YouTube (${res.status}): ${data.error?.message || res.statusText}`), { reason, status: res.status });
  }
  return data;
}

// Objeto chave -> valor guardado no navegador.
function savedMap(name) {
  let m = null;
  const load = () => { if (!m) { try { m = JSON.parse(localStorage.getItem(name)); } catch { /* ilegível: começa vazio */ } if (!m || typeof m !== 'object') m = {}; } return m; };
  return {
    get: (key) => (Object.hasOwn(load(), key) ? m[key] : undefined),
    set(key, value) { load()[key] = value; try { localStorage.setItem(name, JSON.stringify(m)); } catch { /* sem espaço: segue na memória */ } },
    clear() { m = null; localStorage.removeItem(name); },
  };
}
const videoCache = savedMap(VIDEOS_KEY);
const checkedVideos = savedMap(CHECKED_KEY);

const ytOps = {
  async createPlaylist(title, description) {
    const p = await yt('/playlists', {
      method: 'POST',
      params: { part: 'snippet,status' },
      body: { snippet: { title, description }, status: { privacyStatus: 'private' } },
    });
    return p.id;
  },
  // Playlists da conta, até 1000 (1 unidade de cota por página de 50).
  async listMine() {
    const out = [];
    let pageToken = '';
    for (let page = 0; page < 20; page++) {
      const d = await yt('/playlists', { params: { part: 'snippet,contentDetails', mine: 'true', maxResults: '50', ...(pageToken ? { pageToken } : {}) } });
      for (const p of d.items || []) {
        out.push({ id: p.id, title: p.snippet?.title, description: p.snippet?.description, publishedAt: p.snippet?.publishedAt, count: p.contentDetails?.itemCount });
      }
      pageToken = d.nextPageToken || '';
      if (!pageToken) break;
    }
    return out;
  },
  async hasVideo(playlistId, videoId) {
    const d = await yt('/playlistItems', { params: { part: 'id', playlistId, videoId, maxResults: '1' } });
    return !!d.items?.length;
  },
  async listItems(playlistId) {
    const items = [];
    let pageToken = '';
    do {
      const d = await yt('/playlistItems', { params: { part: 'snippet,contentDetails', playlistId, maxResults: '50', ...(pageToken ? { pageToken } : {}) } });
      for (const it of d.items || []) {
        items.push({ itemId: it.id, videoId: it.contentDetails?.videoId, title: it.snippet?.title || '', channel: it.snippet?.videoOwnerChannelTitle || '' });
      }
      pageToken = d.nextPageToken || '';
    } while (pageToken);
    return items;
  },
  // Custa 1 busca com qualquer quantidade de resultados: traz o máximo, para conferir todos.
  async search(track) {
    const d = await yt('/search', {
      params: { part: 'snippet', type: 'video', videoCategoryId: '10', maxResults: '50', q: `${track.artist} ${track.title}` },
    });
    return (d.items || []).map((i) => i.id?.videoId).filter(Boolean);
  },
  // Título, canal e duração de até 50 vídeos (1 unidade). Os que saíram do ar não vêm.
  async videos(ids) {
    const d = await yt('/videos', { params: { part: 'snippet,contentDetails', id: ids.join(','), maxResults: '50' } });
    return (d.items || []).map((v) => ({
      videoId: v.id, title: v.snippet?.title || '', channel: v.snippet?.channelTitle || '', durationS: ForgottenVideos.seconds(v.contentDetails?.duration),
    }));
  },
  async removeItem(itemId) { await yt('/playlistItems', { method: 'DELETE', params: { id: itemId } }); },
  async addItem(playlistId, videoId) {
    await yt('/playlistItems', {
      method: 'POST',
      params: { part: 'snippet' },
      body: { snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } } },
    });
  },
};

const finder = ForgottenVideos.createFinder({ yt: ytOps, store: checkedVideos, legacy: videoCache });

function loadPending() {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING_KEY));
    return p?.playlistId && Array.isArray(p.tracks) ? p : null;
  } catch { return null; }
}
function savePending(pending) {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify(pending)); } catch { log('Não consegui guardar o progresso da playlist neste navegador.'); }
}

// O que o botão principal faz agora, com quais músicas e em qual playlist.
function nextStep() {
  const pending = loadPending();
  if (pending) return { kind: 'continue', tracks: pending.tracks, title: pending.title, playlistId: pending.playlistId, list: pending.list || pending.title };
  const list = listName();
  const name = $('destName').value.trim();
  if (name) return { kind: 'named', tracks: state.tracks, title: name, list };
  const record = progress.ofList(list);
  const all = record ? statuses() : [];
  const left = state.tracks.filter((t, i) => all[i] === 'left');
  if (left.length) return { kind: 'finish', tracks: left, title: record.title, playlistId: record.playlistId, list };
  return { kind: 'create', tracks: state.tracks, title: list, list };
}

function updateEstimate() {
  const { kind, tracks, title } = nextStep();
  if (!tracks?.length) { $('ytEstimate').textContent = ''; return; }
  const e = ForgottenPlaylist.estimate(tracks, finder, { resume: kind !== 'create' });
  const lines = [];
  if (kind === 'continue') lines.push(`A playlist "${title}" parou no meio: ${tracks.length === 1 ? 'falta 1 música' : `faltam ${tracks.length} músicas`}.`);
  lines.push(`Custo estimado no YouTube: ${kind === 'named' ? 'até ' : ''}${e.units.toLocaleString('pt-BR')} de ${e.dailyUnits.toLocaleString('pt-BR')} unidades por dia e ` +
    `${e.searches} de ${e.dailySearches} buscas por dia` +
    (tracks.length - e.searches ? ` (${tracks.length - e.searches} ${tracks.length - e.searches === 1 ? 'vídeo já conhecido não precisa' : 'vídeos já conhecidos não precisam'} de busca). ` : '. ') +
    'A cota é do seu projeto no Google e zera à meia-noite no horário do Pacífico.');
  if (e.units > e.dailyUnits || e.searches > e.dailySearches) lines.push('Passa da cota de um dia: o que entrar fica na playlist e você continua no dia seguinte.');
  $('ytEstimate').textContent = lines.join(' ');
}

const onYtRetry = ({ attempt, attempts, waitS, error }) => {
  const why = error.network ? 'sem resposta' : error.message;
  $('ytProgress').textContent = `O YouTube não aceitou agora (${why}). Tentando de novo em ${waitS} s (tentativa ${attempt} de ${attempts})...`;
  log(`Nova tentativa em ${waitS} s: ${why}`);
};

const plural = (n, one, many) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;

async function runPlaylist() {
  const step = nextStep();
  const { kind, tracks, title, list } = step;
  if (!tracks?.length) throw new Error('Encontre as músicas primeiro.');
  hideCheck();
  if (step.playlistId) return fillPlaylist(step);

  hideFound();
  $('ytProgress').textContent = kind === 'named' ? 'Procurando a playlist...' : 'Vendo se esta playlist já foi começada...';
  await asking(async () => {
    if (kind === 'named') {
      await withNamed(title, (p) => fillPlaylist({ tracks, title: p.title, playlistId: p.id, list }), 'Adicionar nesta');
      return;
    }
    // Antes de criar, vê se o app já começou uma com este nome (por exemplo, numa tentativa que parou).
    const found = await ForgottenPlaylist.findStarted({ yt: ytOps, title, tracks, finder, onRetry: onYtRetry });
    if (found.length) showFound(found, { tracks, title, list });
    else await fillPlaylist({ tracks, title, list });
  });
}

// Consultas que vêm antes de qualquer alteração: se falharem, nada mudou no YouTube.
async function asking(fn) {
  await whileBuilding(async () => {
    try { await fn(); } catch (e) {
      if (!e.status && !e.network) throw e;
      log(e.message);
      $('ytProgress').textContent = e.status === 401
        ? 'O acesso ao Google venceu. Clique em "Entrar com Google" e tente de novo. Nada foi alterado.'
        : `Não consegui ler as suas playlists (${e.message}). Nada foi alterado; tente de novo em alguns minutos.`;
    }
  });
}

// Acha a playlist pelo nome exato e segue com ela. Com nomes repetidos, a pessoa diz qual é.
async function withNamed(name, go, label) {
  const { matches, similar } = await ForgottenPlaylist.findByName({ yt: ytOps, name, onRetry: onYtRetry });
  if (matches.length === 1) return go(matches[0]);
  if (!matches.length) {
    $('ytProgress').textContent = `Não achei uma playlist sua chamada "${name}". ` +
      (similar.length ? `Há uma parecida: ${similar.map((s) => `"${s}"`).join(', ')}. Copie o nome igual.` : 'Confira o nome, com acentos e maiúsculas. Para criar uma nova, deixe o campo vazio.') + ' Nada foi alterado.';
    return undefined;
  }
  const box = $('foundBox');
  const intro = document.createElement('p');
  intro.textContent = `Você tem ${matches.length} playlists chamadas "${name}". Qual delas?`;
  box.replaceChildren(intro, ...matches.map((p) => foundRow(p, '', label, () => go(p))));
  box.hidden = false;
  $('ytProgress').textContent = '';
  return undefined;
}

// Enquanto uma playlist é montada, os botões que mexeriam nela ficam desligados.
async function whileBuilding(fn) {
  const outer = state.building;
  state.building = true;
  updateUi();
  try { return await fn(); } finally { state.building = outer; updateUi(); }
}

// Cria a playlist, ou continua a de playlistId, com as músicas de tracks. O que falta é guardado a cada passo:
// se a página fechar ou algo falhar, "Continuar a playlist" segue dali.
async function fillPlaylist({ tracks, title, playlistId = '', knownIds = [], list }) {
  hideFound();
  hideCheck();
  $('result').hidden = true;
  log(playlistId ? 'Continuando a playlist...' : 'Criando a playlist...');
  const old = loadPending();
  // Parou numa versão sem registro música a música: o que já tinha entrado é deduzido (trackStatuses).
  const before = !!old && old.playlistId === playlistId && !old.list && !progress.find(playlistId, list);
  let record = null;
  let had = [];
  await whileBuilding(async () => {
    const r = await ForgottenPlaylist.buildPlaylist({
      tracks, yt: ytOps, finder, title, knownIds,
      pending: playlistId ? { playlistId } : null,
      description: `Músicas mais ouvidas nesse período e pouco ou nada ouvidas desde então. ${ForgottenPlaylist.SIGNATURE}`,
      onProgress: ({ index, total, track }) => { $('ytProgress').textContent = `Música ${index + 1} de ${total}: ${track.artist} - ${track.title}`; },
      onRetry: onYtRetry,
      onPresent: (items) => { had = items.map((i) => i.videoId); },
      onSave: (p) => {
        savePending({ playlistId: p.playlistId, title, list, tracks: p.tracks });
        if (record) return;
        record = progress.start({ playlistId: p.playlistId, title, list, before });
        if (record.before && !record.had) { record.had = had; progress.save(); }
        showStatuses();
      },
      onTrack: (t, status) => {
        ForgottenPlaylist.markTrack(record, t, status);
        progress.save();
        showStatuses();
      },
    });
    let msg = summary(r);
    if (['readonly', 'full'].includes(r.stopped?.kind)) { // não há como continuar nesta
      localStorage.removeItem(PENDING_KEY);
      if (record && !r.added && !r.skipped) progress.remove(record);
    } else if (r.stopped) savePending({ playlistId: r.playlistId, title, list, tracks: r.remaining });
    else localStorage.removeItem(PENDING_KEY);
    if (r.stopped) {
      log(r.stopped.message);
      msg += ` ${ForgottenPlaylist.explainStop(r.stopped, r.remaining.length)}`;
    }
    $('ytProgress').textContent = msg;
    if (r.playlistId && r.stopped?.kind !== 'gone') renderResult({ id: r.playlistId, snippet: { title } });
    showStatuses();
    updateEstimate();
    if (r.stopped) return;
    if (list === listName() && state.tracks.length) await runCheck({ playlistId: r.playlistId, title, expect: had.length + r.added });
    else $('ytProgress').textContent += ' Para conferir a playlist inteira, abra a lista de músicas e clique em "Conferir a playlist".';
  });
}

function summary(r) {
  let msg = plural(r.added, 'música adicionada', 'músicas adicionadas') + (r.skipped ? `, ${plural(r.skipped, 'já estava na playlist', 'já estavam na playlist')}` : '') + '.';
  if (r.review.length) msg += ` ${plural(r.review.length, 'ficou em dúvida e não entrou: escolha o vídeo dela', 'ficaram em dúvida e não entraram: escolha o vídeo delas')} na lista.`;
  if (r.missing.length) msg += ` Não achei no YouTube: ${r.missing.map((t) => `${t.artist} - ${t.title}`).join('; ')}.`;
  return msg;
}

// Linha de uma playlist encontrada, com o botão que a escolhe.
function foundRow(f, extra, label, go) {
  const p = document.createElement('p');
  const when = f.publishedAt ? new Date(f.publishedAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'data desconhecida';
  const button = document.createElement('button');
  button.textContent = label;
  button.addEventListener('click', guard(go));
  p.append(`Criada em ${when}, com ${plural(f.count || 0, 'música', 'músicas')}${extra}. `, document.createElement('br'), button);
  return p;
}

// Playlists com este nome que o app já criou: a pessoa escolhe continuar uma delas ou criar outra.
function showFound(found, { tracks, title, list }) {
  const box = $('foundBox');
  const intro = document.createElement('p');
  intro.textContent = `${found.length === 1 ? 'Já existe uma playlist' : `Já existem ${found.length} playlists`} "${title}" ${found.length === 1 ? 'criada' : 'criadas'} por este app na sua conta. Quer continuar ${found.length === 1 ? 'nela' : 'uma delas'} ou criar outra?`;
  box.replaceChildren(intro);
  for (const f of found) {
    const left = Math.max(0, tracks.length - f.matches);
    box.append(foundRow(f, (f.count ? `, ${f.matches} da lista atual` : '') + (left ? `. Faltam ${left}` : '. Não falta nenhuma'), 'Continuar nesta',
      () => fillPlaylist({ tracks, title, playlistId: f.id, list })));
  }
  const other = document.createElement('button');
  other.className = 'secondary';
  other.textContent = 'Criar outra playlist';
  other.addEventListener('click', guard(() => fillPlaylist({ tracks, title, knownIds: found.map((f) => f.id), list })));
  box.append(other);
  box.hidden = false;
  $('ytProgress').textContent = '';
}

// ---------- Conferência de uma playlist pronta ----------
// Serve para a playlist desta lista ou para qualquer outra da conta, pelo nome. Só lê; trocar é com o clique da pessoa.
async function checkPlaylist() {
  const name = loadPending() ? '' : $('destName').value.trim();
  const target = currentPlaylist();
  hideFound();
  hideCheck();
  $('ytProgress').textContent = 'Lendo a playlist...';
  await asking(async () => {
    if (name) await withNamed(name, (p) => whileBuilding(() => runCheck({ playlistId: p.id, title: p.title })), 'Conferir esta');
    else await runCheck({ playlistId: target.playlistId, title: target.title });
  });
}

async function runCheck({ playlistId, title, expect = 0 }) {
  const before = $('ytProgress').textContent;
  let items;
  try {
    items = await ForgottenPlaylist.readPlaylist({ yt: ytOps, playlistId, expect, onRetry: onYtRetry });
  } catch (e) {
    if (!expect) throw e;
    log(e.message); // logo depois de montar: a playlist está pronta, só a conferência falhou
    $('ytProgress').textContent = `${before} Não consegui conferir a playlist agora; use "Conferir a playlist" mais tarde.`;
    return;
  }
  const result = ForgottenPlaylist.checkPlaylist({ tracks: state.tracks, items, finder });
  ForgottenPlaylist.applyCheck(progress.start({ playlistId, title, list: listName() }), result);
  progress.save();
  $('ytProgress').textContent = expect ? before : '';
  showCheck({ playlistId, title, result });
  showStatuses();
  updateEstimate();
}

function showCheck({ playlistId, title, result }) {
  const { right, doubt, wrong, missing, gone, repeated, others } = result;
  const box = $('checkBox');
  const head = document.createElement('p');
  const n = state.tracks.length;
  const absent = missing.filter((t) => !wrong.some((w) => w.track === t)).length; // sem contar as que têm outro vídeo no lugar
  const facts = [
    doubt.length && `${doubt.length} para você confirmar`,
    wrong.length && plural(wrong.length, 'parece ter o vídeo errado', 'parecem ter o vídeo errado'),
    absent && (absent === 1 ? 'falta 1' : `faltam ${absent}`),
  ].filter(Boolean);
  head.textContent = `Conferi "${title}": ${right.length} de ${n} ${n === 1 ? 'música está certa' : 'músicas estão certas'}${facts.length ? `; ${facts.join('; ')}` : ''}.`;
  const extra = [
    gone.length && `${plural(gone.length, 'vídeo saiu', 'vídeos saíram')} do ar`,
    repeated.length && `${plural(repeated.length, 'item está repetido', 'itens estão repetidos')}`,
    others.length && `${plural(others.length, 'item não é', 'itens não são')} desta lista`,
  ].filter(Boolean);
  if (extra.length) head.textContent += ` Na playlist também há: ${extra.join('; ')}.`;
  box.replaceChildren(head);

  // A pessoa confirma ou recusa um vídeo que está na playlist.
  const decide = (from, x, ok) => () => {
    if (state.building) return;
    from.splice(from.indexOf(x), 1);
    if (ok) {
      finder.approve(x.track, x.item);
      right.push(x);
      result.missing = result.missing.filter((t) => t !== x.track);
    } else {
      finder.reject(x.track, x.item.videoId);
      wrong.push({ ...x, reasons: ['você disse que não é esta'], ours: true });
      result.missing = [...result.missing, x.track];
    }
    const record = progress.find(playlistId, listName());
    if (record) { ForgottenPlaylist.applyCheck(record, result); progress.save(); }
    const open = box.querySelector('details')?.open;
    showCheck({ playlistId, title, result });
    if (open && box.querySelector('details')) box.querySelector('details').open = true;
    showStatuses();
    updateEstimate();
    updateUi();
  };

  if (wrong.length) {
    const list = document.createElement('ul');
    const marks = wrong.map((w) => {
      const li = document.createElement('li');
      const label = document.createElement('label');
      const mark = document.createElement('input');
      mark.type = 'checkbox';
      mark.checked = w.ours; // só suspeita (a playlist pode não ser do app): a pessoa marca se quiser
      label.append(mark, ` No lugar de "${w.track.title}" (${w.track.artist}) está `, videoLink(w.item), `${videoInfo(w.item)}: ${w.reasons.join('; ')}. `);
      li.append(label, smallButton('Está certo assim', decide(wrong, w, true)));
      list.append(li);
      return mark;
    });
    const swap = document.createElement('button');
    swap.textContent = 'Trocar os marcados';
    swap.addEventListener('click', guard(() => swapWrong({ playlistId, title, wrong: wrong.filter((w, i) => marks[i].checked) })));
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = 'Primeiro entra a música certa, depois sai o vídeo marcado. Se a certa ficar em dúvida ou não for achada, nada é removido. Custa até 1 busca e 101 unidades por música.';
    box.append(list, swap, hint);
  }
  if (doubt.length) {
    const more = document.createElement('details');
    const sum = document.createElement('summary');
    sum.textContent = `Confirmar ${doubt.length}`;
    const list = document.createElement('ul');
    for (const d of doubt) {
      const li = document.createElement('li');
      li.append(`"${d.track.title}" (${d.track.artist}): está `, videoLink(d.item), `${videoInfo(d.item)}. ${d.reasons.join('; ')}. `,
        smallButton('É esta', decide(doubt, d, true)), smallButton('Não é esta', decide(doubt, d, false)));
      list.append(li);
    }
    more.append(sum, list);
    box.append(more);
  }
  box.hidden = false;
}

async function swapWrong({ playlistId, title, wrong }) {
  if (!wrong.length) throw new Error('Marque o que você quer trocar.');
  const record = progress.find(playlistId, listName());
  await whileBuilding(async () => {
    const r = await ForgottenPlaylist.replaceWrong({
      playlistId, wrong, yt: ytOps, finder, title,
      onProgress: ({ index, total, track }) => { $('ytProgress').textContent = `Trocando ${index + 1} de ${total}: ${track.artist} - ${track.title}`; },
      onRetry: onYtRetry,
      onTrack: (t, status) => { if (record) { ForgottenPlaylist.markTrack(record, t, status); progress.save(); showStatuses(); } },
    });
    let msg = `${plural(r.removed.length, 'vídeo errado trocado', 'vídeos errados trocados')}.`;
    if (r.review.length) msg += ` ${plural(r.review.length, 'ficou em dúvida: escolha o vídeo dela', 'ficaram em dúvida: escolha o vídeo delas')} na lista; o vídeo atual continua na playlist.`;
    if (r.missing.length) msg += ` Não achei a música certa de ${r.missing.map((t) => `${t.artist} - ${t.title}`).join('; ')}; o vídeo atual continua na playlist.`;
    if (r.stopped) {
      log(r.stopped.message);
      const why = { quota: 'a cota do YouTube acabou por hoje', auth: 'o acesso ao Google venceu', network: 'a conexão com o YouTube caiu' }[r.stopped.kind] || r.stopped.message;
      msg += ` Parei antes do fim: ${why}. Confira a playlist de novo quando puder e troque o resto.`;
    }
    $('ytProgress').textContent = msg;
    hideCheck();
    updateEstimate();
    if (!r.stopped) await runCheck({ playlistId, title, expect: 1 });
  });
}

function hideCheck() {
  $('checkBox').hidden = true;
  $('checkBox').replaceChildren();
}

function hideFound() {
  $('foundBox').hidden = true;
  $('foundBox').replaceChildren();
}

function discardPending() {
  const { playlistId, list } = nextStep();
  const record = progress.find(playlistId, list);
  if (record) progress.remove(record);
  localStorage.removeItem(PENDING_KEY);
  hideCheck();
  showStatuses();
  $('ytProgress').textContent = 'A playlist foi esquecida aqui; ela continua no YouTube com o que já entrou.';
  updateEstimate();
}

function renderResult(playlist) {
  const el = $('result');
  el.replaceChildren();
  const a = document.createElement('a');
  a.href = `https://music.youtube.com/playlist?list=${encodeURIComponent(playlist.id)}`;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = `Abrir "${playlist.snippet.title}" no YouTube Music`;
  el.append(a);
  el.hidden = false;
}

// ---------- UI ----------
function updateUi() {
  const user = loadUser();
  const mb = hasMusicBrainzLogin();
  const busy = !!state.abort;
  $('lbStatus').textContent = user ? `Conectado como ${user.name}.` : 'Você ainda não entrou.';
  $('mbLogin').hidden = !!user || !mb;
  $('usernameBox').hidden = !!user;
  $('usernameLabel').textContent = mb ? 'Ou digite o usuário do ListenBrainz' : 'Usuário do ListenBrainz';
  $('lbLogout').hidden = !user;
  $('periodBox').hidden = !user || !!state.list;
  $('listBox').hidden = !state.list;
  $('analyze').disabled = busy || state.building || !state.oldestTs;
  slider?.setDisabled(busy || !state.oldestTs);
  for (const id of ['startMonth', 'startYear', 'endMonth', 'endYear']) $(id).disabled = busy || !state.oldestTs;
  const step = nextStep();
  const pending = step.kind === 'continue';
  const named = $('destName').value.trim();
  $('playlistBox').hidden = !state.tracks.length && !pending;
  $('googleLogin').textContent = state.accessToken ? 'Conectado ao Google' : 'Entrar com Google';
  $('destBox').hidden = pending;
  $('createPlaylist').textContent = {
    continue: `Continuar a playlist (faltam ${step.tracks.length})`,
    named: `Adicionar à playlist "${step.title}"`,
    finish: `Adicionar ${step.tracks.length === 1 ? 'a que falta' : `as ${step.tracks.length} que faltam`} à playlist`,
    create: currentPlaylist() ? 'Criar outra playlist com estas músicas' : 'Criar playlist com estas músicas',
  }[step.kind];
  $('createPlaylist').disabled = state.building || !(state.accessToken && step.tracks.length);
  $('discardPending').hidden = !step.playlistId;
  $('discardPending').textContent = pending ? 'Esquecer a playlist que parou' : 'Esquecer esta playlist';
  // Conferir só faz sentido com a lista na tela e uma playlist para comparar.
  $('checkPlaylist').hidden = !state.tracks.length || !(!pending && named || currentPlaylist());
  $('checkPlaylist').disabled = state.building || !state.accessToken;
  $('destName').disabled = state.building;
  for (const b of document.querySelectorAll('.choices button, #checkBox button')) b.disabled = state.building;
  $('listFile').disabled = busy || state.building;
  for (const id of ['discardPending', 'clearAll', 'closeList', 'trackCount', 'maxRecent', 'useUsername', 'lbLogout']) $(id).disabled = state.building;
}

function guard(fn) {
  return async (ev) => {
    const btn = ev.currentTarget;
    const target = btn.closest('#playlistBox') ? 'ytProgress' : 'progress';
    btn.disabled = true;
    try { await fn(); } catch (e) {
      log(e.message);
      $(target).textContent = e.message;
    } finally { btn.disabled = false; updateUi(); }
  };
}

function clearAll() {
  localStorage.removeItem(CONFIG_KEY);
  localStorage.removeItem(USER_KEY);
  sessionStorage.removeItem(PKCE_KEY);
  if (state.accessToken && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(state.accessToken, () => {});
  state.accessToken = null;
  state.tokenClient = null;
  historyStore.clearAll().catch(() => {});
  $('cacheInfo').textContent = '';
  $('forgetHistory').hidden = true;
  localStorage.removeItem(PENDING_KEY);
  videoCache.clear();
  checkedVideos.clear();
  progress.clear();
  $('destName').value = '';
  resetAnalysis();
  showGoogleId();
  updateUi();
  log('Dados e histórico guardado apagados deste navegador, e acesso ao Google revogado.');
}

async function init() {
  $('originText').textContent = location.origin;
  showGoogleId();
  $('saveGoogleId').addEventListener('click', saveGoogleId);
  $('googleClientId').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveGoogleId(); });
  $('changeGoogleId').addEventListener('click', () => showGoogleId({ editing: true }));
  $('cancelGoogleId').addEventListener('click', () => showGoogleId());
  $('removeGoogleId').addEventListener('click', () => {
    setGoogleClientId('');
    $('googleIdMsg').textContent = 'Client ID removido deste navegador.';
  });
  $('clearAll').addEventListener('click', clearAll);
  $('mbLogin').addEventListener('click', guard(startMusicBrainzLogin));
  $('useUsername').addEventListener('click', guard(async () => { useUsername(); updateUi(); await loadOldest(); }));
  $('lbUser').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('useUsername').click(); });
  $('lbLogout').addEventListener('click', logout);
  $('analyze').addEventListener('click', guard(analyze));
  $('listFile').addEventListener('change', onListFile);
  $('closeList').addEventListener('click', closeList);
  for (const side of ['start', 'end']) {
    $(side + 'Month').addEventListener('change', () => onDateField(side));
    $(side + 'Year').addEventListener('change', () => onDateField(side));
  }
  $('cancel').addEventListener('click', () => state.abort?.abort());
  $('forgetHistory').addEventListener('click', guard(forgetHistory));
  $('resumeRead').addEventListener('click', guard(analyze));
  $('rereadAll').addEventListener('click', guard(rereadAll));
  $('googleLogin').addEventListener('click', guard(async () => {
    getTokenClient().requestAccessToken();
  }));
  $('createPlaylist').addEventListener('click', guard(runPlaylist));
  $('checkPlaylist').addEventListener('click', guard(checkPlaylist));
  $('destName').addEventListener('input', () => { hideFound(); hideCheck(); updateEstimate(); updateUi(); });
  $('discardPending').addEventListener('click', () => { discardPending(); updateUi(); });
  for (const id of ['trackCount', 'maxRecent']) {
    $(id).addEventListener('change', () => {
      try { select(); } catch (e) { $('progress').textContent = e.message; }
    });
  }

  updateEstimate();
  updateUi();
  try {
    const params = new URLSearchParams(location.search);
    if (params.has('code') || params.has('error')) await finishMusicBrainzLogin(params);
    updateUi();
    if (DEMO && !loadUser()) { saveUser({ name: 'demo', via: 'username' }); log('Modo demonstração: histórico inventado.'); }
    if (loadUser()) await loadOldest();
  } catch (e) {
    log(e.message);
    $('progress').textContent = e.message;
  }
  updateUi();
}

init();
