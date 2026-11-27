# Stremio Kick Live Add-on

Versão preparada para hospedagem no Beamup/Stremio.

## O que foi corrigido

- Corrigido `Router.use() requires a middleware function but got Object`.
- O `builder.getInterface()` agora passa por `getRouter()`.
- Rotas padrão do Stremio ficam disponíveis em `/manifest.json`, `/catalog/...`, `/meta/...` e `/stream/...`.
- O servidor usa `process.env.PORT` e `0.0.0.0`, compatível com Beamup.
- Catálogo e stream consultam os endpoints utilizados pelo site da Kick.
- Cache simples para reduzir chamadas.
- Health check em `/health`.

## GitHub Pages sem servidor

O projeto pode ser publicado como addon estático no GitHub Pages, sem Beamup,
Vercel, VPS ou proxy de vídeo.

```bash
npm run generate-static
```

O workflow [static-addon-pages.yml](.github/workflows/static-addon-pages.yml)
gera o catálogo a cada 10 minutos e publica em GitHub Pages.

Após ativar Pages no repositório como "GitHub Actions", o manifesto ficará em:

```text
https://marcosl84.github.io/stremio-kick-addon/manifest.json
```

Instale o CLI oficial:

```bash
npm install -g beamup-cli
```

Configure o servidor e faça o deploy a partir da raiz do projeto:

```bash
beamup config deployer.beamup.dev marcosl84
beamup init stremio-kick-addon
beamup deploy
```

O Beamup gera uma URL similar a:

```text
https://<slug>.beamup.dev/manifest.json
```

Alternativamente, após configurar o remote exibido pelo CLI:

```bash
git push beamup master
```

Não é necessário definir `PORT` manualmente. Beamup fornece essa variável automaticamente.

## Depois do deploy

Teste:

https://SEU-SERVICO.beamup.dev/health

e:

https://SEU-SERVICO.beamup.dev/manifest.json

Depois adicione no Stremio:

https://SEU-SERVICO.beamup.dev/manifest.json

## Observação

A obtenção do playback HLS depende dos endpoints públicos/website da Kick. A API oficial de desenvolvedor da Kick possui endpoints públicos, mas alguns recursos exigem OAuth. Se a Kick alterar os endpoints do player, o módulo `src/kickApi.js` precisará ser atualizado.
