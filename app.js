// Forgotten Tracks: músicas mais ouvidas num período e não ouvidas desde então -> playlist no YouTube Music.
// Roda 100% no navegador. A configuração pública vem de config.js; nada vai para servidor próprio.
// A lógica de seleção está em selection.js e a leitura do histórico em listenbrainz.js (com testes em tests/).

const MB_AUTHORIZE = 'https://musicbrainz.org/oauth2/authorize';
const MB_TOKEN = 'https://musicbrainz.org/oauth2/token';
const MB_USERINFO = 'https://musicbrainz.org/oauth2/userinfo';
const YT_API = 'https://www.googleapis.com/youtube/v3';
const YT_SCOPE = 'https://www.googleapis.com/auth/youtube';
const CONFIG_KEY = 'lb-ytmusic-config';
const USER_KEY = 'lb-ytmusic-user';
const PKCE_KEY = 'lb-ytmusic-pkce';

const BUILT_IN = window.APP_CONFIG || {};
const $ = (id) => document.getElementById(id);
const state = {
  accessToken: null, tokenClient: null,
  oldestTs: null,           // primeira escuta do usuário (segundos)
  tracks: [],               // resultado da análise
  range: null,              // { startTs, endTs } da análise mostrada
  abort: null,
};
// ?demo na URL: histórico inventado, sem chamar o ListenBrainz (para testar a página).
const DEMO = new URLSearchParams(location.search).has('demo');
const lbClient = DEMO ? demoClient() : ListenBrainz.createClient();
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
    listens.push({ listened_at: t, track_metadata: { artist_name: artist, track_name: title } });
  }
  listens.sort((a, b) => b.listened_at - a.listened_at);
  return {
    async get(path) { return { payload: { count: listens.length } }; },
    async oldestListenTs() { return listens[listens.length - 1].listened_at; },
    async listensBetween(user, fromTs, toTs, { onPage, onProgress } = {}) {
      const out = listens.filter((l) => l.listened_at >= fromTs && l.listened_at < toTs);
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
  return BUILT_IN.googleClientId || loadLocalConfig().googleClientId || '';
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
  saveUser({ name, via: 'username' });
  log(`Usando o usuário ${name}.`);
}

function resetAnalysis() {
  state.oldestTs = null;
  state.tracks = [];
  state.range = null;
  $('tracks').hidden = true;
  $('result').hidden = true;
  $('progress').textContent = '';
  $('ytProgress').textContent = '';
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
    if (signal?.aborted) throw e;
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
  if (result.reset) log('Seu histórico no ListenBrainz mudou (importação ou exclusão), então li tudo de novo.');
  const read = result.calls.newer + result.calls.older;
  if (!DEMO) log(read ? `Li ${read} ${read === 1 ? 'página' : 'páginas'} da API; o resto veio do histórico guardado.` : 'Tudo veio do histórico guardado, sem chamar a API.');
  showCacheInfo(result.record);
  return result.listens;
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

async function analyze() {
  const { startTs, endTs } = periodTs();
  state.abort = new AbortController();
  $('cancel').hidden = false;
  updateUi();
  try {
    const listens = await listensFrom(startTs, state.abort.signal);
    state.tracks = ForgottenSelection.selectForgotten(listens, startTs, endTs, 10);
    state.range = { startTs, endTs };
    const inWindow = listens.filter((l) => l.ts <= endTs).length;
    $('progress').textContent = `${listens.length.toLocaleString('pt-BR')} escutas desde o início do período, ${inWindow.toLocaleString('pt-BR')} dentro dele.` +
      (state.tracks.length ? '' : ' Nenhuma música do período ficou sem ser ouvida depois dele.');
    renderTracks();
    $('result').hidden = true;
  } finally {
    state.abort = null;
    $('cancel').hidden = true;
  }
}

function renderTracks() {
  const ol = $('tracks');
  ol.replaceChildren();
  for (const t of state.tracks) {
    const li = document.createElement('li');
    const strong = document.createElement('strong');
    strong.textContent = t.title;
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = `${t.plays} ${t.plays === 1 ? 'escuta' : 'escutas'} no período · última em ${fmtDate(t.lastPlayed)}`;
    li.append(strong, document.createTextNode(` · ${t.artist}`), meta);
    if (t.spellings > 1) li.append(spellingsBox(t));
    ol.append(li);
  }
  ol.hidden = !state.tracks.length;
}

// Ícone discreto que abre as grafias juntadas. <details> funciona com toque, teclado e leitor de tela.
// Os textos vêm do ListenBrainz: entram só como texto (textContent), nunca como HTML.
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
    $('configBox').hidden = false;
    $('configBox').open = true;
    throw new Error('Falta o Client ID do Google (config.js ou Configuração).');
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

async function yt(path, { method = 'GET', params = {}, body } = {}) {
  const url = new URL(YT_API + path);
  url.search = new URLSearchParams(params);
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${state.accessToken}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) { state.accessToken = null; updateUi(); }
    throw new Error(`YouTube (${res.status}): ${data.error?.message || res.statusText}`);
  }
  return data;
}

async function findVideo(track) {
  const data = await yt('/search', {
    params: { part: 'snippet', type: 'video', videoCategoryId: '10', maxResults: '1', q: `${track.artist} ${track.title}` },
  });
  const item = data.items?.[0];
  if (!item) throw new Error('Não achei o vídeo dessa música no YouTube.');
  return { id: item.id.videoId, title: item.snippet.title };
}

// Cota da YouTube Data API (padrão 10.000 unidades/dia): cada busca custa 100, criar a playlist 50
// e cada música adicionada 50. Dez músicas: cerca de 1.550 unidades.
async function createPlaylistWith(tracks, range) {
  const playlist = await yt('/playlists', {
    method: 'POST',
    params: { part: 'snippet,status' },
    body: {
      snippet: {
        title: `Forgotten Tracks: ${fmtDate(range.startTs)} a ${fmtDate(range.endTs)}`.slice(0, 150),
        description: 'Músicas mais ouvidas nesse período e não ouvidas desde então. Criada pelo Forgotten Tracks.',
      },
      status: { privacyStatus: 'private' },
    },
  });
  const missing = [];
  let added = 0;
  for (const [i, t] of tracks.entries()) {
    $('ytProgress').textContent = `Procurando no YouTube ${i + 1} de ${tracks.length}: ${t.artist} - ${t.title}`;
    try {
      const video = await findVideo(t);
      await yt('/playlistItems', {
        method: 'POST',
        params: { part: 'snippet' },
        body: { snippet: { playlistId: playlist.id, resourceId: { kind: 'youtube#video', videoId: video.id } } },
      });
      added += 1;
    } catch (e) {
      if (/\(403\)/.test(e.message)) throw e; // cota ou permissão: não adianta seguir
      missing.push(`${t.artist} - ${t.title}`);
    }
  }
  $('ytProgress').textContent = `${added} de ${tracks.length} músicas adicionadas.` +
    (missing.length ? ` Não achei no YouTube: ${missing.join('; ')}.` : '');
  return playlist;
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
  $('periodBox').hidden = !user;
  $('analyze').disabled = busy || !state.oldestTs;
  slider?.setDisabled(busy || !state.oldestTs);
  for (const id of ['startMonth', 'startYear', 'endMonth', 'endYear']) $(id).disabled = busy || !state.oldestTs;
  $('playlistBox').hidden = !state.tracks.length;
  $('googleLogin').textContent = state.accessToken ? 'Conectado ao Google' : 'Entrar com Google';
  $('createPlaylist').disabled = !(state.accessToken && state.tracks.length);
}

function guard(fn) {
  return async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try { await fn(); } catch (e) { log(e.message); $('progress').textContent = e.message; } finally { btn.disabled = false; updateUi(); }
  };
}

function clearAll() {
  localStorage.removeItem(CONFIG_KEY);
  localStorage.removeItem(USER_KEY);
  sessionStorage.removeItem(PKCE_KEY);
  $('googleClientId').value = '';
  if (state.accessToken && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(state.accessToken, () => {});
  state.accessToken = null;
  state.tokenClient = null;
  historyStore.clearAll().catch(() => {});
  $('cacheInfo').textContent = '';
  $('forgetHistory').hidden = true;
  resetAnalysis();
  updateUi();
  log('Dados e histórico guardado apagados deste navegador, e acesso ao Google revogado.');
}

async function init() {
  $('googleClientId').value = loadLocalConfig().googleClientId || '';
  if (!BUILT_IN.googleClientId) $('configBox').hidden = false;

  $('saveConfig').addEventListener('click', () => {
    localStorage.setItem(CONFIG_KEY, JSON.stringify({ googleClientId: $('googleClientId').value.trim() }));
    state.tokenClient = null;
    log('Configuração salva neste navegador.');
  });
  $('clearAll').addEventListener('click', clearAll);
  $('mbLogin').addEventListener('click', guard(startMusicBrainzLogin));
  $('useUsername').addEventListener('click', guard(async () => { useUsername(); updateUi(); await loadOldest(); }));
  $('lbUser').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('useUsername').click(); });
  $('lbLogout').addEventListener('click', logout);
  $('analyze').addEventListener('click', guard(analyze));
  for (const side of ['start', 'end']) {
    $(side + 'Month').addEventListener('change', () => onDateField(side));
    $(side + 'Year').addEventListener('change', () => onDateField(side));
  }
  $('cancel').addEventListener('click', () => state.abort?.abort());
  $('forgetHistory').addEventListener('click', guard(forgetHistory));
  $('googleLogin').addEventListener('click', guard(async () => {
    getTokenClient().requestAccessToken();
  }));
  $('createPlaylist').addEventListener('click', guard(async () => {
    if (!state.tracks.length) throw new Error('Encontre as músicas primeiro.');
    log('Criando a playlist...');
    const playlist = await createPlaylistWith(state.tracks, state.range);
    renderResult(playlist);
    log('Playlist criada (privada).');
  }));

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
