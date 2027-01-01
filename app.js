// Prova de conceito: última música do Last.fm -> nova playlist no YouTube (YouTube Music).
// Roda 100% no navegador. Nenhum segredo fica no código; a configuração fica no localStorage.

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
function loadConfig() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch { return {}; }
}
function saveConfig() {
  const cfg = {
    lastfmUser: $('lastfmUser').value.trim(),
    lastfmKey: $('lastfmKey').value.trim(),
    googleClientId: $('googleClientId').value.trim(),
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  state.tokenClient = null; // o Client ID pode ter mudado
  log('Configuração salva neste navegador.');
  return cfg;
}
function clearConfig() {
  localStorage.removeItem(STORAGE_KEY);
  ['lastfmUser', 'lastfmKey', 'googleClientId'].forEach((id) => { $(id).value = ''; });
  if (state.accessToken && window.google?.accounts?.oauth2) {
    google.accounts.oauth2.revoke(state.accessToken, () => {});
  }
  state.accessToken = null;
  state.tokenClient = null;
  updateButtons();
  log('Dados apagados deste navegador e acesso ao Google revogado.');
}

// ---------- Last.fm ----------
async function fetchLastTrack() {
  const cfg = loadConfig();
  if (!cfg.lastfmUser || !cfg.lastfmKey) throw new Error('Preencha usuário e API key do Last.fm e clique em Salvar.');
  const url = new URL(LASTFM_API);
  url.search = new URLSearchParams({
    method: 'user.getrecenttracks',
    user: cfg.lastfmUser,
    api_key: cfg.lastfmKey,
    format: 'json',
    limit: '1',
  });
  const res = await fetch(url);
  const data = await res.json();
  if (data.error) throw new Error(`Last.fm: ${data.message}`);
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
        updateButtons();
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
    if (res.status === 401) { state.accessToken = null; updateButtons(); }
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
function updateButtons() {
  $('googleLogin').textContent = state.accessToken ? 'Conectado ao Google' : 'Entrar com Google';
  $('createPlaylist').disabled = !(state.accessToken && state.track);
}

function guard(fn) {
  return async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try { await fn(); } catch (e) { log(e.message); } finally { btn.disabled = false; updateButtons(); }
  };
}

function init() {
  const cfg = loadConfig();
  $('lastfmUser').value = cfg.lastfmUser || '';
  $('lastfmKey').value = cfg.lastfmKey || '';
  $('googleClientId').value = cfg.googleClientId || '';

  $('saveConfig').addEventListener('click', () => saveConfig());
  $('clearConfig').addEventListener('click', () => clearConfig());

  $('fetchTrack').addEventListener('click', guard(async () => {
    state.track = await fetchLastTrack();
    renderTrack(state.track);
    log(`Última música: ${state.track.artist} - ${state.track.title}`);
  }));

  $('googleLogin').addEventListener('click', guard(async () => {
    getTokenClient().requestAccessToken();
  }));

  $('createPlaylist').addEventListener('click', guard(async () => {
    if (!state.track) throw new Error('Busque a música no Last.fm primeiro.');
    log('Criando a playlist...');
    const playlist = await createPlaylistWith(state.track);
    renderResult(playlist);
    log('Playlist criada (privada).');
  }));

  updateButtons();
}

init();
