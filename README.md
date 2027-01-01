# Last.fm → YouTube Music

Prova de conceito: um app web que roda **só no navegador**. Você entra no Last.fm, depois no Google, e o app cria uma playlist privada no YouTube Music com a última música que você ouviu.

Endereço (GitHub Pages): https://phms.github.io/lastfm-ytmusic/

Não há servidor nem banco de dados. A sessão do Last.fm fica só no `localStorage` do navegador de quem usa. O acesso ao Google é um token temporário que vive na aba aberta (cerca de 1 hora).

## Como funciona

1. **Last.fm (login web)**: o botão *Entrar no Last.fm* leva para `last.fm/api/auth`, você autoriza, e o Last.fm volta para a página com um `token`. O app troca esse token por uma sessão com `auth.getSession` e depois lê `user.getRecentTracks` (`limit=1`) da sua conta.
2. **Google**: login com Google Identity Services (fluxo de token no navegador), escopo `youtube`.
3. **YouTube Music**: o YouTube Music não tem API pública. As playlists dele são playlists do YouTube, então o app usa a YouTube Data API v3: busca o vídeo (`search.list`), cria a playlist (`playlists.insert`, privada) e adiciona o vídeo (`playlistItems.insert`). A playlist aparece no YouTube Music.

### O shared secret do Last.fm

O login web do Last.fm exige assinar `auth.getSession` com o *shared secret* da conta de API. A chave (API key) e o Client ID do Google são públicos; o segredo não. Para que quem abre o app só clique em **Entrar**, sem colar nada, o `config.js` do site precisa de uma destas duas opções:

- **A) Função de assinatura (recomendado):** a pasta `worker/` tem um Cloudflare Worker mínimo que recebe o token do Last.fm, assina com o segredo guardado nele e devolve a sessão. Ele não guarda nada e só aceita chamadas da origem do app. O segredo nunca aparece no site nem no repositório.
- **B) Segredo no `config.js`:** funciona sem nada além do GitHub Pages, mas o segredo fica visível para qualquer pessoa no repositório público e no site. Quem o tiver pode se passar pelo seu app de API do Last.fm (não dá acesso à sua senha nem à sua conta). Se vazar, gere outro em last.fm/api/accounts.

Sem nenhuma das duas, o painel **Configuração** aparece e cada pessoa cola a própria API key e o próprio segredo, que ficam só no `localStorage` dela.

A página tem uma Content-Security-Policy que só permite scripts do próprio site e do login do Google, e só conversa com o Last.fm, `*.workers.dev` e as APIs do Google.

## Configuração (uma vez, feita pelo dono do app)

### 1. API key e shared secret do Last.fm
1. Entre em https://www.last.fm/api/account/create
2. Preencha nome e descrição. Em **Callback URL**, coloque `https://phms.github.io/lastfm-ytmusic/`.
3. Copie a **API key** para `lastfmApiKey` no `config.js`. Guarde o **Shared secret** para o passo 3.

### 2. Client ID OAuth do Google
1. No [Google Cloud Console](https://console.cloud.google.com/), crie um projeto (ou use um existente).
2. **APIs e serviços → Biblioteca**: ative a **YouTube Data API v3**.
3. **Tela de consentimento OAuth** (Google Auth Platform): tipo **Externo**, preencha o básico e, em **Público / Usuários de teste**, adicione os Gmails de quem vai usar. Em modo de teste, só esses usuários conseguem entrar (até 100).
4. **Credenciais → Criar credenciais → ID do cliente OAuth**, tipo **Aplicativo da Web**.
5. Em **Origens JavaScript autorizadas**, adicione `https://phms.github.io` (e `http://localhost:8000` se quiser testar local).
6. Copie o **Client ID** (`....apps.googleusercontent.com`) para `googleClientId` no `config.js`. Não há *client secret* no fluxo do navegador.

A cota diária padrão da YouTube Data API é de 10.000 unidades. Cada playlist criada aqui gasta cerca de 200 (busca 100 + playlist 50 + item 50).

### 3. Assinatura do login do Last.fm
**Opção A, Worker (recomendado):**
```bash
cd worker
npx wrangler login
npx wrangler secret put LASTFM_API_KEY
npx wrangler secret put LASTFM_SHARED_SECRET
npx wrangler deploy
```
Copie a URL que o deploy mostra (`https://lastfm-ytmusic-auth.<sua-conta>.workers.dev`) para `lastfmSignerUrl` no `config.js`. O plano gratuito da Cloudflare basta.

**Opção B:** cole o shared secret em `lastfmSecret` no `config.js` (ele fica público).

### 4. GitHub Pages
1. **Settings → General → Danger Zone → Change visibility → Public** (no plano gratuito, o Pages exige repositório público).
2. **Settings → Pages → Build and deployment**: *Deploy from a branch*, branch `main`, pasta `/ (root)`, **Save**.
3. Em um ou dois minutos o app fica em https://phms.github.io/lastfm-ytmusic/. Cada commit na `main` publica de novo.

## Uso
1. **Entrar no Last.fm**: você vai para a página do Last.fm, autoriza o app e volta. O app mostra a última música.
2. **Entrar com Google** e autorize o acesso ao YouTube.
3. **Criar playlist com a música**. Aparece o link para abrir no YouTube Music.

**Apagar dados deste navegador** limpa a configuração e a sessão do Last.fm e revoga o token do Google.

## Rodar na sua máquina
```bash
git clone https://github.com/phms/lastfm-ytmusic.git
cd lastfm-ytmusic
python3 -m http.server 8000
```
Abra http://localhost:8000. Abrir o `index.html` direto do disco (`file://`) não funciona com os logins.

## Próximos passos
- Definir a busca no Last.fm (ex.: top músicas da semana, período, tag).
- Adicionar várias músicas numa só playlist.
- Reaproveitar uma playlist existente em vez de criar uma nova a cada vez.
