# Last.fm → YouTube Music

Prova de conceito: um app web que roda **só no navegador**. Você entra no Last.fm, depois no Google, e o app cria uma playlist privada no YouTube Music com a última música que você ouviu.

Endereço (GitHub Pages): https://phms.github.io/lastfm-ytmusic/

Não há servidor nem banco de dados. A configuração e a sessão do Last.fm ficam só no `localStorage` do seu navegador. O acesso ao Google é um token temporário que vive na aba aberta (cerca de 1 hora).

## Como funciona

1. **Last.fm (login web)**: o botão *Entrar no Last.fm* leva para `last.fm/api/auth`, você autoriza, e o Last.fm volta para a página com um `token`. O app troca esse token por uma sessão com `auth.getSession` e depois lê `user.getRecentTracks` (`limit=1`) da sua conta.
2. **Google**: login com Google Identity Services (fluxo de token no navegador), escopo `youtube`.
3. **YouTube Music**: o YouTube Music não tem API pública. As playlists dele são playlists do YouTube, então o app usa a YouTube Data API v3: busca o vídeo (`search.list`), cria a playlist (`playlists.insert`, privada) e adiciona o vídeo (`playlistItems.insert`). A playlist aparece no YouTube Music.

### O shared secret do Last.fm

O login web do Last.fm exige assinar `auth.getSession` com o *shared secret* da conta de API. Sem servidor, não há como fazer isso sem o segredo estar no navegador. A escolha aqui:

- O segredo **nunca** vai para o repositório nem para o código publicado.
- Cada pessoa cola a própria API key e o próprio *shared secret* na tela de Configuração, e eles ficam só no `localStorage` daquele navegador.
- A página tem uma Content-Security-Policy que só permite scripts do próprio site e do login do Google, e só conversa com o Last.fm e as APIs do Google.

O risco que sobra: quem tiver acesso a esse navegador (ou a uma extensão com permissão na página) consegue ler o segredo. O segredo só serve para assinar chamadas da API do Last.fm em nome daquela conta de API; ele não é a senha do Last.fm. Se vazar, gere um novo em last.fm/api/accounts. Para um app aberto a outras pessoas, o certo é um backend mínimo (por exemplo, uma função serverless) só para assinar o `auth.getSession`.

## Configuração (uma vez)

### 1. API key e shared secret do Last.fm
1. Entre em https://www.last.fm/api/account/create
2. Preencha nome e descrição. Em **Callback URL**, coloque `https://phms.github.io/lastfm-ytmusic/`.
3. Copie a **API key** e o **Shared secret**.

### 2. Client ID OAuth do Google
1. No [Google Cloud Console](https://console.cloud.google.com/), crie um projeto (ou use um existente).
2. **APIs e serviços → Biblioteca**: ative a **YouTube Data API v3**.
3. **Tela de consentimento OAuth** (Google Auth Platform): tipo **Externo**, preencha o básico e, em **Público / Usuários de teste**, adicione o seu Gmail. Deixe o app em modo de teste.
4. **Credenciais → Criar credenciais → ID do cliente OAuth**, tipo **Aplicativo da Web**.
5. Em **Origens JavaScript autorizadas**, adicione:
   - `https://phms.github.io` (GitHub Pages)
   - `http://localhost:8000` (opcional, para rodar na sua máquina)
6. Copie o **Client ID** (`....apps.googleusercontent.com`). Não há *client secret* no fluxo do navegador.

A cota diária padrão da YouTube Data API é de 10.000 unidades. Cada playlist criada aqui gasta cerca de 200 (busca 100 + playlist 50 + item 50).

### 3. GitHub Pages
1. No repositório: **Settings → Pages → Build and deployment**: *Deploy from a branch*, branch `main`, pasta `/ (root)`, **Save**.
2. Em um ou dois minutos o app fica em https://phms.github.io/lastfm-ytmusic/.

Pages em repositório **privado** só existe em planos pagos do GitHub (Pro, Team, Enterprise). No plano gratuito o repositório precisa ser público. Não há nenhuma chave no código, então tornar público expõe só o código. Mesmo num repositório privado, o site do Pages em si fica acessível para quem tiver o endereço.

## Uso
1. Abra o app e preencha a **Configuração** (API key, shared secret, Client ID). Clique em **Salvar**.
2. **Entrar no Last.fm** e autorize. Ao voltar, o app mostra a última música.
3. **Entrar com Google** e autorize o acesso ao YouTube.
4. **Criar playlist com a música**. Aparece o link para abrir no YouTube Music.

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
