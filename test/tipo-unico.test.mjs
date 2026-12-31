// Tipo único "Cinefy" + filtro de gênero por canal:
// node test/tipo-unico.test.mjs (sem rede, sem credenciais reais)
// Canal novo seguido aparece no conteúdo sem mudar a estrutura do
// manifesto; flag CINEFY_TIPO_POR_CANAL restaura o desenho antigo.
import { handleRequest } from "../worker/index.mjs";
import assert from "node:assert";

const env = { CINEFY_TOKEN: "token-de-teste" };
const coringa = { id: "11111111-1111-4111-8111-111111111111", slug: "coringa",
  username: "coringa", displayName: "Coringa", avatar: "a.png", banner: "b.png" };
const novo = { id: "44444444-4444-4444-8444-444444444444", slug: "canalnovo",
  username: "canalnovo", displayName: "Canal Novo", avatar: "n.png", banner: "nb.png" };
let seguindoNovo = false;
const videosCoringa = [
  { id: "n1", title: "Naruto │ Episódios 1 a 9", thumbnail: "a.png", publishedAt: "2026-01-01T00:00:00Z" },
  { id: "n2", title: "Naruto │ Episódios 10 a 19", thumbnail: "b.png", publishedAt: "2026-01-02T00:00:00Z" },
  { id: "x1", title: "Especial de Natal │ Coringa", thumbnail: "d.png", publishedAt: "2026-01-03T00:00:00Z" }
];
const videosNovo = [
  { id: "z1", title: "Serie Nova │ Episódio 1", thumbnail: "z1.png", publishedAt: "2026-02-01T00:00:00Z" },
  { id: "z2", title: "Serie Nova │ Episódio 2", thumbnail: "z2.png", publishedAt: "2026-02-02T00:00:00Z" },
  { id: "z3", title: "UM FILME NOVO - FILME", thumbnail: "z3.png", publishedAt: "2026-02-03T00:00:00Z" }
];
function mockFetch(url) {
  const u = String(url);
  const json = body => Promise.resolve(new Response(JSON.stringify(body),
    { headers: { "content-type": "application/json" } }));
  if (u.includes("/v2/auth/@me/following"))
    return json({ data: [{ creator: coringa },
      ...(seguindoNovo ? [{ creator: novo }] : [])],
      total: seguindoNovo ? 2 : 1, page: 1, totalPage: 1 });
  if (u.includes("/v2/auth/@me"))
    return json({ subsMetadata: { hasGlobal: true,
      subscriptions: [{ creator: coringa, type: "GLOBAL" }] } });
  if (u.includes("/v1/videos?")) {
    const list = u.includes(novo.id) ? videosNovo : videosCoringa;
    return json({ data: list, total: list.length, page: 1, totalPage: 1 });
  }
  if (u.includes("github.io")) return json({ id: "com.stremio.kickaddon",
    version: "1.9.0", types: ["live", "other"], idPrefixes: ["kick_"],
    resources: ["catalog", "meta", "stream"],
    catalogs: [{ type: "live", id: "kick_live", name: "Kick - BR" }] });
  return json({}, 404);
}
const req = p => new Request(`https://addon.example${p}`);
const estrutura = m => ({
  types: [...m.types].sort(),
  catalogs: m.catalogs.map(c => [c.type, c.id, c.name])
});

// Manifesto inicial: tipo único, catálogos fixos, gênero = canais
let r = await handleRequest(req("/manifest.json"), env, mockFetch);
const manifest1 = await r.json();
assert.ok(manifest1.types.includes("Cinefy"));
assert.ok(!manifest1.types.some(t => t.startsWith("Cinefy - ")));
assert.deepEqual(manifest1.catalogs.filter(c => c.type === "Cinefy")
  .map(c => c.id),
  ["cinefy_canais", "cinefy_vods", "cinefy_series", "cinefy_filmes", "cinefy_outros"]);
assert.deepEqual(manifest1.catalogs.find(c => c.id === "cinefy_vods")
  .extra.find(e => e.name === "genre").options, ["Coringa"]);
r = await handleRequest(req("/catalog/Cinefy/cinefy_canais.json"), env, mockFetch);
assert.deepEqual((await r.json()).metas.map(m => m.id), ["cinefy_canal_coringa"]);

// Seguiu um canal novo: após o rebuild do cache (10min), ele entra
// no conteúdo SEM mudar tipos/catálogos do manifesto.
seguindoNovo = true;
{
  const realNow = Date.now;
  const base = realNow();
  Date.now = () => base + 11 * 60_000;
  let waitUntilPromise = null;
  const ctx = { waitUntil(p) { waitUntilPromise = p; } };
  r = await handleRequest(req("/catalog/Cinefy/cinefy_canais.json"), env, mockFetch, ctx);
  assert.ok(waitUntilPromise, "rebuild em background via waitUntil");
  await waitUntilPromise;
  r = await handleRequest(req("/catalog/Cinefy/cinefy_canais.json"), env, mockFetch);
  assert.deepEqual((await r.json()).metas.map(m => m.id).sort(),
    ["cinefy_canal_canalnovo", "cinefy_canal_coringa"]);
  // Filtro de gênero aceita o canal novo mesmo ele não estando nas
  // opções gravadas no manifesto na instalação.
  r = await handleRequest(req("/catalog/Cinefy/cinefy_series/genre=Canal%20Novo.json"), env, mockFetch);
  assert.deepEqual((await r.json()).metas.map(m => m.id),
    ["cinefy_serie_canalnovo_serie-nova"]);
  r = await handleRequest(req("/catalog/Cinefy/cinefy_filmes/genre=Canal%20Novo.json"), env, mockFetch);
  assert.deepEqual((await r.json()).metas.map(m => m.id), ["cinefy_video_z3"]);
  // Card do canal novo com links de descoberta filtrados
  r = await handleRequest(req("/meta/Cinefy/cinefy_canal_canalnovo.json"), env, mockFetch);
  const canalMeta = (await r.json()).meta;
  assert.equal(canalMeta.name, "Canal Novo");
  assert.ok(canalMeta.links.some(l => l.url.includes("genre=Canal%20Novo")));
  // Estrutura do manifesto idêntica à de antes de seguir o canal
  r = await handleRequest(req("/manifest.json"), env, mockFetch);
  const manifest2 = await r.json();
  assert.deepEqual(estrutura(manifest2), estrutura(manifest1));
  Date.now = realNow;
}

// Rotas antigas por canal continuam respondendo (transição)
r = await handleRequest(req("/catalog/Cinefy%20-%20Coringa/cinefy_coringa_todos.json"), env, mockFetch);
assert.ok((await r.json()).metas.some(m => m.id === "cinefy_serie_coringa_naruto"));

// Reversão: flag ligada restaura Tipo por canal + sublistas
r = await handleRequest(req("/manifest.json"),
  { ...env, CINEFY_TIPO_POR_CANAL: "true" }, mockFetch);
const manifestAntigo = await r.json();
assert.ok(manifestAntigo.types.includes("Cinefy - Coringa"));
assert.ok(manifestAntigo.types.includes("Cinefy - Canal Novo"));
assert.ok(manifestAntigo.catalogs.some(c =>
  c.type === "Cinefy - Coringa" && c.id === "cinefy_coringa_todos"));
assert.ok(manifestAntigo.catalogs.some(c =>
  c.id === "cinefy_coringa_serie_naruto"));
assert.ok(!manifestAntigo.catalogs.some(c => c.id === "cinefy_canais"));

console.log("OK — tipo único com filtro por canal passou");
