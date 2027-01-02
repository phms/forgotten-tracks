# Forgotten Tracks

Gerador de playlists no YouTube Music com músicas que você não escuta faz muito tempo, a partir do seu histórico no ListenBrainz.

Um app web que roda **só no navegador**. Você entra com a sua conta do ListenBrainz, escolhe um período por mês e ano e o app mostra as músicas que você mais ouviu nesse período e pouco ou nada ouviu do fim do período até hoje (50 por padrão; a quantidade e as escutas recentes permitidas são ajustáveis). Depois você entra no Google e ele cria uma playlist privada no YouTube Music com elas.

Endereço (GitHub Pages): https://phms.github.io/forgotten-tracks/

Não há servidor nem banco de dados. Tudo fica no navegador de quem usa: no `localStorage`, o nome da conta do ListenBrainz, os vídeos do YouTube já achados e a playlist que parou no meio, se houver; no IndexedDB, o histórico lido, separado por conta. O acesso ao Google é um token temporário que vive na aba aberta (cerca de 1 hora).

## Como funciona

1. **Conta:** as escutas no ListenBrainz são públicas, então basta o nome da conta. O botão **Entrar com MusicBrainz** (OAuth2 com PKCE, escopo `profile`) só serve para descobrir esse nome sem digitar; sem ele, o app pede o usuário.
2. **Período (`period.js`, `rangeslider.js`):** uma barra com duas alças, início e fim, anda de mês em mês, do mês da primeira escuta até o mês atual. Tocar na trilha move a alça mais próxima; as alças não se cruzam e podem ficar no mesmo mês; no teclado, setas andam um mês e PageUp/PageDown um ano. Abaixo da barra, listas de mês e ano para o início e o fim fazem o mesmo e acompanham a barra nos dois sentidos; um mês fora do histórico vai para o mais próximo, e se o início passar do fim o outro lado acompanha. O início é o primeiro dia do mês escolhido (00:00) e o fim é o último dia do mês (23:59:59), ou agora se for o mês atual, sempre no fuso do navegador. Ao abrir, o período vai da primeira escuta até 12 meses atrás (ou até o meio do histórico, se ele tiver menos de 14 meses). A barra é feita com Pointer Events (sem dois `<input type=range>` sobrepostos, que não respondiam bem ao toque no Firefox para Android), com área de toque de 44 px em cada alça. A primeira escuta vem do campo `oldest_listen_ts` de `GET /1/user/{usuário}/listens`; se ele não vier, o app pede `min_ts=0&count=1`.
3. **Leitura do histórico (`listenbrainz.js`):** lê `GET /1/user/{usuário}/listens?max_ts=…&count=1000` do presente até o início do período, 1000 escutas por chamada, no máximo uma chamada por segundo (pedido da API), esperando quando recebe 429 ou quando `X-RateLimit-Remaining` acaba. A tela mostra quantas escutas já leu e até que data. Um histórico de 100 mil escutas leva perto de 2 minutos na primeira vez.
4. **Histórico guardado (`history.js`):** o que foi lido fica no IndexedDB do navegador, por conta do ListenBrainz, como um trecho contínuo de escutas lido por completo. Nas visitas seguintes o app só chama a API para:
   - as escutas novas desde a última visita;
   - o trecho que falta, se o período começar antes do que já foi lido.
   Uma leitura cancelada ou interrompida guarda só até onde foi lida de verdade (o app salva a cada 5 páginas), e a próxima continua dali.
   Quando uma chamada falha (erro de rede, 429 ou erro 5xx do ListenBrainz), o app espera e tenta de novo, com esperas de 2, 5, 10, 20 e 40 segundos, e mostra a espera na tela. Se a falha continua, pede páginas menores (1000, 250, 100 escutas). Se ainda assim não der, mostra o que houve e o botão **Continuar a leitura**.
   O app compara o total de escutas da conta (`GET /1/user/{usuário}/listen-count`) com o que está guardado. Se houver escutas antigas a mais (por exemplo, uma importação em andamento), ele avisa e usa o que já tem, sem reler sozinho, porque durante a importação isso releria tudo a cada análise. O botão **Reler tudo** apaga o guardado e lê de novo, quando você quiser incluir as importadas. Se o navegador não deixar guardar (janela anônima, sem espaço), o app segue funcionando com o histórico só na memória da aba. O botão **Apagar histórico guardado** limpa a conta atual.
5. **Seleção (`selection.js`):** conta as escutas de cada música dentro do período e as escutas recentes (do fim do período até hoje). Entram as músicas com no máximo o número de escutas recentes escolhido (padrão 0). Ordena por número de escutas no período e, no empate, pela escuta mais recente dentro dele. Fica com a quantidade escolhida (padrão 50, máximo 100); se houver menos, a tela avisa. Mudar esses dois campos refaz a lista sem ler o histórico de novo.
6. **Mesma música, grafias diferentes:** duas escutas contam como a mesma música quando têm o mesmo `recording_mbid` do MusicBrainz, ou quando artista e título batem depois de normalizar: sem acentos, minúsculas, sem pontuação, sem "The" no começo, "&" igual a "and", sem participações ("feat.", "ft.") e sem marcas de edição como "Remastered 2011", "Mono", "Radio Edit" ou "Deluxe". Versões "Live", "Acoustic" ou remixes continuam separados, porque costumam ser outra gravação. A lista mostra a grafia mais usada; quando uma música junta mais de uma, um ícone discreto na linha abre todas, com quantas escutas cada uma teve. Conta como grafia diferente só o artista ou o título como foram registrados (espaços sobrando não contam); álbum e identificador do MusicBrainz diferentes não contam.
7. **Playlist (`playlist.js`):** cria uma playlist privada "Forgotten Tracks: (início) a (fim)" e adiciona as músicas. O vídeo de cada música vem, nesta ordem: do endereço do YouTube que a própria escuta traz no ListenBrainz (`additional_info.origin_url`, quando foi ouvida no YouTube ou YouTube Music); dos vídeos já achados antes, guardados no navegador; e só então de uma busca (`search.list`). Músicas não encontradas são listadas na tela.

### Cota da YouTube Data API
Pela documentação atual do Google (mudança de 1º/6/2026), são dois limites por projeto, que zeram à meia-noite do Pacífico:
- **Unidades:** 10.000 por dia. Criar a playlist custa 50, cada música adicionada 50 e listar os itens de uma playlist 1 por página de 50.
- **Buscas (`search.list`):** limite próprio de 100 por dia.

Uma playlist de 50 músicas gasta cerca de 2.550 unidades e até 50 buscas: dá para **2 por dia** quando todas precisam de busca, e até 3 quando os vídeos já são conhecidos. A tela mostra o custo estimado antes de criar. Se a cota acabar no meio, o que entrou fica na playlist, a tela diz quantas faltam e o botão vira **Continuar a playlist**: no dia seguinte ele adiciona só as que faltam, na mesma playlist, sem repetir as que já estão lá. Para desistir dela e criar outra, use **Esquecer a playlist que parou**: ela continua no YouTube com o que já entrou.

## Testes
A seleção, a leitura paginada, o histórico guardado, os limites de mês e a montagem da playlist têm testes com dados de exemplo (Node 18 ou mais novo):
```bash
TZ=America/Sao_Paulo node --test tests/*.test.cjs
```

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

A cota diária é do projeto do Google, dividida entre todos que usam o app. Veja os custos em [Cota da YouTube Data API](#cota-da-youtube-data-api).

### 3. GitHub Pages
1. O repositório precisa ser público no plano gratuito do GitHub.
2. **Settings → Pages → Build and deployment**: *Deploy from a branch*, branch `main`, pasta `/ (root)`, **Save**.
3. Em um ou dois minutos o app fica em https://phms.github.io/forgotten-tracks/. Cada commit na `main` publica de novo.

## Uso
1. **Entrar com MusicBrainz** (ou digite o usuário do ListenBrainz).
2. Arraste as alças da barra, ou escolha o mês e o ano nas listas, e clique em **Encontrar músicas esquecidas**. Na primeira vez o app lê o histórico e mostra o progresso.
3. Ajuste a quantidade e as escutas recentes permitidas, se quiser, confira a lista, **Entre com Google** e clique em **Criar playlist com estas músicas**. Aparece o link para abrir no YouTube Music.

**Apagar dados deste navegador** limpa o usuário, a configuração local, todo o histórico guardado, os vídeos já achados e a playlist que parou no meio, e revoga o token do Google. As playlists já criadas continuam no YouTube.

## Modo demonstração
Abra https://phms.github.io/forgotten-tracks/?demo para testar a página com um histórico inventado, sem chamar o ListenBrainz.
Acrescente `&falha` para a primeira leitura cair no meio (testa o **Continuar a leitura**) e `&importa` para simular escutas antigas a mais (testa o aviso e o **Reler tudo**), a partir da segunda análise.

Só o ListenBrainz é simulado: se você entrar com o Google e criar a playlist, ela é criada de verdade e gasta cota. A demonstração também deixa o usuário `demo` salvo no navegador, se não houver outro; clique em **Sair** antes de usar a sua conta.

## Rodar na sua máquina
```bash
git clone https://github.com/phms/forgotten-tracks.git
cd forgotten-tracks
python3 -m http.server 8000
```
Abra http://localhost:8000. Abrir o `index.html` direto do disco (`file://`) não funciona com os logins.

## Arquivo com o histórico do Last.fm
O arquivo JSON com o histórico completo do Last.fm foi obtido em 01/01/2027 neste site: https://lastfm.ghan.nl/export/

O app não lê esse arquivo: as escutas vêm do ListenBrainz. O arquivo não está neste repositório.

## Próximos passos
- Reaproveitar uma playlist existente em vez de criar uma nova a cada vez.
