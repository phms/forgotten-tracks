# Forgotten Tracks

Gerador de playlists no YouTube Music com músicas que você não escuta faz muito tempo, a partir do seu histórico no ListenBrainz ou de um arquivo exportado do Last.fm.

Um app web que roda **só no navegador**. Você entra com a sua conta do ListenBrainz, escolhe um período por mês e ano e o app mostra as músicas que você mais ouviu nesse período e pouco ou nada ouviu do fim do período até hoje (50 por padrão; a quantidade e as escutas recentes permitidas são ajustáveis). Depois você entra no Google e ele cria uma playlist privada no YouTube Music com elas.

Quem tem o histórico do Last.fm em arquivo pode dispensar o ListenBrainz: um script em Python escolhe as músicas no computador, com as mesmas regras, e o app cria a playlist a partir da lista que ele grava. Veja [A partir do arquivo do Last.fm](#a-partir-do-arquivo-do-lastfm).

Endereço (GitHub Pages): https://phms.github.io/forgotten-tracks/

Não há servidor nem banco de dados. Tudo fica no navegador de quem usa: no `localStorage`, o nome da conta do ListenBrainz, o seu Client ID do Google, os vídeos do YouTube já conferidos ou escolhidos, a situação de cada música nas playlists e a playlist que parou no meio, se houver; no IndexedDB, o histórico lido, separado por conta. Uma lista aberta de um arquivo fica só na aba. O acesso ao Google é um token temporário que também vive na aba (cerca de 1 hora). Uma Content-Security-Policy só permite scripts do próprio site e do login do Google, e a página só conversa com o ListenBrainz, o MusicBrainz e as APIs do Google.

## Como funciona

1. **Conta:** as escutas no ListenBrainz são públicas, então basta o nome da conta. O botão **Entrar com MusicBrainz** (OAuth2 com PKCE, escopo `profile`) só serve para descobrir esse nome sem digitar; sem ele, o app pede o usuário. Hoje o site publicado está sem esse botão, porque o app OAuth do MusicBrainz não foi configurado.
2. **Período (`period.js`, `rangeslider.js`):** uma barra com duas alças, início e fim, anda de mês em mês, do mês da primeira escuta até o mês atual. Tocar na trilha move a alça mais próxima; as alças não se cruzam e podem ficar no mesmo mês; no teclado, setas andam um mês e PageUp/PageDown um ano. Abaixo da barra, listas de mês e ano para o início e o fim fazem o mesmo e acompanham a barra nos dois sentidos; um mês fora do histórico vai para o mais próximo, e se o início passar do fim o outro lado acompanha. O início é o primeiro dia do mês escolhido (00:00) e o fim é o último dia do mês (23:59:59), ou agora se for o mês atual, sempre no fuso do navegador. Ao abrir, o período vai da primeira escuta até 12 meses atrás (ou até o meio do histórico, se ele tiver menos de 14 meses). A barra é feita com Pointer Events (sem dois `<input type=range>` sobrepostos, que não respondiam bem ao toque no Firefox para Android), com área de toque de 44 px em cada alça. A primeira escuta vem do campo `oldest_listen_ts` de `GET /1/user/{usuário}/listens`; se ele não vier, o app pede `min_ts=0&count=1`.
3. **Leitura do histórico (`listenbrainz.js`):** lê `GET /1/user/{usuário}/listens?max_ts=…&count=1000` do presente até o início do período, 1000 escutas por chamada, no máximo uma chamada por segundo (pedido da API), esperando quando recebe 429 ou quando `X-RateLimit-Remaining` acaba. A tela mostra quantas escutas já leu e até que data. Um histórico de 100 mil escutas leva perto de 2 minutos na primeira vez.
4. **Histórico guardado (`history.js`):** o que foi lido fica no IndexedDB do navegador, por conta do ListenBrainz, como um trecho contínuo de escutas lido por completo. Nas visitas seguintes o app só chama a API para:
   - as escutas novas desde a última visita;
   - o trecho que falta, se o período começar antes do que já foi lido.

   Uma leitura cancelada ou interrompida guarda só até onde foi lida de verdade (o app salva a cada 5 páginas), e a próxima continua dali.

   Quando uma chamada falha (erro de rede, 429 ou erro 5xx do ListenBrainz), o app espera e tenta de novo, com esperas de 2, 5, 10, 20 e 40 segundos, e mostra a espera na tela. Se a falha continua, pede páginas menores (1000, 250, 100 escutas). Se ainda assim não der, mostra o que houve e o botão **Continuar a leitura**.

   O app compara o total de escutas da conta (`GET /1/user/{usuário}/listen-count`) com o que está guardado. Se houver escutas antigas a mais (por exemplo, uma importação em andamento), ele avisa e usa o que já tem, sem reler sozinho, porque durante a importação isso releria tudo a cada análise. O botão **Reler tudo** apaga o guardado e lê de novo, quando você quiser incluir as importadas. Se o navegador não deixar guardar (janela anônima, sem espaço), o app segue funcionando com o histórico só na memória da aba. O botão **Apagar histórico guardado** limpa a conta atual.
5. **Seleção (`selection.js`):** conta as escutas de cada música dentro do período e as escutas recentes (do fim do período até hoje). Entram as músicas com no máximo o número de escutas recentes escolhido (padrão 0). Ordena por número de escutas no período e, no empate, pela escuta mais recente dentro dele. Fica com a quantidade escolhida (padrão 50, máximo 100); se houver menos, a tela avisa. Mudar esses dois campos refaz a lista sem ler o histórico de novo.
6. **Mesma música, grafias diferentes:** duas escutas contam como a mesma música quando têm o mesmo `recording_mbid` do MusicBrainz, ou quando artista e título batem depois de normalizar:
   - **Escrita:** sem acentos, minúsculas, sem pontuação, sem "The" no começo, "&" igual a "and" e sem participações ("feat.", "ft.").
   - **Edições:** marcas como "Remastered 2011", "Mono", "Radio Edit" ou "Deluxe" não contam.
   - **Ao vivo:** conta como a mesma música quando a marca vem entre parênteses, entre colchetes ou depois de um traço: "(Live)", "[Ao Vivo]", "- Live at Wembley", "(Live 1985)", "- Live Version". Sem um desses separadores ("Song Live"), no nome da música ("Live and Let Die", "Live Forever") ou no do artista, "Live" não é marca.
   - **Acústicas e remixes:** continuam separados. Uma acústica ao vivo se junta à acústica.
   - **Outros alfabetos:** nomes em cirílico, grego, árabe, japonês, coreano etc. entram inteiros na comparação. Um nome com uma parte em cada alfabeto, como "Кино (Kino)", não se junta com "Kino".
   - **Só símbolos:** nomes como "÷" e "!!!" são comparados como estão.

   A lista mostra a grafia mais usada no período. Quando uma música junta mais de uma, um ícone discreto na linha abre todas, com quantas escutas cada uma teve. Conta como grafia diferente só o artista ou o título como foram registrados: espaços sobrando, álbum e identificador do MusicBrainz não contam.
7. **Playlist (`playlist.js`):** cria uma playlist privada "Forgotten Tracks: (início) a (fim)" e adiciona as músicas, ou adiciona numa playlist sua que já existe.
   - **Onde adicionar:** escreva no campo o nome exato de uma playlist da sua conta, ou deixe vazio para criar uma nova. Se não houver nenhuma com esse nome, o app avisa, sugere as parecidas e não altera nada. Se houver mais de uma, você diz qual. O que já está na playlist não entra de novo.
   - **De onde vem o vídeo:** do endereço do YouTube que a própria escuta traz no ListenBrainz (`additional_info.origin_url`); dos vídeos já conferidos antes, guardados no navegador; e só então de uma busca (`search.list`), pela grafia mais usada no período. Todos passam pela [conferência](#conferência-dos-vídeos).
   - **Situação de cada música:** na lista, cada música mostra se está na playlist, se falta adicionar, se espera a sua escolha, se não foi achada ou se parece ter outro vídeo no lugar. Um resumo no topo dá os totais. Isso fica guardado no navegador e aparece de novo quando a mesma lista é aberta ou o mesmo período é analisado.
   - **Falhas passageiras:** quando o YouTube recebe alterações muito seguidas na mesma playlist, às vezes responde 409 ("The operation was aborted"), e a mesma chamada passa segundos depois. O app deixa pelo menos 1 segundo entre uma alteração e outra e, em erros passageiros (409, 429, 5xx ou falta de resposta), tenta de novo até 5 vezes, com esperas de 3, 6, 12, 25 e 45 segundos. Antes de repetir, confere se a música já entrou, para não pôr duas vezes.
   - **Progresso guardado:** o que falta é salvo no navegador a cada música. Se a cota acabar, a internet cair, o login do Google vencer, o YouTube recusar ou a página for fechada, o botão **Continuar a playlist** segue na mesma playlist, sem repetir as que já estão lá e sem precisar abrir a lista ou refazer a análise.
   - **Playlist já começada:** antes de criar, o app procura na sua conta uma playlist com o mesmo nome e com a assinatura dele na descrição ("Criada pelo Forgotten Tracks."). Se achar, mostra quando foi criada, quantas músicas tem e quantas são da lista atual, e você escolhe entre **Continuar nesta** e **Criar outra playlist**.

### Conferência dos vídeos
O primeiro resultado de uma busca nem sempre é a música certa. Por isso cada busca traz até 50 resultados (custa o mesmo que trazer um), e o app compara o título, o canal e a duração de cada um com o artista, o título e a versão que você ouviu (`matcher.js`, `videos.js`):

| Resultado | Quando |
|---|---|
| **Entra sozinho** | O artista é o do canal ("Artista - Topic" ou oficial) ou aparece no título do vídeo, o título é o mesmo e a versão também. Diferenças de acento, pontuação, "remaster", "official video" e afins não contam. Se só o subtítulo difere, entra se for do canal do artista e não houver outra parecida nos resultados. |
| **Você escolhe** | Outra versão (ao vivo, acústica, remix, demo...), subtítulo diferente, título parecido mas não igual, mais de uma música no vídeo, artista que não aparece com clareza, "cover" no título, duração estranha (menos de 45 s ou mais de 20 min) ou nome genérico ("Intro", "Allegro"). Se nada parecido aparecer, até 3 músicas do próprio artista, porque a música pode ter outro nome lá. |
| **Recusado** | Outro título, outro artista, cover feito por outra pessoa, karaokê, aula, álbum inteiro ou outra parte ("Part II"). |

Na dúvida, a música não entra: a lista mostra as opções, com link para ouvir e o motivo, e **Usar este** guarda a sua escolha. Depois o botão principal adiciona as que faltam. Os vídeos guardados por versões antigas, sem conferência, são conferidos em lotes de 50 (1 unidade por lote) antes de serem usados.

**Conferir a playlist** lê a playlist pronta e a compara com a lista. Funciona com a playlist desta lista ou com qualquer outra da sua conta, mesmo feita fora do app, pelo nome no campo. Roda sozinha quando uma playlist termina. Ela mostra as certas, as duvidosas para você confirmar, as que parecem ter o vídeo errado e as que faltam. Só lê: a troca acontece quando você clica em **Trocar os marcados**, e primeiro entra a música certa, depois sai o vídeo errado. Se a certa não for achada ou ficar em dúvida, nada é removido.

A conferência lê o que o YouTube informa (título, canal e duração), não o som: um vídeo com o título certo e o áudio errado passa.

### Cota da YouTube Data API
Pela documentação atual do Google (mudança de 1º/6/2026), são dois limites por projeto, que zeram à meia-noite do Pacífico:
- **Unidades:** 10.000 por dia. Criar a playlist custa 50, cada música adicionada ou removida 50; listar playlists, os itens de uma ou os dados de vídeos, 1 por página de 50.
- **Buscas (`search.list`):** limite próprio de 100 por dia.

Uma playlist de 50 músicas gasta cerca de 2.600 unidades e até 50 buscas: dá para **2 por dia** quando todas precisam de busca, e até 3 quando os vídeos já são conhecidos. Uma de 100 gasta cerca de 5.150 unidades e pode usar sozinha todas as buscas do dia. A tela mostra o custo estimado antes de criar. Se a cota acabar no meio, o que entrou fica na playlist, a tela diz quantas faltam e, no dia seguinte, **Continuar a playlist** adiciona só essas. Para desistir dela e criar outra, use **Esquecer a playlist que parou**: ela continua no YouTube com o que já entrou.

## Testes
A seleção, a leitura paginada, o histórico guardado, os limites de mês, a montagem da playlist, a conferência dos vídeos, a conferência do Client ID, a lista aberta e o script em Python têm testes com dados inventados (Node 18 ou mais novo; os do script também precisam do `python3` e são pulados sem ele):
```bash
TZ=America/Sao_Paulo node --test tests/*.test.cjs
```

## Client ID do Google (cada pessoa usa o seu)
O site não traz nenhum Client ID do Google. Quem quiser criar playlists cria o próprio, gratuito, e cola no passo 2 da página. Ele fica só no `localStorage` daquele navegador; em outro navegador ou no celular, é preciso colar de novo. Os botões **Trocar** e **Remover** mudam ou apagam o ID salvo. Sem ele, dá para analisar o histórico, mas não criar a playlist.

O guia também está na página, em **Como criar o seu Client ID**:
1. **Projeto:** [crie um projeto](https://console.cloud.google.com/projectcreate) no Google Cloud (ou use um existente).
2. **API do YouTube:** ative a [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com).
3. **Tela de consentimento:** no [Google Auth Platform](https://console.cloud.google.com/auth/overview), comece a configuração, preencha o nome e o email e escolha o público **Externo**.
4. **Usuário de teste:** em [Público-alvo](https://console.cloud.google.com/auth/audience), adicione o próprio Gmail em **Usuários de teste**.
5. **Client ID:** em [Clientes](https://console.cloud.google.com/auth/clients), crie um cliente do tipo **Aplicativo da Web** com a **origem JavaScript autorizada** `https://phms.github.io` (e `http://localhost:8000` para testar local). Copie o **ID do cliente** (`....apps.googleusercontent.com`) e cole na página.

A chave secreta (*client secret*) que o Google mostra junto não é usada no fluxo do navegador. Em modo de teste, só os usuários de teste conseguem entrar, o Google avisa que o app não foi verificado e cada autorização vence em 7 dias.

A cota diária é do projeto de cada pessoa. Veja os custos em [Cota da YouTube Data API](#cota-da-youtube-data-api).

## Configuração do site (uma vez, feita pelo dono do app)

### 1. App OAuth do MusicBrainz (opcional, para o botão "Entrar com MusicBrainz")
Os dois valores vão em `config.js`. Nenhum deles é segredo.
1. Entre em https://musicbrainz.org/account/applications e registre um app novo.
2. Tipo: aplicação pública (web app que roda no navegador).
3. **Callback URI:** `https://phms.github.io/forgotten-tracks/` (e `http://localhost:8000/` se quiser testar local).
4. Copie o **Client ID** para `musicbrainzClientId` e o **Client Secret** para `musicbrainzClientSecret`. Para apps públicos, a documentação do MusicBrainz diz que esse "secret" não é tratado como segredo e pode ficar no código.

Sem isso, o app funciona do mesmo jeito pedindo o nome de usuário do ListenBrainz.

### 2. GitHub Pages
1. O repositório precisa ser público no plano gratuito do GitHub.
2. **Settings → Pages → Build and deployment**: *Deploy from a branch*, branch `main`, pasta `/ (root)`, **Save**.
3. Em um ou dois minutos o app fica em https://phms.github.io/forgotten-tracks/. Cada commit na `main` publica de novo.

## Uso
Com o histórico no ListenBrainz (com o arquivo do Last.fm, siga [este passo a passo](#a-partir-do-arquivo-do-lastfm)):
1. Digite o usuário do ListenBrainz e clique em **Usar este usuário** (ou **Entrar com MusicBrainz**, se o botão aparecer).
2. Cole o seu Client ID do Google (só na primeira vez em cada navegador).
3. Arraste as alças da barra, ou escolha o mês e o ano nas listas, e clique em **Encontrar músicas esquecidas**. Na primeira vez o app lê o histórico e mostra o progresso.
4. Ajuste a quantidade e as escutas recentes permitidas, se quiser, confira a lista, **Entre com Google**, escreva o nome de uma playlist sua se quiser adicionar nela, e clique em **Criar playlist com estas músicas** ou **Adicionar à playlist**. Aparece o link para abrir no YouTube Music.

**Apagar dados deste navegador** limpa o usuário, o Client ID do Google, todo o histórico guardado, os vídeos já conferidos, a situação das músicas e a playlist que parou no meio, e revoga o token do Google. As playlists já criadas continuam no YouTube.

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

## A partir do arquivo do Last.fm
O `forgotten_tracks.py` lê o histórico exportado do Last.fm, escolhe as músicas com as mesmas regras do app e grava uma lista pequena. O app abre essa lista e cria a playlist. O histórico fica no seu computador: o script não acessa a internet, e o app só recebe a lista. Não precisa instalar nada além do Python 3.8 ou mais novo.

1. Na pasta do projeto, rode o script com o arquivo do histórico:
   ```bash
   python3 forgotten_tracks.py historico.json --inicio 2012-01 --fim 2015-12
   ```
   Para somar um arquivo incremental, passe os dois. Uma escuta que está nos dois (mesma data, artista e música) conta uma vez só:
   ```bash
   python3 forgotten_tracks.py historico.json incremental.json --inicio 2012-01 --fim 2015-12
   ```
2. O script mostra as músicas escolhidas e grava, na pasta atual, um arquivo como `forgotten-tracks-2012-01_2015-12.json`.
3. Abra o [app](https://phms.github.io/forgotten-tracks/) e, no passo 1, escolha esse arquivo em **Ou abra uma lista pronta**. Não é preciso entrar no ListenBrainz.
4. Confira a lista, cole o seu Client ID no passo 2 da página, se ainda não colou, **Entre com Google** e clique em **Criar playlist com estas músicas**. A estimativa de cota, os vídeos já achados e o **Continuar a playlist** funcionam como no uso normal. **Fechar a lista** volta ao ListenBrainz.

| Opção | O que faz | Padrão |
|---|---|---|
| `--inicio AAAA-MM` | primeiro mês do período | mês da primeira escuta |
| `--fim AAAA-MM` | último mês do período, inteiro | 12 meses atrás, como no app |
| `--quantidade N` | músicas na playlist, de 1 a 100 | 50 |
| `--recentes N` | escutas permitidas depois do fim do período | 0 |
| `--saida arquivo.json` | onde gravar a lista; se o arquivo já existir, só é substituído se for uma lista do script | `forgotten-tracks-INICIO_FIM.json` |

- **Formatos:** uma lista de páginas em que cada página é uma lista de faixas, ou um objeto com `track`. Dá para misturar os dois. A faixa "tocando agora", que vem sem data, é ignorada.
- **Até quando vale:** as escutas recentes vão só até a última escuta do arquivo. Para incluir as de agora, junte um incremental.
- **Mesmas regras:** os meses seguem o fuso do computador. A junção de grafias é a do app, com o `mbid` da faixa no Last.fm no lugar do `recording_mbid` do ListenBrainz; como esses identificadores vêm de fontes diferentes, uma ou outra grafia pode ser juntada num e não no outro.
- **Vídeos:** o Last.fm não informa o vídeo do YouTube, então cada música ainda não procurada neste navegador gasta uma busca.
- **Tamanho:** num histórico inventado de 256 mil escutas (188 MB), levou cerca de 3 segundos e 100 MB de memória.

### De onde vem o arquivo
O arquivo JSON com o histórico completo do Last.fm foi obtido em 01/01/2027 neste site: https://lastfm.ghan.nl/export/

Para extração incremental de um período específico, usar https://mainstream.ghan.nl/export.html

O app não abre esses arquivos direto, só a lista gravada pelo script. Eles não estão neste repositório, e o `.gitignore` deixa de fora todo `.json`, para que um histórico ou uma lista não suba por engano.
