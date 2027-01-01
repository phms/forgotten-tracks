// Configuração pública do app publicado. Nada aqui é segredo.
window.APP_CONFIG = {
  // App OAuth do MusicBrainz (as contas do ListenBrainz são contas do MusicBrainz).
  // Crie em https://musicbrainz.org/account/applications como app de navegador (público).
  // Sem isto, o app pede só o nome de usuário do ListenBrainz (as escutas são públicas).
  musicbrainzClientId: '',
  // Para apps públicos o MusicBrainz entrega um "client secret" que, pela documentação dele,
  // não é tratado como segredo e pode ficar no código do app.
  musicbrainzClientSecret: '',

  // Client ID OAuth do Google (público por natureza, protegido pelas origens autorizadas).
  googleClientId: '',
};
