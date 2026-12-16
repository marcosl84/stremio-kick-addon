# Stremio Kick Add-on

Addon Stremio para lives brasileiras da Kick e Twitch.

## Deploy dinâmico gratuito

O Worker da Cloudflare renova o link assinado da Kick quando o Stremio solicita
um stream. Catálogos e metadados continuam hospedados estaticamente no GitHub
Pages; o Worker não retransmite vídeo.

1. Abra **Workers & Pages** no painel Cloudflare e escolha **Create application**.
2. Selecione **GitHub**, conecte este repositório e a branch `main`.
3. Configure o nome do Worker como `stremio-kick-addon`, igual ao `name` em
   [wrangler.toml](./wrangler.toml).
4. Configure o comando de deploy como `npm run deploy:worker` e faça o deploy.
5. Ative `workers.dev` nas configurações do Worker.

Depois, use o endereço `workers.dev` fornecido no painel:

```text
https://<nome-da-conta>.workers.dev/manifest.json
```

Esse é o manifesto a instalar no Stremio. O endereço `github.io` continua sendo
usado internamente para catálogos e metadados.

Para verificar o serviço, abra `/health` no endereço do Worker. Uma solicitação
de stream Kick, por exemplo `/stream/live/kick_brkk.json`, busca um token novo e
responde `Cache-Control: no-store`; canais offline retornam uma lista vazia.
As qualidades disponíveis são detectadas da playlist HLS atual.

## Desenvolvimento local

```bash
npm install
npm test
npm run dev:worker
```

O Worker usa `wrangler.toml` e não precisa de segredos ou variáveis de ambiente.
O plano gratuito da Cloudflare tem cotas de uso; consulte a [página de preços do
Workers](https://developers.cloudflare.com/workers/platform/pricing/).

## Catálogos estáticos

O GitHub Actions publica catálogos, busca e metadados no GitHub Pages:

```text
https://marcosl84.github.io/stremio-kick-addon/manifest.json
```

O catálogo combina descoberta de lives em português na Kick, resultados
portugueses marcados na Twitch e canais brasileiros conhecidos. A atualização
é agendada a cada cinco minutos; o tempo efetivo também depende da fila do
GitHub Actions. Instale o manifesto `workers.dev` para evitar que o cache de
dez minutos do GitHub Pages atrase a exibição; o Worker solicita os arquivos
com cache-busting e os entrega sem cache.

Esse manifesto estático pode ser usado como alternativa, mas os links de
reprodução da Kick expiram. Para streams Kick, instale o manifesto `workers.dev`
acima.
