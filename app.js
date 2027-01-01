// Prova de conceito: última música do Last.fm -> nova playlist no YouTube (YouTube Music).
// Roda 100% no navegador. A configuração pública vem de config.js; o que faltar pode ser preenchido
// no painel de Configuração e fica só no localStorage.

const LASTFM_API = 'https://ws.audioscrobbler.com/2.0/';
const YT_API = 'https://www.googleapis.com/youtube/v3';
const YT_SCOPE = 'https://www.googleapis.com/auth/youtube';
const STORAGE_KEY = 'lastfm-ytmusic-config';

const $ = (id) => document.getElementById(id);
const state = { track: null, accessToken: null, tokenClient: null };

function log(msg) {
  const time = new Date().toLocaleTimeString();
  $('log').textContent = `[${time}] ${msg}\n` + $('log').textContent;
}

// ---------- Configuração ----------
const SESSION_KEY = 'lastfm-ytmusic-lastfm-session';

const BUILT_IN = window.APP_CONFIG || {};

function loadLocalConfig() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch { return {}; }
}
// O que está em config.js vale primeiro; o painel de Configuração só completa o que faltar.
function loadConfig() {
  const local = loadLocalConfig();
  return {
    lastfmKey: BUILT_IN.lastfmApiKey || local.lastfmKey || '',
    lastfmSecret: local.lastfmSecret || '', // só no modo de teste local, nunca no config.js
    lastfmSignerUrl: BUILT_IN.lastfmSignerUrl || '',
    googleClientId: BUILT_IN.googleClientId || local.googleClientId || '',
  };
}
function builtInComplete() {
  return !!(BUILT_IN.lastfmApiKey && BUILT_IN.googleClientId && BUILT_IN.lastfmSignerUrl);
}
function saveConfig() {
  const cfg = {
    lastfmKey: $('lastfmKey').value.trim(),
    lastfmSecret: $('lastfmSecret').value.trim(),
    googleClientId: $('googleClientId').value.trim(),
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  state.tokenClient = null; // o Client ID pode ter mudado
  log('Configuração salva neste navegador.');
  return cfg;
}
function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; }
}
function clearConfig() {
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(SESSION_KEY);
  ['lastfmKey', 'lastfmSecret', 'googleClientId'].forEach((id) => { $(id).value = ''; });
  if (state.accessToken && window.google?.accounts?.oauth2) {
    google.accounts.oauth2.revoke(state.accessToken, () => {});
  }
  state.accessToken = null;
  state.tokenClient = null;
  state.track = null;
  $('track').hidden = true;
  $('result').hidden = true;
  updateUi();
  log('Dados apagados deste navegador e acesso ao Google revogado.');
}

// ---------- Last.fm ----------
// Login web do Last.fm: https://www.last.fm/api/webauth
// 1) manda o usuário para last.fm/api/auth com a API key e a URL de volta;
// 2) o Last.fm volta para esta página com ?token=...;
// 3) troca o token por uma sessão com auth.getSession, assinado com o shared secret.
function callbackUrl() {
  return location.origin + location.pathname;
}

function lastfmSign(params, secret) {
  const base = Object.keys(params)
    .filter((k) => k !== 'format' && k !== 'callback')
    .sort()
    .map((k) => k + params[k])
    .join('');
  return md5(base + secret);
}

async function lastfmCall(params) {
  const url = new URL(LASTFM_API);
  url.search = new URLSearchParams({ ...params, format: 'json' });
  const res = await fetch(url);
  const data = await res.json();
  if (data.error) throw new Error(`Last.fm: ${data.message}`);
  return data;
}

function startLastfmLogin() {
  const cfg = loadConfig();
  if (!cfg.lastfmKey || !(cfg.lastfmSecret || cfg.lastfmSignerUrl)) {
    $('configBox').hidden = false;
    $('configBox').open = true;
    throw new Error('Preencha a API key e o shared secret do Last.fm em Configuração e clique em Salvar.');
  }
  const url = new URL('https://www.last.fm/api/auth/');
  url.search = new URLSearchParams({ api_key: cfg.lastfmKey, cb: callbackUrl() });
  location.assign(url);
}

async function finishLastfmLogin(token) {
  // Tira o token da barra de endereço (ele só vale uma vez).
  history.replaceState(null, '', callbackUrl());
  const cfg = loadConfig();
  let data;
  if (cfg.lastfmSignerUrl) {
    // A função (Worker) assina e devolve a sessão; o segredo não passa pelo navegador.
    const res = await fetch(cfg.lastfmSignerUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(`Last.fm: ${data.message || res.statusText}`);
  } else if (cfg.lastfmKey && cfg.lastfmSecret) {
    // Modo de teste local: assina aqui com o segredo colado no painel deste navegador.
    const params = { method: 'auth.getSession', api_key: cfg.lastfmKey, token };
    data = await lastfmCall({ ...params, api_sig: lastfmSign(params, cfg.lastfmSecret) });
  } else {
    throw new Error('Configuração do Last.fm não encontrada.');
  }
  const session = { name: data.session.name, key: data.session.key };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  log(`Entrou no Last.fm como ${session.name}.`);
}

function lastfmLogout() {
  localStorage.removeItem(SESSION_KEY);
  state.track = null;
  $('track').hidden = true;
  updateUi();
  log('Saiu do Last.fm neste navegador.');
}

async function fetchLastTrack() {
  const cfg = loadConfig();
  const session = loadSession();
  if (!session) throw new Error('Entre no Last.fm primeiro.');
  // Sem segredo no navegador, a leitura é pública (basta a API key e o nome da conta).
  // Com segredo, a chamada é assinada e funciona mesmo se o perfil esconde o histórico recente.
  const params = { method: 'user.getRecentTracks', user: session.name, limit: '1', api_key: cfg.lastfmKey };
  const data = cfg.lastfmSecret
    ? await lastfmCall({ ...params, sk: session.key, api_sig: lastfmSign({ ...params, sk: session.key }, cfg.lastfmSecret) })
    : await lastfmCall(params);
  const t = data.recenttracks?.track?.[0];
  if (!t) throw new Error('Nenhuma música no histórico do Last.fm.');
  return {
    artist: t.artist?.['#text'] || '',
    title: t.name,
    album: t.album?.['#text'] || '',
    image: (t.image || []).map((i) => i['#text']).filter(Boolean).pop() || '',
    nowPlaying: t['@attr']?.nowplaying === 'true',
  };
}

async function loadTrack() {
  state.track = await fetchLastTrack();
  renderTrack(state.track);
  log(`Última música: ${state.track.artist} - ${state.track.title}`);
}

function renderTrack(track) {
  const el = $('track');
  el.replaceChildren();
  if (track.image) {
    const img = document.createElement('img');
    img.src = track.image;
    img.alt = '';
    el.append(img);
  }
  const text = document.createElement('div');
  const strong = document.createElement('strong');
  strong.textContent = track.title;
  text.append(strong, document.createElement('br'),
    document.createTextNode(track.artist + (track.album ? ` · ${track.album}` : '')));
  if (track.nowPlaying) {
    text.append(document.createElement('br'), document.createTextNode('tocando agora'));
  }
  el.append(text);
  el.hidden = false;
}

// ---------- Google / YouTube ----------
function getTokenClient() {
  const cfg = loadConfig();
  if (!cfg.googleClientId) throw new Error('Preencha o Client ID do Google e clique em Salvar.');
  if (!window.google?.accounts?.oauth2) throw new Error('A biblioteca de login do Google ainda não carregou. Tente de novo.');
  if (!state.tokenClient) {
    state.tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: cfg.googleClientId,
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

async function createPlaylistWith(track) {
  const video = await findVideo(track);
  log(`Vídeo encontrado: ${video.title}`);
  const playlist = await yt('/playlists', {
    method: 'POST',
    params: { part: 'snippet,status' },
    body: {
      snippet: {
        title: `Last.fm: ${track.artist} - ${track.title}`.slice(0, 150),
        description: 'Criada pela prova de conceito Last.fm → YouTube Music.',
      },
      status: { privacyStatus: 'private' },
    },
  });
  await yt('/playlistItems', {
    method: 'POST',
    params: { part: 'snippet' },
    body: { snippet: { playlistId: playlist.id, resourceId: { kind: 'youtube#video', videoId: video.id } } },
  });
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
  const session = loadSession();
  $('lastfmStatus').textContent = session ? `Conectado como ${session.name}.` : 'Você ainda não entrou.';
  $('lastfmLogin').hidden = !!session;
  $('lastfmLogout').hidden = !session;
  $('fetchTrack').hidden = !session;
  $('googleLogin').disabled = !session;
  $('googleLogin').textContent = state.accessToken ? 'Conectado ao Google' : 'Entrar com Google';
  $('createPlaylist').disabled = !(state.accessToken && state.track);
}

function guard(fn) {
  return async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try { await fn(); } catch (e) { log(e.message); } finally { btn.disabled = false; updateUi(); }
  };
}

async function init() {
  const local = loadLocalConfig();
  $('lastfmKey').value = local.lastfmKey || '';
  $('lastfmSecret').value = local.lastfmSecret || '';
  $('googleClientId').value = local.googleClientId || '';
  if (builtInComplete()) {
    $('configBox').hidden = true; // app publicado já configurado: ninguém precisa colar nada
  } else {
    const cfg = loadConfig();
    if (!cfg.lastfmKey || !(cfg.lastfmSecret || cfg.lastfmSignerUrl) || !cfg.googleClientId) $('configBox').open = true;
  }

  $('saveConfig').addEventListener('click', () => saveConfig());
  $('clearConfig').addEventListener('click', () => clearConfig());
  $('lastfmLogin').addEventListener('click', guard(async () => startLastfmLogin()));
  $('lastfmLogout').addEventListener('click', () => lastfmLogout());
  $('fetchTrack').addEventListener('click', guard(loadTrack));
  $('googleLogin').addEventListener('click', guard(async () => {
    if (!loadSession()) throw new Error('Entre no Last.fm primeiro.');
    getTokenClient().requestAccessToken();
  }));
  $('createPlaylist').addEventListener('click', guard(async () => {
    if (!state.track) throw new Error('Busque a música no Last.fm primeiro.');
    log('Criando a playlist...');
    const playlist = await createPlaylistWith(state.track);
    renderResult(playlist);
    log('Playlist criada (privada).');
  }));

  updateUi();
  try {
    const token = new URLSearchParams(location.search).get('token');
    if (token) await finishLastfmLogin(token);
    if (loadSession()) await loadTrack();
  } catch (e) {
    log(e.message);
  }
  updateUi();
}

init();
