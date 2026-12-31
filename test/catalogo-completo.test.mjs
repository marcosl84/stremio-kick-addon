// Catálogo completo + agrupamento genérico: node test/catalogo-completo.test.mjs
// Canal grande paginado (450 vídeos = 15 páginas de 30, padrões de
// título nos MAIS ANTIGOS): o teto antigo de 10 páginas cortava em
// 300 e séries/filmes antigos sumiam; o teto de 20 sublistas escondia
// as séries menores do manifesto.
import { handleRequest } from "../worker/index.mjs";
import assert from "node:assert";

const env = { CINEFY_TOKEN: "test-token" };
const gabe = { id: "22222222-2222-4222-8222-222222222222", slug: "gabepeixe",
  username: "gabepeixe", displayName: "gabepeixe" };
let n = 0;
const v = (title, extra = {}) => ({ id: `v${++n}`, title, thumbnail: "t.png",
  publishedAt: new Date(Date.UTC(2026, 0, 1) + n * 86400000).toISOString(), ...extra });
const videos = [
  v("SERIE ALPHA S1 EP1"), v("SERIE ALPHA S2 EP1"),          // S<temporada> solto
  v("SERIE BETA 01"), v("SERIE BETA 02"), v("SERIE BETA 03"), // numeração pura
  v("SERIE GAMA #1"), v("SERIE GAMA #2"),                     // #N
  v("EPISODIO 1 - SERIE DELTA"), v("EPISODIO 2 - SERIE DELTA"), // episódio primeiro
  v("A BATALHA - SERIE EPSILON EPISODIO 1"),                  // nome do ep primeiro
  v("O RETORNO - SERIE EPSILON EPISODIO 2"),
  v("SERIE ZETA 1ª TEMPORADA EPISODIO 1"),                    // ordinal
  v("SERIE ZETA 2ª TEMPORADA EPISODIO 1"),
  v("FRANQUIA OMEGA 1"), v("FRANQUIA OMEGA 2"),               // franquia sem "FILME"
  v("UM FILME QUALQUER SOLTO", { tags: ["filme"] }),          // tag filme -> Filmes
  v("REACT SERIE KAPA EPISODIO 1"), v("[REACT] SERIE KAPA EPISODIO 2"),
  ...Array.from({ length: 25 }, (_, i) => {
    const s = String(i + 1).padStart(2, "0");
    return [v(`Serie Teste ${s} │ Episódio 1`), v(`Serie Teste ${s} │ Episódio 2`)];
  }).flat()
];
while (videos.length < 450) videos.push(v(`Avulso${videos.length} Conteudo Diferente`));
const all = [...videos].reverse(); // API: mais recentes primeiro (desc)
function mockFetch(url) {
  const u = String(url);
  const json = body => Promise.resolve(new Response(JSON.stringify(body),
    { headers: { "content-type": "application/json" } }));
  if (u.includes("/v2/auth/@me/following"))
    return json({ data: [{ creator: gabe }], total: 1, page: 1, totalPage: 1 });
  if (u.includes("/v2/auth/@me"))
    return json({ subsMetadata: { hasGlobal: true,
      subscriptions: [{ creator: gabe, type: "GLOBAL" }] } });
  if (u.includes("/v1/videos?")) {
    const page = Number(new URL(u).searchParams.get("page") || 1);
    const perPage = Number(new URL(u).searchParams.get("perPage") || 30);
    return json({ data: all.slice((page - 1) * perPage, page * perPage),
      total: all.length, page, totalPage: Math.ceil(all.length / perPage) });
  }
  if (u.includes("github.io")) return json({ id: "x", version: "1.0.0",
    types: ["live"], idPrefixes: ["kick_"],
    resources: ["catalog", "meta", "stream"], catalogs: [] });
  return json({}, 404);
}
const req = p => new Request(`https://addon.example${p}`);

let r = await handleRequest(req("/manifest.json"), env, mockFetch);
const manifest = await r.json();
// Tipo único fixo: manifesto não tem Tipo/catálogo por canal;
// as séries aparecem no catálogo "Séries" filtrado pelo canal.
assert.ok(manifest.types.includes("Cinefy"));
assert.ok(!manifest.types.some(t => t.startsWith("Cinefy - ")));
assert.deepEqual(manifest.catalogs.filter(c => c.type === "Cinefy")
  .map(c => c.id),
  ["cinefy_canais", "cinefy_vods", "cinefy_series", "cinefy_filmes", "cinefy_outros"]);
r = await handleRequest(req("/catalog/Cinefy/cinefy_series/genre=Gabepeixe.json"), env, mockFetch);
const seriesMetas = (await r.json()).metas;
for (const slug of ["serie-alpha", "serie-beta", "serie-gama", "serie-delta",
                    "serie-epsilon", "serie-zeta", "serie-kapa", "franquia-omega",
                    "serie-teste-01", "serie-teste-25"])
  assert.ok(seriesMetas.some(m => m.id === `cinefy_serie_gabepeixe_${slug}`), slug);

// Paginação completa: os 450 vídeos entraram (health conta os brutos)
r = await handleRequest(req("/health"), env, mockFetch);
const debug = (await r.json()).cinefy.catalog_debug;
assert.equal(debug.videos_by_author_counts["author:id"], 450);
assert.equal(debug.metas_count, 450);
assert.equal(debug.listing_truncated, 0);

// Agrupamento: cada padrão vira UMA série com os episódios certos
for (const [slug, count, seasons] of [
  ["serie-alpha", 2, [1, 2]], ["serie-beta", 3, [1, 1, 1]],
  ["serie-gama", 2, [1, 1]], ["serie-delta", 2, [1, 1]],
  ["serie-epsilon", 2, [1, 1]], ["serie-zeta", 2, [1, 2]],
  ["serie-kapa", 2, [1, 1]], ["franquia-omega", 2, [1, 1]]
]) {
  r = await handleRequest(req(`/meta/series/cinefy_serie_gabepeixe_${slug}.json`), env, mockFetch);
  const meta = (await r.json()).meta;
  assert.equal(meta.videos.length, count, slug);
  assert.deepEqual(meta.videos.map(x => x.season), seasons, slug);
}
// Filme só pela tag vai p/ Filmes, não p/ Outros
// Rota antiga por canal continua respondendo (compatibilidade)
r = await handleRequest(req("/catalog/Cinefy%20-%20Gabepeixe/cinefy_gabepeixe_filmes.json"), env, mockFetch);
assert.deepEqual((await r.json()).metas.map(m => m.name), ["UM FILME QUALQUER SOLTO"]);

console.log("OK — catálogo completo e agrupamento passaram");
