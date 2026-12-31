// Mock local: node test/mock.test.mjs (sem rede, sem credenciais reais)
import { handleRequest } from "../worker/index.mjs";
import assert from "node:assert";

const env = { CINEFY_TOKEN: "token-de-teste" };
const creator = { id: "11111111-1111-4111-8111-111111111111", slug: "coringa", username: "coringa", displayName: "Coringa", avatar: "avatar.png", banner: "banner.png" };
// Criador extra (Global): displayName minúsculo na API, como o real.
const gabe = { id: "22222222-2222-4222-8222-222222222222", slug: "gabepeixe", username: "gabepeixe", displayName: "gabepeixe", avatar: "gabe-avatar.png", banner: "gabe-banner.png" };
const marcelo = { id: "33333333-3333-4333-8333-333333333333", slug: "marcelocinema", username: "marcelocinema", displayName: "Marcelo CINEMA", avatar: "marcelo-avatar.png", banner: "marcelo-banner.png" };
// Títulos reais do Marcelo CINEMA: Ben 10 clássico/Força/Supremacia
// com T<temporada> EP<faixa>, anime T/EP e filme sem marcador.
const marceloVideos = [
  { id: "b1", title: "BEN 10 T1 EP 01-04", thumbnail: "b1.png", publishedAt: "2026-01-01T00:00:00Z", tags: ["cinema", "react"] },
  { id: "b2", title: "BEN 10 T2 EP 01-04", thumbnail: "b2.png", publishedAt: "2026-01-02T00:00:00Z", tags: ["cinema", "react"] },
  { id: "b3", title: "BEN 10: FORÇA ALIENÍGENA T1 EP01-04", thumbnail: "b3.png", publishedAt: "2026-01-03T00:00:00Z", tags: ["cinema", "react"] },
  { id: "b4", title: "BEN 10: FORÇA ALIENÍGENA T2 EP01-04", thumbnail: "b4.png", publishedAt: "2026-01-04T00:00:00Z", tags: ["cinema", "react"] },
  { id: "b5", title: "BEN 10: SUPREMACIA ALIENÍGENA T1 EP1-4", thumbnail: "b5.png", publishedAt: "2026-01-05T00:00:00Z", tags: ["cinema", "react"] },
  { id: "b6", title: "BEN 10: SUPREMACIA ALIENÍGENA T2 EP01-04", thumbnail: "b6.png", publishedAt: "2026-01-06T00:00:00Z", tags: ["cinema", "react"] },
  { id: "mp1", title: "MOB PSYCHO 100 T1 EP01-02", thumbnail: "mp1.png", publishedAt: "2026-01-07T00:00:00Z", tags: ["cinema", "react"] },
  { id: "mp2", title: "MOB PSYCHO 100 T2 EP12-13", thumbnail: "mp2.png", publishedAt: "2026-01-08T00:00:00Z", tags: ["cinema", "react"] },
  { id: "gg1", title: "GUARDIÕES DA GALÁXIA VOL. 2", thumbnail: "gg1.png", publishedAt: "2026-01-09T00:00:00Z", tags: ["cinema", "react"] },
  { id: "gg2", title: "GUARDIÕES DA GALÁXIA VOL.3", thumbnail: "gg2.png", publishedAt: "2026-01-10T00:00:00Z", tags: ["cinema", "react"] },
  { id: "tl1", title: "TIERLIST ALIENS BEN 10 CLÁSSICO", thumbnail: "tl.png", publishedAt: "2026-01-11T00:00:00Z", tags: ["cinema", "react"] }
];
const gabeVideos = [
  { id: "g1", title: "GTA VI │ Parte 1", thumbnail: "ga.png", publishedAt: "2026-03-05T00:00:00Z" },
  { id: "g2", title: "GTA VI │ Parte 2", thumbnail: "gb.png", publishedAt: "2026-03-06T00:00:00Z" },
  { id: "g3", title: "O HOMEM NAS TREVAS - FILME", thumbnail: "gc.png", publishedAt: "2026-03-07T00:00:00Z" },
  { id: "g4", title: "HARRY POTTER E A PEDRA FILOSOFAL - FILME", thumbnail: "gd.png", publishedAt: "2026-03-08T00:00:00Z" },
  { id: "g5", title: "FILME: CIRCULO DE FOGO", thumbnail: "ge.png", publishedAt: "2026-03-09T00:00:00Z" },
  { id: "g6", title: "ACHAMOS UM PÉ GRANDE! - GTA VI", thumbnail: "gf.png", publishedAt: "2026-03-10T00:00:00Z" },
  { id: "g7", title: "Nanatsu no Taizai │ Temporada 1 Ep 1", thumbnail: "gg.png", publishedAt: "2026-03-11T00:00:00Z" },
  // Títulos reais do gabepeixe: série com hífen/temporada, jogo,
  // franquia de filmes e avulso. Tags genéricas ("react"/"games")
  // e catalogTitle esparso NÃO podem fragmentar a série do título.
  { id: "m1", title: "O MENTALISTA - 1 TEMPORADA EPISÓDIO 1", thumbnail: "m1.png", publishedAt: "2026-03-12T00:00:00Z", tags: ["react"], catalogTitle: { id: "ct1", kind: "series", name: "The Mentalist" } },
  { id: "m2", title: "O MENTALISTA - 1 TEMPORADA EPISÓDIO 2", thumbnail: "m2.png", publishedAt: "2026-03-13T00:00:00Z", tags: [] },
  { id: "m3", title: "O MENTALISTA - 2 TEMPORADA EPISÓDIO 17", thumbnail: "m3.png", publishedAt: "2026-03-14T00:00:00Z", tags: [] },
  { id: "c1", title: "CÃES DE CAÇA EPISÓDIO 1 - GABEPEIXE", thumbnail: "c1.png", publishedAt: "2026-03-15T00:00:00Z" },
  { id: "c2", title: "CÃES DE CAÇA EPISÓDIO 1 SEASON 2 - GABEPEIXE", thumbnail: "c2.png", publishedAt: "2026-03-16T00:00:00Z" },
  { id: "a1", title: "ARKANIS EPISODIO 1 - MINECRAFT", thumbnail: "a1.png", publishedAt: "2026-03-17T00:00:00Z", tags: ["games"] },
  { id: "a2", title: "ARKANIS EPISODIO 62 FINAL - MINECRAFT", thumbnail: "a2.png", publishedAt: "2026-03-18T00:00:00Z" },
  { id: "a3", title: "ARKANIS PRELÚDIO SEASON 2 EPISODIO 1 - MINECRAFT", thumbnail: "a3.png", publishedAt: "2026-03-19T00:00:00Z" },
  { id: "a4", title: "ARKANIS SEASON 2 EPISODIO 11 - MINECRAFT", thumbnail: "a4.png", publishedAt: "2026-03-20T00:00:00Z" },
  { id: "q1", title: "GABEPEIXE NO QSMP2 - EPISÓDIO 28 - PARTE 1", thumbnail: "q1.png", publishedAt: "2026-03-21T00:00:00Z" },
  { id: "q2", title: "GABEPEIXE NO QSMP2 - EPISÓDIO 28 - PARTE 2", thumbnail: "q2.png", publishedAt: "2026-03-22T00:00:00Z" },
  { id: "h1", title: "HOMEM ARANHA 1 - FILME", thumbnail: "h1.png", publishedAt: "2026-03-23T00:00:00Z" },
  { id: "h2", title: "ESPETACULAR HOMEM ARANHA - FILME", thumbnail: "h2.png", publishedAt: "2026-03-24T00:00:00Z" },
  { id: "h3", title: "HOMEM ARANHA: ATRAVÉS DO ARANHAVERSO - FILME", thumbnail: "h3.png", publishedAt: "2026-03-25T00:00:00Z" },
  { id: "hp2", title: "HARRY POTTER E A CÂMARA SECRETA - FILME", thumbnail: "hp2.png", publishedAt: "2026-03-26T00:00:00Z" },
  { id: "cm1", title: "CAPITÃ MARVEL - FILME", thumbnail: "cm.png", publishedAt: "2026-03-27T00:00:00Z" },
  { id: "k1", title: "FOMOS ANDAR DE KART COM O TIME DOS NARIZESFC! - GABEPEIXE", thumbnail: "k1.png", publishedAt: "2026-03-28T00:00:00Z" },
  // Organização do criador consistente (playlist) tem prioridade
  { id: "p1", title: "REACT SOLTO UM", thumbnail: "p1.png", publishedAt: "2026-03-29T00:00:00Z", playlist: { name: "Cortes Especiais" } },
  { id: "p2", title: "REACT SOLTO DOIS", thumbnail: "p2.png", publishedAt: "2026-03-30T00:00:00Z", playlist: { name: "Cortes Especiais" } },
  // 25 séries de verdade: todas viram sublista no manifesto
  // (teto antigo de 20 escondia as menores — séries "faltando")
  ...Array.from({ length: 25 }, (_, i) => {
    const n = String(i + 1).padStart(2, "0");
    return [
      { id: `st${n}a`, title: `Série Teste ${n} │ Episódio 1`, thumbnail: "gt.png", publishedAt: "2026-04-01T00:00:00Z" },
      { id: `st${n}b`, title: `Série Teste ${n} │ Episódio 2`, thumbnail: "gt.png", publishedAt: "2026-04-02T00:00:00Z" }
    ];
  }).flat()
];
const videos = [
  { id: "n1", title: "Naruto │ Episódios 1 a 9", thumbnail: "a.png", publishedAt: "2026-01-01T00:00:00Z" },
  { id: "n2", title: "Naruto │ Episódios 10 a 19", thumbnail: "b.png", publishedAt: "2026-01-02T00:00:00Z" },
  { id: "s1", title: "Naruto Shippuden │ Episódio 1", thumbnail: "c.png", publishedAt: "2026-02-01T00:00:00Z" },
  { id: "x1", title: "Especial de Natal │ Coringa", thumbnail: "d.png", publishedAt: "2026-03-01T00:00:00Z" },
  { id: "op1", title: "One Piece │ Episódios 1 a 3", thumbnail: "f.png", publishedAt: "2026-03-02T00:00:00Z" },
  { id: "op2", title: "One Piece │ Episódios 4 a 6", thumbnail: "g.png", publishedAt: "2026-03-03T00:00:00Z" },
  // Filler/especial/filme da franquia: sublista de 1 vídeo mantida
  { id: "f1", title: "Naruto │ Fillers 101 a 106", thumbnail: "h.png", publishedAt: "2026-03-04T00:00:00Z" },
  { id: "r1", title: "Naruto │ Rock Lee vs Gaara", thumbnail: "i.png", publishedAt: "2026-03-05T00:00:00Z" },
  { id: "l1", title: "The Last Naruto: O Filme", thumbnail: "j.png", publishedAt: "2026-03-06T00:00:00Z" }
];
let lastImageOpts = null;
let hangListing = false, listingInFlight = 0, maxListingInFlight = 0;
function mockFetch(url, opts = {}) {
  const u = String(url);
  const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body),
    { status, headers: { "content-type": "application/json" } }));
  if (u.includes("/v2/auth/@me/following")) return json({ data: [{ creator }, { creator: gabe }, { creator: marcelo }], total: 3, page: 1, totalPage: 1 });
  if (u.includes("/v2/auth/@me")) return json({ subsMetadata: { hasGlobal: true, subscriptions: [{ creator, type: "GLOBAL" }] } });
  if (u.includes("/v1/creators/relevant")) return json({ data: [creator, gabe], total: 2, page: 1, totalPage: 1 });
  if (u.includes("/v1/videos?")) {
    if (hangListing) return new Promise(() => {}); // listagem travada (rebuild lento)
    const list = u.includes(gabe.id) ? gabeVideos : u.includes(marcelo.id) ? marceloVideos : videos;
    listingInFlight++; maxListingInFlight = Math.max(maxListingInFlight, listingInFlight);
    return new Promise(resolve => setTimeout(() => {
      listingInFlight--;
      resolve(new Response(JSON.stringify({ data: list, total: list.length, page: 1, totalPage: 1 }),
        { headers: { "content-type": "application/json" } }));
    }, 15));
  }
  if (u.includes("cdn.cinefy.gg/videos/")) {
    lastImageOpts = opts;
    if (u.includes("falha")) return Promise.resolve(new Response("erro", { status: 502 }));
    return Promise.resolve(new Response(new Uint8Array([82, 73, 70, 70]),
      { headers: { "content-type": "image/webp" } }));
  }
  if (u.includes("github.io")) return json({ id: "com.stremio.kickaddon", version: "1.9.0",
    types: ["live", "other"], idPrefixes: ["kick_"], resources: ["catalog", "meta", "stream"],
    catalogs: [{ type: "live", id: "kick_live", name: "Kick - BR" }] });
  if (u.includes("/watch/")) return Promise.resolve(new Response(
    '<script>"https://t2-videos.cinefy.gg/x.m3u8?bcdn_token=abc"</script>'));
  if (u.includes("t2-videos")) return Promise.resolve(new Response(
    "#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080\n1080.m3u8\n#EXT-X-STREAM-INF:RESOLUTION=854x480\n480.m3u8\n"));
  return json({}, 404);
}
const req = path => new Request(`https://addon.example${path}`);

// Manifesto: versão nova, type series, prefixo da série
let r = await handleRequest(req("/manifest.json"), env, mockFetch);
let manifest = await r.json();
assert.equal(manifest.version, "1.14.0");
// Listagem paralelizada: Coringa e gabepeixe buscados ao mesmo tempo
assert.ok(maxListingInFlight >= 2, `concorrência=${maxListingInFlight}`);
// Tipo ÚNICO fixo "Cinefy": nenhum Tipo por canal no manifesto,
// catálogos fixos Canais/Todos/Séries/Filmes/Outros e filtro de
// gênero com os canais seguidos/assinados como opções.
assert.ok(manifest.types.includes("series") && manifest.types.includes("Cinefy"));
assert.ok(!manifest.types.some(t => t.startsWith("Cinefy - ")));
assert.ok(manifest.idPrefixes.includes("cinefy_serie_"));
assert.ok(manifest.idPrefixes.includes("cinefy_canal_"));
const cinefyCatalogs = manifest.catalogs.filter(c => c.type === "Cinefy");
assert.deepEqual(cinefyCatalogs.map(c => [c.id, c.name]), [
  ["cinefy_canais", "Canais"], ["cinefy_vods", "Todos"],
  ["cinefy_series", "Séries"], ["cinefy_filmes", "Filmes"],
  ["cinefy_outros", "Outros"]]);
for (const c of cinefyCatalogs.slice(1)) {
  const genre = c.extra.find(e => e.name === "genre");
  assert.ok(genre && !genre.isRequired, c.id);
  assert.deepEqual([...genre.options].sort(),
    ["Coringa", "Gabepeixe", "Marcelo CINEMA"], c.id);
}
// Catálogo "Canais": um card por canal, com links de descoberta
// já filtrados por gênero (caminho dinâmico p/ canal novo).
r = await handleRequest(req("/catalog/Cinefy/cinefy_canais.json"), env, mockFetch);
let metas = (await r.json()).metas;
assert.deepEqual(metas.map(m => m.id).sort(),
  ["cinefy_canal_coringa", "cinefy_canal_gabepeixe", "cinefy_canal_marcelocinema"]);
r = await handleRequest(req("/meta/Cinefy/cinefy_canal_gabepeixe.json"), env, mockFetch);
const canalMeta = (await r.json()).meta;
assert.equal(canalMeta.name, "Gabepeixe");
assert.ok(canalMeta.links.some(l => l.url.includes("/Cinefy/cinefy_vods?genre=Gabepeixe")));
// Sem filtro: Todos mistura os canais por recência, séries
// deduplicadas em card; episódio solto responde type "Cinefy".
r = await handleRequest(req("/catalog/Cinefy/cinefy_vods.json"), env, mockFetch);
metas = (await r.json()).metas;
assert.ok(metas.some(m => m.id === "cinefy_serie_coringa_naruto"));
assert.ok(metas.some(m => m.id === "cinefy_serie_gabepeixe_gta-vi"));
assert.ok(metas.filter(m => m.id.startsWith("cinefy_video_"))
  .every(m => m.type === "Cinefy"));
// Filtro de gênero por canal: só o canal escolhido, organizado.
// Séries do gabepeixe: 34 sublistas de série de verdade (25
// geradas + GTA/Nanatsu/Mentalista/Cães/Arkanis/QSMP2/Homem-Aranha/
// Harry Potter/Cortes) como cards, sem filme/avulso misturado.
r = await handleRequest(req("/catalog/Cinefy/cinefy_series/genre=Gabepeixe.json"), env, mockFetch);
metas = (await r.json()).metas;
assert.equal(metas.length, 34);
assert.ok(metas.some(m => m.id === "cinefy_serie_gabepeixe_gta-vi"));
assert.ok(!metas.some(m => m.id === "cinefy_video_g3"));
r = await handleRequest(req("/catalog/Cinefy/cinefy_filmes/genre=Gabepeixe.json"), env, mockFetch);
assert.deepEqual((await r.json()).metas.map(m => m.id),
  ["cinefy_video_cm1", "cinefy_video_g5", "cinefy_video_g3"]);
r = await handleRequest(req("/catalog/Cinefy/cinefy_outros/genre=Coringa.json"), env, mockFetch);
assert.deepEqual((await r.json()).metas.map(m => m.id), ["cinefy_video_x1"]);
// Gênero também casa por slug e aceita canal fora das opções do
// manifesto (seguido depois da instalação).
r = await handleRequest(req("/catalog/Cinefy/cinefy_vods/genre=marcelocinema.json"), env, mockFetch);
assert.ok((await r.json()).metas.some(m => m.id === "cinefy_serie_marcelocinema_ben-10"));

// Sublista Naruto: UM card de série, ID estável, sem defaultVideoId
r = await handleRequest(req("/catalog/Cinefy%20-%20Coringa/cinefy_coringa_serie_naruto.json"), env, mockFetch);
metas = (await r.json()).metas;
assert.equal(metas.length, 1);
assert.equal(metas[0].id, "cinefy_serie_coringa_naruto");
assert.equal(metas[0].type, "series");
assert.equal(metas[0].name, "Naruto");
assert.equal(metas[0].poster, "https://addon.example/artes/naruto-coringa.webp");
assert.equal(metas[0].background, "https://addon.example/artes/naruto-coringa.webp");
assert.ok(!metas[0].behaviorHints?.defaultVideoId);

// Todos: série deduplicada + vídeo único como episódio
r = await handleRequest(req("/catalog/Cinefy%20-%20Coringa/cinefy_coringa_todos.json"), env, mockFetch);
metas = (await r.json()).metas;
assert.deepEqual(metas.map(m => m.id).sort(),
  ["cinefy_serie_coringa_naruto", "cinefy_serie_coringa_one-piece",
   "cinefy_video_f1", "cinefy_video_l1", "cinefy_video_r1", "cinefy_video_x1"]);
// "Outros" do Coringa: só o avulso genérico, como episódio solto
r = await handleRequest(req("/catalog/Cinefy%20-%20Coringa/cinefy_coringa_outros.json"), env, mockFetch);
assert.deepEqual((await r.json()).metas.map(m => m.id), ["cinefy_video_x1"]);

// Meta pelo ID estável e pela rota legada do episódio: mesma série,
// temporadas clássico/Shippuden, fila em ordem, sem defaultVideoId
for (const path of ["/meta/series/cinefy_serie_coringa_naruto.json",
                    "/meta/Cinefy%20-%20Coringa/cinefy_video_n1.json",
                    "/meta/series/cinefy_video_s1.json"]) {
  r = await handleRequest(req(path), env, mockFetch);
  const meta = (await r.json()).meta;
  assert.equal(meta.id, "cinefy_serie_coringa_naruto", path);
  assert.equal(meta.type, "series");
  assert.deepEqual(meta.videos.map(v => [v.id, v.season, v.episode]),
    [["cinefy_video_n1", 1, 1], ["cinefy_video_n2", 1, 2], ["cinefy_video_s1", 2, 1]]);
  assert.ok(!meta.behaviorHints?.defaultVideoId);
  // Capa da série = arte temática mapeada; episódio mantém thumbnail própria
  assert.equal(meta.poster, "https://addon.example/artes/naruto-coringa.webp");
  assert.ok(meta.videos[0].thumbnail.includes("n1"));
}

// Stream continua por episódio, qualidades + bingeGroup determinístico
r = await handleRequest(req("/stream/series/cinefy_video_n1.json"), env, mockFetch);
const streams = (await r.json()).streams;
assert.deepEqual(streams.map(s => [s.title, s.behaviorHints.bingeGroup]),
  [["1080p", "cinefy-1080p"], ["480p", "cinefy-480p"]]);
// Stream pelo ID de série não toca
r = await handleRequest(req("/stream/series/cinefy_serie_coringa_naruto.json"), env, mockFetch);
assert.deepEqual((await r.json()).streams, []);

// Arte editada servida pelo próprio Worker, com cache longo
r = await handleRequest(req("/artes/naruto-coringa.webp"), env, mockFetch);
assert.equal(r.status, 200);
assert.equal(r.headers.get("content-type"), "image/webp");
assert.match(r.headers.get("cache-control"), /immutable/);
const artBytes = new Uint8Array(await r.arrayBuffer());
assert.equal(artBytes.byteLength, 52812);
assert.equal(String.fromCharCode(...artBytes.slice(0, 4)), "RIFF");
assert.equal(String.fromCharCode(...artBytes.slice(8, 12)), "WEBP");
r = await handleRequest(new Request("https://addon.example/artes/naruto-coringa.webp", { method: "HEAD" }), env, mockFetch);
assert.equal(r.status, 200);
assert.equal(r.headers.get("content-length"), "52812");
assert.equal((await r.arrayBuffer()).byteLength, 0);

r = await handleRequest(req("/artes/attack-on-titan-coringa.webp"), env, mockFetch);
assert.equal(r.status, 200);
assert.equal(r.headers.get("content-type"), "image/webp");
assert.match(r.headers.get("cache-control"), /immutable/);
const aotBytes = new Uint8Array(await r.arrayBuffer());
assert.equal(aotBytes.byteLength, 46706);
assert.equal(String.fromCharCode(...aotBytes.slice(0, 4)), "RIFF");
assert.equal(String.fromCharCode(...aotBytes.slice(8, 12)), "WEBP");
r = await handleRequest(new Request("https://addon.example/artes/attack-on-titan-coringa.webp", { method: "HEAD" }), env, mockFetch);
assert.equal(r.status, 200);
assert.equal(r.headers.get("content-length"), "46706");
assert.equal((await r.arrayBuffer()).byteLength, 0);

// Série SEM arte mapeada: capa = corte automático da thumbnail do
// 1º episódio (rota interna), episódios com thumbnail original
r = await handleRequest(req("/catalog/Cinefy%20-%20Coringa/cinefy_coringa_serie_one-piece.json"), env, mockFetch);
metas = (await r.json()).metas;
assert.equal(metas.length, 1);
assert.equal(metas[0].poster, "https://addon.example/artes/corte/op1.webp?src=f.png");
assert.equal(metas[0].background, "https://addon.example/artes/corte/op1.webp?src=f.png");
assert.equal(metas[0].posterShape, "landscape");
r = await handleRequest(req("/meta/series/cinefy_serie_coringa_one-piece.json"), env, mockFetch);
const opMeta = (await r.json()).meta;
assert.equal(opMeta.poster, "https://addon.example/artes/corte/op1.webp?src=f.png");
assert.ok(opMeta.videos[0].thumbnail.includes("cdn.cinefy.gg/videos/op1/thumbnail/f.png"));
assert.ok(!opMeta.videos[0].thumbnail.includes("/artes/corte/"));

// Rota de corte: busca a thumbnail no CDN com cf.image trim embaixo
r = await handleRequest(req("/artes/corte/op1.webp?src=f.png"), env, mockFetch);
assert.equal(r.status, 200);
assert.equal(r.headers.get("content-type"), "image/webp");
assert.match(r.headers.get("cache-control"), /immutable/);
assert.equal(r.headers.get("x-capa-corte"), "cf-image-trim");
assert.deepEqual(lastImageOpts.cf.image, { trim: { bottom: 180 }, width: 800, format: "webp", quality: 82 });
// Transformação falhou -> redirect p/ thumbnail original (sem corte)
r = await handleRequest(req("/artes/corte/op1.webp?src=falha.png"), env, mockFetch);
assert.equal(r.status, 307);
assert.equal(r.headers.get("location"), "https://cdn.cinefy.gg/videos/op1/thumbnail/falha.png");
// Validação: sem proxy aberto
r = await handleRequest(req("/artes/corte/op1.webp?src=../segredo.png"), env, mockFetch);
assert.equal(r.status, 400);

// Gabepeixe: Todos deduplica a série; filmes/avulso são episódios
// soltos (não fundem num card de série); card da série sem arte
// mapeada usa corte automático da thumbnail do canal.
r = await handleRequest(req("/catalog/Cinefy%20-%20Gabepeixe/cinefy_gabepeixe_todos.json"), env, mockFetch);
metas = (await r.json()).metas;
for (const id of ["cinefy_serie_gabepeixe_gta-vi", "cinefy_video_g3",
                  "cinefy_video_g5", "cinefy_video_g7", "cinefy_video_cm1",
                  "cinefy_video_k1", "cinefy_serie_gabepeixe_o-mentalista",
                  "cinefy_serie_gabepeixe_homem-aranha",
                  "cinefy_serie_gabepeixe_arkanis"])
  assert.ok(metas.some(m => m.id === id), id);
assert.ok(!metas.some(m => m.id.startsWith("cinefy_serie_gabepeixe_o-homem")));
// Catálogo "Filmes": só os filmes, mais recentes primeiro, soltos
r = await handleRequest(req("/catalog/Cinefy%20-%20Gabepeixe/cinefy_gabepeixe_filmes.json"), env, mockFetch);
metas = (await r.json()).metas;
assert.deepEqual(metas.map(m => m.id),
  ["cinefy_video_cm1", "cinefy_video_g5", "cinefy_video_g3"]);
// Catálogo "Outros": só o avulso que não é filme nem série (o
// "ACHAMOS UM PÉ GRANDE! - GTA VI" entrou na sublista do GTA VI)
r = await handleRequest(req("/catalog/Cinefy%20-%20Gabepeixe/cinefy_gabepeixe_outros.json"), env, mockFetch);
assert.deepEqual((await r.json()).metas.map(m => m.id), ["cinefy_video_k1"]);
// Série de 1 vídeo com marcador de episódio/temporada: sublista
// própria, com sublista no manifesto
r = await handleRequest(req("/catalog/Cinefy%20-%20Gabepeixe/cinefy_gabepeixe_serie_nanatsu-no-taizai.json"), env, mockFetch);
assert.deepEqual((await r.json()).metas.map(m => m.id), ["cinefy_video_g7"]);
// Meta de filme: item solto, sem fila de episódios
r = await handleRequest(req("/meta/Cinefy%20-%20Gabepeixe/cinefy_video_g3.json"), env, mockFetch);
const filmeMeta = (await r.json()).meta;
assert.equal(filmeMeta.id, "cinefy_video_g3");
assert.ok(!filmeMeta.videos?.length);
r = await handleRequest(req("/catalog/Cinefy%20-%20Gabepeixe/cinefy_gabepeixe_todos.json"), env, mockFetch);
metas = (await r.json()).metas;
const gtaCard = metas.find(m => m.id === "cinefy_serie_gabepeixe_gta-vi");
assert.equal(gtaCard.type, "series");
assert.equal(gtaCard.poster, "https://addon.example/artes/corte/g1.webp?src=ga.png");
r = await handleRequest(req("/meta/series/cinefy_serie_gabepeixe_gta-vi.json"), env, mockFetch);
const gtaMeta = (await r.json()).meta;
assert.equal(gtaMeta.name, "GTA VI");
assert.deepEqual(gtaMeta.videos.map(v => v.id), ["cinefy_video_g1", "cinefy_video_g6", "cinefy_video_g2"]);
assert.ok(gtaMeta.videos[0].thumbnail.includes("cdn.cinefy.gg/videos/g1/thumbnail/ga.png"));

// Agrupamento variado (títulos reais): série com hífen vira
// sublista com temporadas; jogo/franquia agrupam; playlist do
// criador tem prioridade; filme único de franquia fica em Filmes.
for (const [serie, name, ids, seasons] of [
  ["o-mentalista", "O Mentalista", ["m1", "m2", "m3"], [1, 1, 2]],
  ["caes-de-caca", "Cães de Caça", ["c1", "c2"], [1, 2]],
  ["arkanis", "Arkanis", ["a1", "a2", "a3", "a4"], [1, 1, 2, 2]],
  ["qsmp2", "QSMP2", ["q1", "q2"], [1, 1]],
  ["homem-aranha", "Homem-Aranha", ["h1", "h2", "h3"], [1, 1, 1]],
  ["harry-potter", "Harry Potter", ["g4", "hp2"], [1, 1]],
  ["cortes-especiais", "Cortes Especiais", ["p1", "p2"], [1, 1]]
]) {
  r = await handleRequest(req(`/meta/series/cinefy_serie_gabepeixe_${serie}.json`), env, mockFetch);
  const meta = (await r.json()).meta;
  assert.equal(meta.name, name, serie);
  assert.deepEqual(meta.videos.map(v => v.id), ids.map(id => `cinefy_video_${id}`), serie);
  assert.deepEqual(meta.videos.map(v => v.season), seasons, serie);
}

// Marcelo CINEMA: Ben 10 (clássico/Força/Supremacia) numa sublista
// única com temporadas continuadas; anime T/EP agrupa; franquia de
// filme sem marcador "FILME" agrupa; tierlist fica solta.
assert.ok(!manifest.types.some(t => t.includes("Marcelo")));
r = await handleRequest(req("/catalog/Cinefy/cinefy_series/genre=Marcelo%20CINEMA.json"), env, mockFetch);
assert.ok((await r.json()).metas.some(m => m.id === "cinefy_serie_marcelocinema_ben-10" && m.name === "Ben 10"));
for (const [serie, name, ids, seasons] of [
  ["ben-10", "Ben 10", ["b1", "b2", "b3", "b4", "b5", "b6"], [1, 2, 3, 4, 5, 6]],
  ["mob-psycho-100", "Mob Psycho 100", ["mp1", "mp2"], [1, 2]],
  ["guardioes-da-galaxia", "Guardiões da Galáxia", ["gg1", "gg2"], [1, 1]]
]) {
  r = await handleRequest(req(`/meta/series/cinefy_serie_marcelocinema_${serie}.json`), env, mockFetch);
  const meta = (await r.json()).meta;
  assert.equal(meta.name, name, serie);
  assert.deepEqual(meta.videos.map(v => v.id), ids.map(id => `cinefy_video_${id}`), serie);
  assert.deepEqual(meta.videos.map(v => v.season), seasons, serie);
}
r = await handleRequest(req("/catalog/Cinefy%20-%20Marcelo%20CINEMA/cinefy_marcelocinema_todos.json"), env, mockFetch);
metas = (await r.json()).metas;
assert.ok(metas.some(m => m.id === "cinefy_serie_marcelocinema_ben-10"));
assert.ok(metas.some(m => m.id === "cinefy_video_tl1"));

// SWR: cache vencido + listagem travada -> manifesto responde NA
// HORA com Tipos por canal (sem cair no genérico) e rebuild roda em
// background via waitUntil.
hangListing = true;
{
  const realNow = Date.now;
  const base = realNow();
  Date.now = () => base + 11 * 60_000; // cache de 10min vencido
  let waitUntilPromise = null;
  const ctx = { waitUntil(p) { waitUntilPromise = p; } };
  const started = realNow();
  r = await handleRequest(req("/manifest.json"), env, mockFetch, ctx);
  manifest = await r.json();
  assert.ok(realNow() - started < 2000, "manifesto stale não pode esperar rebuild");
  assert.ok(manifest.types.includes("Cinefy"));
  assert.ok(!manifest.types.some(t => t.startsWith("Cinefy - ")));
  assert.deepEqual(manifest.catalogs.filter(c => c.type === "Cinefy")
    .map(c => c.id),
    ["cinefy_canais", "cinefy_vods", "cinefy_series", "cinefy_filmes", "cinefy_outros"]);
  assert.ok(waitUntilPromise, "rebuild em background via waitUntil");
  Date.now = realNow;
}
hangListing = false;

console.log("OK — mock de produção passou");
