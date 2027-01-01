# Forgotten Tracks

Gerador de playlists no YouTube Music com músicas que você não escuta faz muito tempo, a partir do seu histórico no ListenBrainz.

Esta é a prova de conceito: um app web que roda **só no navegador**. Você entra com a sua conta do ListenBrainz, depois no Google, e o app cria uma playlist privada no YouTube Music com a última música que você ouviu.

Endereço (GitHub Pages): https://phms.github.io/forgotten-tracks/

Não há servidor nem banco de dados. O nome da conta do ListenBrainz fica só no `localStorage` do navegador de quem usa. O acesso ao Google é um token temporário que vive na aba aberta (cerca de 1 hora).

## Como funciona

1. **ListenBrainz:** as escutas no ListenBrainz são públicas, então basta saber o nome da conta. O app lê `GET /1/user/{usuário}/playing-now` e, se nada estiver tocando, `GET /1/user/{usuário}/listens?count=1` em `api.listenbrainz.org`. Nenhum token é necessário.
2. **Entrar com MusicBrainz:** contas do ListenBrainz são contas do MusicBrainz. O botão faz o login OAuth2 do MusicBrainz com PKCE, direto do navegador, só para descobrir o nome da conta (escopo `profile`) sem a pessoa digitar nada. Se o login não estiver configurado ou falhar, o app mostra um campo para digitar o usuário do ListenBrainz.
3. **Google:** login com Google Identity Services (fluxo de token no navegador), escopo `youtube`.
4. **YouTube Music:** o YouTube Music não tem API pública. As playlists dele são playlists do YouTube, então o app usa a YouTube Data API v3: busca o vídeo (`search.list`), cria a playlist (`playlists.insert`, privada) e adiciona o vídeo (`playlistItems.insert`). A playlist aparece no YouTube Music.

A página tem uma Content-Security-Policy que só permite scripts do próprio site e do login do Google, e só conversa com o ListenBrainz, o MusicBrainz e as APIs do Google.

## Configuração (uma vez, feita pelo dono do app)

Tudo vai em `config.js`. Nenhum desses valores é segredo.

### 1. App OAuth do MusicBrainz (opcional, para o botão "Entrar com MusicBrainz")
1. Entre em https://musicbrainz.org/account/applications e registre um app novo.
2. Tipo: aplicação pública (web app que roda no navegador).
3. **Callback URI:** `https://phms.github.io/forgotten-tracks/` (e `http://localhost:8000/` se quiser testar local).
4. Copie o **Client ID** para `musicbrainzClientId` e o **Client Secret** para `musicbrainzClientSecret`. Para apps públicos, a documentação do MusicBrainz diz que esse "secret" não é tratado como segredo e pode ficar no código.

Sem isso, o app funciona do mesmo jeito pedindo o nome de usuário do ListenBrainz.

### 2. Client ID OAuth do Google
1. No [Google Cloud Console](https://console.cloud.google.com/), crie um projeto (ou use um existente).
2. **APIs e serviços → Biblioteca**: ative a **YouTube Data API v3**.
3. **Tela de consentimento OAuth** (Google Auth Platform): tipo **Externo**, preencha o básico e, em **Público / Usuários de teste**, adicione os Gmails de quem vai usar. Em modo de teste, só esses usuários conseguem entrar (até 100).
4. **Credenciais → Criar credenciais → ID do cliente OAuth**, tipo **Aplicativo da Web**.
5. Em **Origens JavaScript autorizadas**, adicione `https://phms.github.io` (e `http://localhost:8000` se quiser testar local).
6. Copie o **Client ID** (`....apps.googleusercontent.com`) para `googleClientId`. Não há *client secret* no fluxo do navegador.

A cota diária padrão da YouTube Data API é de 10.000 unidades. Cada playlist criada aqui gasta cerca de 200 (busca 100 + playlist 50 + item 50).

### 3. GitHub Pages
1. O repositório precisa ser público no plano gratuito do GitHub.
2. **Settings → Pages → Build and deployment**: *Deploy from a branch*, branch `main`, pasta `/ (root)`, **Save**.
3. Em um ou dois minutos o app fica em https://phms.github.io/forgotten-tracks/. Cada commit na `main` publica de novo.

## Uso
1. **Entrar com MusicBrainz** (ou digite o usuário do ListenBrainz). O app mostra a última música.
2. **Entrar com Google** e autorize o acesso ao YouTube.
3. **Criar playlist com a música**. Aparece o link para abrir no YouTube Music.

**Apagar dados deste navegador** limpa o usuário e a configuração local e revoga o token do Google.

## Rodar na sua máquina
```bash
git clone https://github.com/phms/forgotten-tracks.git
cd forgotten-tracks
python3 -m http.server 8000
```
Abra http://localhost:8000. Abrir o `index.html` direto do disco (`file://`) não funciona com os logins.

## Próximos passos
- Definir a busca no ListenBrainz (ex.: músicas mais ouvidas da semana, período, recomendações).
- Adicionar várias músicas numa só playlist.
- Reaproveitar uma playlist existente em vez de criar uma nova a cada vez.
