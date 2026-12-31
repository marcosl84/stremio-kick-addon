// Degradação do criador extra: sem Global, ou resolução falhando,
// o gabepeixe some e o canal assinado (Coringa) continua normal.
// node test/extra-degrada.test.mjs (sem rede, sem credenciais reais)
import assert from "node:assert";

const env = { CINEFY_TOKEN: "token-de-teste" };
const creator = { id: "11111111-1111-4111-8111-111111111111", slug: "coringa", username: "coringa", displayName: "Coringa", avatar: "avatar.png", banner: "banner.png" };
const videos = [
  { id: "n1", title: "Naruto │ Episódios 1 a 9", thumbnail: "a.png", publishedAt: "2026-01-01T00:00:00Z" },
  { id: "n2", title: "Naruto │ Episódios 10 a 19", thumbnail: "b.png", publishedAt: "2026-01-02T00:00:00Z" }
];

function makeFetch({ hasGlobal, relevantStatus }) {
  return function mockFetch(url) {
    const u = String(url);
    const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body),
      { status, headers: { "content-type": "application/json" } }));
    if (u.includes("/v2/auth/@me")) {
      return json({ subsMetadata: { hasGlobal, subscriptions: [{ creator, type: hasGlobal ? "GLOBAL" : "EXCLUSIVE" }] } });
    }
    if (u.includes("/v1/creators/relevant")) return json({}, relevantStatus);
    if (u.includes("/v1/videos?")) return json({ data: videos, total: videos.length, page: 1, totalPage: 1 });
    if (u.includes("github.io")) return json({ id: "com.stremio.kickaddon", version: "1.11.0",
      types: ["live", "other"], idPrefixes: ["kick_"], resources: ["catalog", "meta", "stream"],
      catalogs: [{ type: "live", id: "kick_live", name: "Kick - BR" }] });
    return json({}, 404);
  };
}

const req = path => new Request(`https://addon.example${path}`);

// Cenário 1: sem Global -> extra nem é resolvido, Coringa normal.
{
  const { handleRequest } = await import("../worker/index.mjs?sem-global");
  const fetchImpl = makeFetch({ hasGlobal: false, relevantStatus: 200 });
  const r = await handleRequest(req("/manifest.json"), env, fetchImpl);
  const manifest = await r.json();
  assert.ok(manifest.types.includes("Cinefy"));
  assert.ok(!manifest.types.some(t => t.startsWith("Cinefy - ")));
  assert.ok(!manifest.types.some(t => t.includes("Gabepeixe")));
  assert.ok(!manifest.catalogs.some(c => c.id.startsWith("cinefy_gabepeixe")));
  assert.ok(manifest.catalogs.some(c => c.id === "cinefy_canais"));
}

// Cenário 2: Global, mas resolução do extra falha (404) -> degrada
// para vazio, Coringa continua com catálogo e série.
{
  const { handleRequest } = await import("../worker/index.mjs?resolucao-falha");
  const fetchImpl = makeFetch({ hasGlobal: true, relevantStatus: 404 });
  let r = await handleRequest(req("/manifest.json"), env, fetchImpl);
  const manifest = await r.json();
  assert.ok(manifest.types.includes("Cinefy"));
  assert.ok(!manifest.types.some(t => t.startsWith("Cinefy - ")));
  assert.ok(!manifest.types.some(t => t.includes("Gabepeixe")));
  r = await handleRequest(req("/catalog/Cinefy%20-%20Coringa/cinefy_coringa_serie_naruto.json"), env, fetchImpl);
  const metas = (await r.json()).metas;
  assert.equal(metas.length, 1);
  assert.equal(metas[0].id, "cinefy_serie_coringa_naruto");
}

console.log("OK — degradação do criador extra passou");
