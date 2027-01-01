// Configuração pública do app publicado. Nada aqui é segredo: o shared secret do Last.fm fica só no Worker.
// Com estes campos preenchidos, quem abre o app não precisa colar nada: só clica em Entrar.
window.APP_CONFIG = {
  // API key do Last.fm (pública: aparece na URL de login do Last.fm de qualquer forma).
  lastfmApiKey: '',

  // URL do Cloudflare Worker (pasta worker/) que assina o login do Last.fm com o shared secret.
  lastfmSignerUrl: 'https://lastfm-ytmusic-auth.fabio-phms.workers.dev',

  // Client ID OAuth do Google (público por natureza, protegido pelas origens autorizadas).
  googleClientId: '',
};
