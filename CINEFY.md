# Cinefy integrado ao add-on Kick/Twitch

O Cinefy roda dentro do mesmo Cloudflare Worker do add-on Kick
(`worker/index.mjs`). Não é preciso servidor novo nem outro add-on instalado
no Stremio: o manifesto servido pelo Worker já inclui o catálogo
**Cinefy - Ao Vivo** (`cinefy_live`) e os prefixos `cinefy_` / `cinefy_video_`.

## Login automático (e-mail e senha)

Ao ser acionado (catálogo, meta ou stream do Cinefy), o Worker:

1. Usa a sessão guardada em memória do isolate, se ainda estiver válida
   (validação em `GET /v2/auth/@me`, reaproveitada por 5 minutos).
2. Se não houver sessão ou a validação retornar 401/403, faz **um** login
   automático com `POST https://api.cinefy.gg/v2/auth/login` e JSON
   `{email, password}`, extrai o token da resposta (cookie `token` no
   `Set-Cookie` ou campo JSON `token`/`accessToken`/`access_token`) e guarda
   a sessão só em memória, com timestamp.
3. Se o login falhar, entra em cooldown de 5 minutos antes de tentar de novo
   (para não travar a conta) e o Cinefy degrada para catálogo/stream vazios,
   sem afetar Kick/Twitch.

As credenciais nunca ficam no código nem no repositório: são lidas somente
dos segredos do Worker. Como a conta foi criada com Google, é preciso ter uma
senha definida em **Cinefy > Configuração > Segurança > Alterar senha** para o
login automático funcionar.

> Ressalva: o endpoint `POST /v2/auth/login` é **inferido** (a autenticação
> vive sob `/v2/auth/`, como no callback do Google) e ainda não foi
> confirmado contra a API real. Ele será confirmado no primeiro teste com os
> segredos cadastrados, pelo `/health` abaixo. Se o login falhar, o desenho
> continua válido e basta ajustar o endpoint/formato.

## Cadastrar os segredos na Cloudflare

1. Acesse o painel da Cloudflare e abra **Workers & Pages**.
2. Abra o Worker do add-on (o mesmo que serve o manifesto `workers.dev`
   instalado no Stremio).
3. Vá em **Settings** > **Variables and Secrets**.
4. Clique em **Add**, tipo **Secret**, e cadastre:
   - `CINEFY_EMAIL` — e-mail da conta Cinefy;
   - `CINEFY_PASSWORD` — a senha definida em Configuração > Segurança;
   - `CINEFY_TOKEN` — **opcional**, token de sessão manual como fallback
     (sem a palavra `Bearer` na frente). Se presente, ele é tentado antes do
     login automático.
5. Salve e faça o deploy quando o painel pedir.

Não envie e-mail/senha/token por chat, e-mail ou commit.

## Testar

Troque `<seu-worker>` pelo endereço `workers.dev` do add-on:

```text
https://<seu-worker>.workers.dev/health
```

Resposta esperada com segredos cadastrados e sessão válida:

```json
{"status":"ok","addon":"Stremio Kick Add-on","cinefy":{"configured":true,"session_valid":true}}
```

- `configured:false` — nenhum segredo cadastrado (nem e-mail+senha, nem token).
- `session_valid:false` — configurado, mas a sessão não validou e o login
  automático falhou (senha errada, endpoint inferido incorreto ou cooldown).
- `session_valid:null` — não configurado, ou não deu para confirmar
  (falha de rede/erro 5xx da API).

O `/health` nunca expõe token nem senha. Note que ele próprio pode disparar
o login automático, então é o teste certo para confirmar o endpoint.

Catálogo do Cinefy (canais assinados aparecem primeiro):

```text
https://<seu-worker>.workers.dev/catalog/live/cinefy_live.json
https://<seu-worker>.workers.dev/catalog/live/cinefy_live/search=termo.json
```

Stream de um item do catálogo (use o `id` retornado, por exemplo
`cinefy_video_123` ou `cinefy_456`):

```text
https://<seu-worker>.workers.dev/stream/movie/cinefy_video_123.json
https://<seu-worker>.workers.dev/stream/live/cinefy_456.json
```

Catálogo vazio ou `{"streams":[]}` geralmente significa: segredos ausentes,
login falhando/cooldown, sem assinatura ativa, canal offline ou mudança nos
endpoints da API do Cinefy.

## Limitações

- O playback depende de sessão válida (login automático ou token manual) e
  dos endpoints atuais da API do Cinefy (`api.cinefy.gg`); se a plataforma
  mudar a API, as rotas do Cinefy podem voltar vazias até o código ser
  ajustado. O endpoint de login, em especial, ainda é inferido (ver acima).
- A sessão em memória vive só no isolate: quando ele recicla, o Worker faz
  login de novo na próxima chamada — é o comportamento esperado.
- O Worker não retransmite vídeo: ele só resolve a URL de reprodução (HLS)
  e entrega ao Stremio, igual ao que já faz com a Kick.
- As respostas do Cinefy têm cache curto (30s) e `Cache-Control: no-store`
  para não servir link de reprodução vencido.


## Navegação: tipo único "Cinefy" com filtro por canal

Desde 31/12/2026 o Cinefy usa um **tipo único fixo** no manifesto, em
vez de um Tipo por canal (`Cinefy - Coringa` etc. — o Stremio guarda
Tipos/catálogos na instalação, então canal novo só aparecia
reinstalando). Catálogos fixos, iguais com qualquer quantidade de
canais:

- **Canais** (`cinefy_canais`): um card por canal seguido/assinado,
  montado na hora; o card traz links de descoberta para
  Todos/Séries/Filmes/Outros já filtrados por aquele canal.
- **Todos** (`cinefy_vods`), **Séries** (`cinefy_series`),
  **Filmes** (`cinefy_filmes`) e **Outros** (`cinefy_outros`): filtro
  de gênero (`extra genre`) com os nomes dos canais como opções.
  Sem filtro, Todos mistura os canais por recência, com série
  deduplicada em card (temporadas/episódios como antes).

Canal novo seguido aparece sozinho em **Canais** e no conteúdo após o
rebuild do cache (10 min), sem reinstalar. Ressalva: as opções do menu
de gênero vêm do manifesto, então o nome de um canal seguido depois da
instalação só entra no menu suspenso numa reinstalação — pelo card em
**Canais** ele é alcançável sem reinstalar, e o endpoint de gênero
aceita qualquer canal.

**Reverter** para o desenho anterior (um Tipo por canal, com sublistas
no manifesto): trocar `CINEFY_TIPO_POR_CANAL` para `true` em
`worker/index.mjs` (ou cadastrar a variável de mesmo nome no Worker),
publicar e reinstalar o add-on uma vez. O código antigo continua
inteiro e as rotas antigas (`/catalog/Cinefy - <canal>/...`) respondem
nos dois desenhos, para instalações em cache não quebrarem.
