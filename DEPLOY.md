# Deploy

## Cloudflare Workers conectado ao GitHub

Esta é a opção dinâmica para renovar os links HLS da Kick quando o Stremio pede
um stream. O Worker responde ao manifesto, encaminha catálogos e metadados para
o GitHub Pages e resolve os streams Kick sem retransmitir o vídeo.

1. No Cloudflare, abra **Workers & Pages** > **Create application** > **GitHub**.
2. Autorize o acesso e selecione `marcosl84/stremio-kick-addon`, branch `main`.
3. Use o nome `stremio-kick-addon`, igual ao campo `name` em `wrangler.toml`.
4. Defina `npm run deploy:worker` como comando de deploy.
5. Salve e faça o deploy; depois habilite `workers.dev` nas configurações do Worker.
6. Instale no Stremio o manifesto no endereço exibido pelo Cloudflare:

   ```text
   https://<subdominio-da-conta>.workers.dev/manifest.json
   ```

Os próximos pushes na branch conectada são publicados pelo Cloudflare Workers
Builds. Não é necessário adicionar token do Cloudflare ao GitHub.

## Verificação

Abra `/health` no domínio `workers.dev`; a resposta deve conter `"status":"ok"`.
Para um canal ao vivo, `/stream/live/kick_<slug>.json` deve retornar streams e
`Cache-Control: no-store`. Um canal offline retorna `"streams":[]`.

## Catálogos do GitHub Pages

O workflow [.github/workflows/static-addon-pages.yml](.github/workflows/static-addon-pages.yml)
continua publicando catálogos, busca e metadados no GitHub Pages a cada cinco
minutos. Use o endereço `github.io` apenas para esses arquivos estáticos; o
manifesto instalado no Stremio deve apontar para o Worker para que a Kick
forneça um link de reprodução novo a cada solicitação. O Worker também contorna
o cache de dez minutos do GitHub Pages ao buscar os catálogos e entrega essas
respostas sem cache.

Consulte [README.md](./README.md) para desenvolvimento local e limites do plano
gratuito.
