// Forgotten Tracks, prova de conceito: última música do ListenBrainz -> nova playlist no YouTube (YouTube Music).
// Roda 100% no navegador. A configuração pública vem de config.js; nada vai para servidor próprio.

const LB_API = 'https://api.listenbrainz.org/1';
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
const state = { track: null, accessToken: null, tokenClient: null };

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

function logout() {
  localStorage.removeItem(USER_KEY);
  state.track = null;
  $('track').hidden = true;
  $('result').hidden = true;
  updateUi();
  log('Saiu neste navegador.');
}

// ---------- ListenBrainz ----------
async function lb(path) {
  const res = await fetch(LB_API + path);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`ListenBrainz (${res.status}): ${data.error || res.statusText}`);
  return data;
}

function toTrack(listen, nowPlaying) {
  const m = listen.track_metadata || {};
  const caa = m.mbid_mapping?.caa_release_mbid;
  return {
    artist: m.artist_name || '',
    title: m.track_name || '',
    album: m.release_name || '',
    image: caa ? `https://coverartarchive.org/release/${encodeURIComponent(caa)}/front-250` : '',
    nowPlaying,
  };
}

async function fetchLastTrack() {
  const user = loadUser();
  if (!user) throw new Error('Entre no ListenBrainz primeiro.');
  const name = encodeURIComponent(user.name);
  const now = await lb(`/user/${name}/playing-now`);
  if (now.payload?.listens?.length) return toTrack(now.payload.listens[0], true);
  const data = await lb(`/user/${name}/listens?count=1`);
  const listen = data.payload?.listens?.[0];
  if (!listen) throw new Error('Nenhuma música no histórico do ListenBrainz (a importação pode ainda estar rodando).');
  return toTrack(listen, false);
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
    img.onerror = () => img.remove();
    el.append(img);
  }
  const text = document.createElement('div');
  const strong = document.createElement('strong');
  strong.textContent = track.title;
  text.append(strong, document.createElement('br'),
    document.createTextNode(track.artist + (track.album ? ` · ${track.album}` : '')));
  if (track.nowPlaying) text.append(document.createElement('br'), document.createTextNode('tocando agora'));
  el.append(text);
  el.hidden = false;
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

async function createPlaylistWith(track) {
  const video = await findVideo(track);
  log(`Vídeo encontrado: ${video.title}`);
  const playlist = await yt('/playlists', {
    method: 'POST',
    params: { part: 'snippet,status' },
    body: {
      snippet: {
        title: `Forgotten Tracks: ${track.artist} - ${track.title}`.slice(0, 150),
        description: 'Criada pelo Forgotten Tracks (prova de conceito).',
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
  const user = loadUser();
  const mb = hasMusicBrainzLogin();
  $('lbStatus').textContent = user ? `Conectado como ${user.name}.` : 'Você ainda não entrou.';
  $('mbLogin').hidden = !!user || !mb;
  $('usernameBox').hidden = !!user;
  $('usernameLabel').textContent = mb ? 'Ou digite o usuário do ListenBrainz' : 'Usuário do ListenBrainz';
  $('lbLogout').hidden = !user;
  $('fetchTrack').hidden = !user;
  $('googleLogin').disabled = !user;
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

function clearAll() {
  localStorage.removeItem(CONFIG_KEY);
  localStorage.removeItem(USER_KEY);
  sessionStorage.removeItem(PKCE_KEY);
  $('googleClientId').value = '';
  if (state.accessToken && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(state.accessToken, () => {});
  state.accessToken = null;
  state.tokenClient = null;
  state.track = null;
  $('track').hidden = true;
  $('result').hidden = true;
  updateUi();
  log('Dados apagados deste navegador e acesso ao Google revogado.');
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
  $('useUsername').addEventListener('click', guard(async () => { useUsername(); await loadTrack(); }));
  $('lbUser').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('useUsername').click(); });
  $('lbLogout').addEventListener('click', logout);
  $('fetchTrack').addEventListener('click', guard(loadTrack));
  $('googleLogin').addEventListener('click', guard(async () => {
    if (!loadUser()) throw new Error('Entre no ListenBrainz primeiro.');
    getTokenClient().requestAccessToken();
  }));
  $('createPlaylist').addEventListener('click', guard(async () => {
    if (!state.track) throw new Error('Busque a música primeiro.');
    log('Criando a playlist...');
    const playlist = await createPlaylistWith(state.track);
    renderResult(playlist);
    log('Playlist criada (privada).');
  }));

  updateUi();
  try {
    const params = new URLSearchParams(location.search);
    if (params.has('code') || params.has('error')) await finishMusicBrainzLogin(params);
    if (loadUser()) await loadTrack();
  } catch (e) {
    log(e.message);
  }
  updateUi();
}

init();
