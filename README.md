# Last.fm → YouTube Music

Prova de conceito: um app web que roda **só no navegador**. Ele lê a última música que você ouviu no Last.fm e cria uma playlist privada no YouTube Music com essa música.

Não há servidor nem banco de dados. A configuração (usuário e API key do Last.fm, Client ID do Google) fica só no `localStorage` do seu navegador, e o acesso ao Google é um token temporário que vive na aba aberta (cerca de 1 hora).

## Como funciona

1. **Last.fm**: chama `user.getRecentTracks` com seu usuário e sua API key (`limit=1`). Esse método é público, não precisa de login nem do *shared secret*.
2. **Google**: login com Google Identity Services (fluxo de token no navegador), escopo `youtube`.
3. **YouTube Music**: o YouTube Music não tem API pública. As playlists dele são playlists do YouTube, então o app usa a YouTube Data API v3: busca o vídeo (`search.list`), cria a playlist (`playlists.insert`, privada) e adiciona o vídeo (`playlistItems.insert`). A playlist aparece no YouTube Music.

### Por que não o login do Last.fm?

O login web do Last.fm (`auth.getSession`) exige assinar a chamada com o *shared secret* da sua conta de API. Num app só de navegador esse segredo ficaria exposto para quem abrir a página. Para ler o histórico basta a API key e o nome de usuário, então a prova de conceito usa só isso. Se no futuro for preciso escrever no Last.fm (scrobble, amar música), aí vale pensar num backend mínimo.

## Configuração (uma vez)

### 1. API key do Last.fm
1. Entre em https://www.last.fm/api/account/create
2. Preencha nome e descrição (o *callback URL* pode ficar em branco).
3. Copie a **API key**. O *shared secret* não é usado.

### 2. Client ID OAuth do Google
1. No [Google Cloud Console](https://console.cloud.google.com/), crie um projeto (ou use um existente).
2. **APIs e serviços → Biblioteca**: ative a **YouTube Data API v3**.
3. **APIs e serviços → Tela de consentimento OAuth** (Google Auth Platform): tipo **Externo**, preencha o básico, e em **Público / Usuários de teste** adicione o seu Gmail. Deixe o app em modo de teste.
4. **APIs e serviços → Credenciais → Criar credenciais → ID do cliente OAuth**, tipo **Aplicativo da Web**.
5. Em **Origens JavaScript autorizadas**, adicione o endereço onde você vai abrir o app, por exemplo:
   - `http://localhost:8000` (para rodar na sua máquina)
   - `https://phms.github.io` (se publicar no GitHub Pages)
6. Copie o **Client ID** (`....apps.googleusercontent.com`). Não há *client secret* no fluxo do navegador.

Observação: a cota diária padrão da YouTube Data API é de 10.000 unidades. Cada playlist criada aqui gasta cerca de 200 (busca 100 + playlist 50 + item 50).

## Como abrir

### Na sua máquina
```bash
git clone https://github.com/phms/lastfm-ytmusic.git
cd lastfm-ytmusic
python3 -m http.server 8000
```
Abra http://localhost:8000. Abrir o `index.html` direto do disco (`file://`) não funciona com o login do Google.

### No GitHub Pages
O GitHub Pages em repositório **privado** só funciona em planos pagos (Pro, Team, Enterprise). No plano gratuito é preciso tornar o repositório público. O código não tem nenhuma chave, então não há segredo exposto; o que fica público é só o código.

1. **Settings → Pages → Build and deployment**: *Deploy from a branch*, branch `main`, pasta `/ (root)`.
2. O endereço fica `https://phms.github.io/lastfm-ytmusic/`.
3. Adicione `https://phms.github.io` nas origens autorizadas do Client ID do Google.

## Uso
1. Preencha usuário do Last.fm, API key e Client ID e clique em **Salvar**.
2. **Buscar última música**.
3. **Entrar com Google** e autorize o acesso ao YouTube.
4. **Criar playlist com a música**. Aparece o link para abrir no YouTube Music.

O botão **Apagar dados deste navegador** limpa a configuração e revoga o token do Google.

## Próximos passos
- Definir a busca no Last.fm (ex.: top músicas da semana, período, tag).
- Adicionar várias músicas numa só playlist.
- Reaproveitar uma playlist existente em vez de criar uma nova a cada vez.
