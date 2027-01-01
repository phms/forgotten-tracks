// Configuração pública do app publicado. Nada aqui é segredo, exceto lastfmSecret (veja o README).
// Com estes campos preenchidos, quem abre o app não precisa colar nada: só clica em Entrar.
window.APP_CONFIG = {
  // API key do Last.fm (pública: aparece na URL de login do Last.fm de qualquer forma).
  lastfmApiKey: '',

  // Escolha UM dos dois caminhos para concluir o login do Last.fm (auth.getSession):
  // A) URL da função que assina o login (pasta worker/). O segredo fica só na função.
  lastfmSignerUrl: '',
  // B) Shared secret direto aqui. ATENÇÃO: fica visível para qualquer um no repositório e no site.
  lastfmSecret: '',

  // Client ID OAuth do Google (público por natureza, protegido pelas origens autorizadas).
  googleClientId: '',
};
