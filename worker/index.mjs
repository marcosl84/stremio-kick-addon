const DEFAULT_STATIC_BASE = "https://marcosl84.github.io/stremio-kick-addon";
const KICK_API_BASE = "https://kick.com/api/v2/channels";
const CINEFY_API_BASE = "https://api.cinefy.gg";
const CINEFY_WEB_BASE = "https://cinefy.gg";
const CINEFY_VALIDATE_PATH =
  "/v2/auth/@me?platform=web&platformLang=pt-BR&platformTimeZone=America%2FSao_Paulo&screenWidth=1440&screenHeight=1200";
// Cache do catálogo montado: fresco por 10min; vencido, continua
// servindo (stale-while-revalidate) enquanto um rebuild roda em
// background — montar leva ~15s com vários criadores e o manifesto
// NÃO pode esperar isso nem cair no fallback genérico.
const CINEFY_CACHE_MS = 10 * 60_000;
// Cap do manifesto só p/ a 1ª montagem (sem cache nenhum): com a
// listagem paralelizada ela cai p/ poucos segundos; se estourar, o
// rebuild segue em background (waitUntil) e o próximo manifesto já
// sai com os Tipos por canal.
const CINEFY_MANIFEST_BUILD_CAP_MS = 20_000;
// Intervalo mínimo entre rebuilds em background (falha não martela a API).
const CINEFY_REBUILD_MIN_INTERVAL_MS = 60_000;
// Concorrência máxima de chamadas de listagem (criadores e páginas em
// paralelo, sem estourar limite da API).
const CINEFY_LISTING_CONCURRENCY = 6;
// VODs por autor SEM collapse (collapse=true agrupa: 4 itens; sem ele são
// todos, ex.: total 193 em 7 páginas de 30). Pagina até cobrir o total
// informado pela API. O teto antigo de 10 páginas (300 vídeos) cortava
// os conteúdos mais antigos de canais grandes (gabepeixe: séries e
// filmes sumiam); 50 páginas = 1.500 vídeos por criador, só como trava
// de segurança — quem manda é o total da API.
const CINEFY_VIDEOS_PER_PAGE = 30;
const CINEFY_MAX_PAGES_PER_CREATOR = 50;
// Teto global de chamadas de listagem por montagem do catálogo: acomoda a
// paginação completa de vários criadores sem explodir (cache SWR ajuda
// no resto). Se bater, o /health registra listing_truncated.
const CINEFY_MAX_LISTING_CALLS = 400;
const CINEFY_SESSION_VALID_MS = 5 * 60_000;
const CINEFY_LOGIN_COOLDOWN_MS = 5 * 60_000;
const CINEFY_LOGIN_PATH = "/v2/auth/login";
// Canais além da lista de assinaturas: a assinatura GLOBAL libera
// todos os criadores, mas eles não aparecem em
// subsMetadata.subscriptions. A seleção é pelos criadores SEGUIDOS
// na Cinefy (seguir é gratuito e separado de assinar): seguiu, entra
// como canal no tipo único "Cinefy" (card em Canais + filtro de
// gênero); deixou de
// seguir, some na próxima montagem. Só com Global — sem Global,
// seguidos não entram (só assinados, que é quem libera reprodução).
// EXTRA_CREATORS é só fallback documentado: entra apenas se a
// leitura de seguidos falhar/vier vazia, p/ o canal não sumir por
// mudança de API.
const EXTRA_CREATORS = ["gabepeixe"];
// Endpoints de seguidos tentados em ordem com a sessão automática.
// /v2/auth/@me/following existe (401 sem sessão, sondado 2026-12-31);
// /v1/videos/following idem e serviria derivando criadores do
// author dos vídeos recentes do feed "Seguindo". Formato exato da
// resposta só a conta real confirma: o parser aceita criador direto,
// {creator:{...}}, {following:{...}} ou vídeo com author, e o
// /health registra endpoint/status/contagem/NOMES de campos.
const CINEFY_FOLLOWING_PATHS = [
  "/v2/auth/@me/following?perPage=40",
  "/v1/videos/following?perPage=40"
];
// Desenho da navegação Cinefy (31/12/2026, reversível): tipo ÚNICO
// fixo "Cinefy" no manifesto, com catálogos fixos Canais / Todos /
// Séries / Filmes / Outros e filtro de gênero (extra genre) por
// canal. Canal novo seguido aparece sozinho no catálogo "Canais" e
// no conteúdo de Todos/Séries/Filmes/Outros (o endpoint de gênero
// aceita qualquer canal), sem reinstalar o add-on. As opções do
// menu de gênero vêm do manifesto, então um canal seguido DEPOIS da
// instalação entra no conteúdo na hora, mas o nome dele só entra no
// menu suspenso numa reinstalação — pelo card em "Canais" (links de
// descoberta) ele é alcançável sem reinstalar.
// REVERTER p/ o desenho anterior (um Tipo "Cinefy - <canal>" por
// canal, com sublistas no manifesto): trocar a constante abaixo p/
// true (ou cadastrar a variável CINEFY_TIPO_POR_CANAL=true no
// Worker), publicar e reinstalar o add-on uma vez. O código antigo
// continua inteiro abaixo; as rotas antigas respondem nos dois
// desenhos, p/ instalações em cache não quebrarem na transição.
// 01/01/2027: volta p/ o desenho de ontem (um Tipo por canal) a
// pedido de Luciano — filtro de gênero do tipo único não abria.
const CINEFY_TIPO_POR_CANAL = true;
function cinefyTipoPorCanal(env) {
  return CINEFY_TIPO_POR_CANAL ||
    String(env?.CINEFY_TIPO_POR_CANAL || "").toLowerCase() === "true";
}
// Catálogos fixos do tipo único. A ESTRUTURA (ids/nomes/extras) não
// muda com os canais; só as opções do gênero refletem os seguidos
// no momento em que o manifesto é montado.
function cinefyCatalogosFixos(channelNames = []) {
  const extraGenero = [
    // optionsLimit: sem ele o cliente não abre o seletor de gênero
    // (filtro por criador não abria na tela, 01/01/2027).
    { name: "genre", isRequired: false, options: channelNames,
      optionsLimit: 1 },
    { name: "search", isRequired: false },
    { name: "skip", isRequired: false }
  ];
  const extra = [
    { name: "search", isRequired: false },
    { name: "skip", isRequired: false }
  ];
  return [
    { type: "Cinefy", id: "cinefy_canais", name: "Canais seguidos", extra },
    { type: "Cinefy", id: "cinefy_vods", name: "Todos", extra: extraGenero },
    { type: "Cinefy", id: "cinefy_series", name: "Séries", extra: extraGenero },
    { type: "Cinefy", id: "cinefy_filmes", name: "Filmes", extra: extraGenero },
    { type: "Cinefy", id: "cinefy_outros", name: "Outros", extra: extraGenero }
  ];
}
// Gênero = canal: casa por nome (como vai na opção do manifesto) ou
// por slug; sem canal correspondente, tenta nome da série (link de
// gênero da meta). "Todos"/vazio = sem filtro.
function cinefyGenreMatch(genre, creatorName, creatorSlug, seriesName = "") {
  const g = String(genre || "").trim();
  if (!g || /^(todos|all)$/i.test(g)) return true;
  const slug = seriesSlug(g);
  return g.toLowerCase() === String(creatorName || "").toLowerCase() ||
    (slug && slug === creatorSlug) ||
    g.toLowerCase() === String(seriesName || "").toLowerCase();
}
// Card/meta de um canal (catálogo "Canais"): os links de descoberta
// abrem Todos/Séries/Filmes/Outros já filtrados por este canal — é
// o caminho dinâmico p/ canal seguido depois da instalação.
// Conteúdo do canal dentro do próprio card (meta.videos): temporada
// 1 = séries (um item por série, abre a tela da série), 2 = filmes,
// 3 = outros. Sem isso o card do canal abre vazio no app — os links
// de descoberta nem sempre aparecem/clicam no cliente.
function cinefyChannelVideos(channel, entries) {
  const mine = (entries || []).filter(e => e.creatorSlug === channel.slug);
  const videos = [];
  const seenSeries = new Set();
  let ep = 0;
  for (const e of mine) {
    if (e.catalogKind !== "serie") continue;
    const key = e.catalogSeriesSlug || e.seriesSlug;
    if (seenSeries.has(key)) continue;
    seenSeries.add(key);
    const queue = seriesQueueFor(e, entries);
    const preview = queue.length >= 2 ? seriesPreviewMeta(e, queue) : e.meta;
    videos.push({ id: preview.id, title: `Série · ${preview.name}`,
      season: 1, episode: ++ep,
      thumbnail: preview.poster || preview.background || undefined,
      overview: preview.description || undefined });
  }
  ep = 0;
  for (const e of mine) {
    if (e.catalogKind !== "filmes") continue;
    videos.push({ id: e.meta.id, title: e.meta.name, season: 2,
      episode: ++ep, released: e.publishedAt || undefined,
      thumbnail: e.meta.poster || undefined,
      overview: e.meta.description || undefined });
  }
  ep = 0;
  for (const e of mine) {
    if (e.catalogKind === "serie" || e.catalogKind === "filmes") continue;
    videos.push({ id: e.meta.id, title: e.meta.name, season: 3,
      episode: ++ep, released: e.publishedAt || undefined,
      thumbnail: e.meta.poster || undefined,
      overview: e.meta.description || undefined });
  }
  return videos;
}
function cinefyChannelMeta(channel, manifestUrl = "", entries = null) {
  const links = manifestUrl ? [
    ["Todos", "cinefy_vods"], ["Séries", "cinefy_series"],
    ["Filmes", "cinefy_filmes"], ["Outros", "cinefy_outros"]
  ].map(([label, id]) => ({
    name: `${label} · ${channel.name}`, category: "genre",
    url: `stremio:///discover/${encodeURIComponent(manifestUrl)}/Cinefy/${id}?genre=${encodeURIComponent(channel.name)}`
  })) : undefined;
  const seriesNames = (channel.series || []).map(x => x.name).filter(Boolean);
  return {
    // type "series": é o que faz o app abrir a tela com temporadas/
    // episódios (séries/filmes/outros do canal). Com type customizado
    // ("Cinefy") o cliente ignora videos[] e abre um vídeo qualquer.
    id: `cinefy_canal_${channel.slug}`, type: "series", name: channel.name,
    poster: channel.background || channel.poster || undefined,
    posterShape: channel.background || !channel.poster ? "landscape" : "square",
    background: channel.background || channel.poster || undefined,
    description: [
      `Canal seguido no Cinefy: ${channel.name}. Para assistir, use as abas Todos, Séries, Filmes ou Outros com o filtro ${channel.name}.`,
      channel.bio && channel.bio !== "Canal Cinefy" ? channel.bio : "",
      `${channel.count || 0} vídeos`,
      seriesNames.length ? `Séries: ${seriesNames.slice(0, 12).join(", ")}` : "",
      channel.hasFilmes ? `${channel.filmesCount} em Filmes` : "",
      channel.hasOther ? `${channel.otherCount} em Outros` : "",
    ].filter(Boolean).join(" · "),
    genres: [channel.name, "Cinefy"],
    links
    // Sem videos[] (decisão do Luciano em 31/12/2026): o card do
    // canal é só a introdução dele; o conteúdo se vê nas listas
    // Todos/Séries/Filmes/Outros com o filtro do canal. Com
    // temporadas dentro, confundia com uma série.
  };
}
// Criador extra já resolvido (slug -> creator normalizado), só memória
// do isolate: evita repaginar /v1/creators/relevant a cada catálogo.
const extraCreatorCache = new Map();
// session do login é um OBJETO com os campos de plataforma: com session
// como string, a API respondeu 422 com validation fields
// ["session.platform","session.platformLang","session.platformTimeZone",
//  "session.screenWidth","session.screenHeight"].
const CINEFY_SESSION_FIELDS = {
  platform: "web",
  platformLang: "pt-BR",
  platformTimeZone: "America/Sao_Paulo",
  screenWidth: 1440,
  screenHeight: 1200
};
// Sessão obtida por login automático, só em memória do isolate (nunca em código/log).
// sessionId é o identificador gerado no login e guardado junto ao token para
// eventual reuso nas chamadas autenticadas (só memória; nunca header/cookie/log).
let cinefySession = { token: "", cookieName: "", cookieValue: "", sessionId: "", at: 0, validatedAt: 0, me: null };
let cinefyLoginCooldownUntil = 0;
// Diagnóstico seguro da última tentativa de login (sem email/senha/token;
// fields traz só os NOMES dos campos enviados, sem valores).
let cinefyLoginAttempt = { status: null, error: null, validation: null, endpoint: null, fields: null,
  response_keys: null, set_cookie_names: null, token_extracted: null, cookie_extracted: null, at: null };
// Diagnóstico seguro da última montagem do catálogo de VODs: só contagens e
// NOMES de campos (sem valores, sem ids de usuário, sem token).
let cinefyCatalogDebug = {
  subscriptions_count: null, subscription_keys: null, creator_keys: null,
  feed_creators_count: null,
  videos_by_author_counts: {}, fallback_videos_count: null, metas_count: null,
  last_error_status: null, reason: null, at: null,
  user_keys: null, subs_metadata_keys: null, creator_id_is_uuid: null,
  raw_counts: {}, payload_keys: null, video_keys: null,
  dropped_live_count: 0, dropped_normalize_count: 0, dropped_duplicate_count: 0,
  creator_id_fields: null, extra_creators_count: null,
  following_endpoint: null, following_status: null, following_count: null, following_keys: null,
  listing_truncated: 0
};
// Diagnóstico seguro da última validação GET /v2/auth/@me: status, NOMES de
// campos da resposta (topo + 1 nível em data/user) e erro curto redigido.
let cinefyMeAttempt = { status: null, response_keys: null, error: null, at: null };
// Diagnóstico seguro da última resolução de stream: status/chaves por fonte,
// playback_found e host do playback — nunca URL assinada nem token.
let cinefyStreamDebug = { video_id: null, detail_status: {}, detail_keys: null,
  watch_status: null, playback_found: false, playback_host: null, source: null, at: null };
// Cache curto em memória do isolate; nunca guarda o token, só respostas públicas já normalizadas.
const cinefyCache = new Map();
const KICK_HEADERS = {
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
  Origin: "https://kick.com",
  Referer: "https://kick.com/",
  "User-Agent": "Mozilla/5.0 (compatible; Stremio-Kick-Addon/1.5)"
};

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept",
      ...headers
    }
  });
}

function withCors(response) {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type, Accept");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function unwrapData(payload) {
  return payload && Object.prototype.hasOwnProperty.call(payload, "data")
    ? payload.data
    : payload;
}

function isSafePlaybackUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /(^|\.)live-video\.net$/i.test(url.hostname);
  } catch {
    return false;
  }
}

function getResolutionLabel(height) {
  if (height >= 2160) return "4K";
  if (height >= 1440) return "1440p";
  if (height >= 1080) return "1080p";
  if (height >= 720) return "720p";
  if (height >= 480) return "480p";
  if (height >= 360) return "360p";
  if (height >= 240) return "240p";
  return `${height}p`;
}

function parseHlsVariants(body, playbackUrl) {
  const lines = String(body || "").replace(/\r/g, "").split("\n");
  const variants = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line.startsWith("#EXT-X-STREAM-INF")) continue;

    let uriIndex = index + 1;
    while (uriIndex < lines.length && !lines[uriIndex].trim()) uriIndex += 1;
    const uri = String(lines[uriIndex] || "").trim();
    const resolution = line.match(/RESOLUTION=(\d+)x(\d+)/i);
    if (!uri || uri.startsWith("#") || !resolution) continue;

    let url;
    try {
      url = new URL(uri, playbackUrl).toString();
    } catch {
      continue;
    }
    if (!isSafePlaybackUrl(url)) continue;

    const height = Number(resolution[2]);
    const frameRate = Math.round(Number(line.match(/FRAME-RATE=([0-9.]+)/i)?.[1] || 0));
    const bandwidth = Number(line.match(/BANDWIDTH=(\d+)/i)?.[1] || 0);
    variants.push({
      label: getResolutionLabel(height),
      height,
      frameRate,
      bandwidth,
      url
    });
    index = uriIndex;
  }

  return variants
    .filter((variant, index, all) =>
      all.findIndex(item =>
        item.label === variant.label && item.frameRate === variant.frameRate
      ) === index
    )
    .sort((a, b) => b.height - a.height || b.frameRate - a.frameRate);
}

async function fetchKickJson(url, fetchImpl) {
  const response = await fetchImpl(url, { headers: KICK_HEADERS });
  if (!response.ok) throw new Error(`Kick API returned HTTP ${response.status}`);
  return response.json();
}

async function getKickChannel(slug, fetchImpl) {
  const [liveResult, channelResult] = await Promise.allSettled([
    fetchKickJson(`${KICK_API_BASE}/${encodeURIComponent(slug)}/livestream`, fetchImpl),
    fetchKickJson(`${KICK_API_BASE}/${encodeURIComponent(slug)}`, fetchImpl)
  ]);

  if (liveResult.status === "rejected" && channelResult.status === "rejected") {
    throw new Error("Kick API is unavailable");
  }

  const livePayload = liveResult.status === "fulfilled" ? liveResult.value : null;
  const channelPayload = channelResult.status === "fulfilled" ? channelResult.value : null;
  const liveData = unwrapData(livePayload);
  const channel = unwrapData(channelPayload);
  const livestream = channel?.livestream ||
    channel?.live_stream ||
    liveData?.livestream ||
    liveData;
  const playbackUrl = liveData?.playback_url || channel?.playback_url || "";

  if (!livestream || !playbackUrl || !isSafePlaybackUrl(playbackUrl)) return null;

  const categories = livestream.categories || [];
  return {
    slug,
    name: channel?.user?.username || channel?.username || channel?.name || slug,
    title: livestream.session_title || livestream.stream_title || "Ao vivo",
    viewers: Number(livestream.viewer_count || livestream.viewers || 0),
    category: categories[0]?.name || livestream.category?.name || "",
    playbackUrl
  };
}

async function resolveHlsVariants(playbackUrl, fetchImpl) {
  try {
    const response = await fetchImpl(playbackUrl, {
      headers: {
        Accept: "*/*",
        Origin: "https://kick.com",
        Referer: "https://kick.com/",
        "User-Agent": KICK_HEADERS["User-Agent"]
      }
    });
    if (!response.ok) throw new Error(`HLS playlist returned HTTP ${response.status}`);
    return parseHlsVariants(await response.text(), playbackUrl);
  } catch (error) {
    console.warn("Unable to load current Kick quality variants:", error.message);
    return [];
  }
}

async function getKickStreams(slug, fetchImpl) {
  const channel = await getKickChannel(slug, fetchImpl);
  if (!channel) return { streams: [] };

  const formattedViewers = new Intl.NumberFormat("pt-BR").format(channel.viewers);
  const title = `${channel.category || "Ao vivo"} - ${formattedViewers} espectadores`;
  const streams = [{
    url: channel.playbackUrl,
    name: "Kick - Automático",
    title,
    behaviorHints: { bingeGroup: "kick-live" }
  }];
  const variants = await resolveHlsVariants(channel.playbackUrl, fetchImpl);

  for (const variant of variants) {
    const frameRate = variant.frameRate ? ` ${variant.frameRate}fps` : "";
    streams.push({
      url: variant.url,
      name: `Kick - ${variant.label}${frameRate}`,
      title,
      behaviorHints: { bingeGroup: `kick-live-${variant.height}` }
    });
  }

  return { streams };
}

// ---------------------------------------------------------------------------
// Cinefy (integrado ao mesmo Worker; login automático com segredos
// CINEFY_EMAIL/CINEFY_PASSWORD, ou token manual opcional CINEFY_TOKEN)
// Sem sessão: catálogo retorna metas vazias e stream retorna streams vazios,
// sem afetar Kick/Twitch.
// ---------------------------------------------------------------------------

function cinefyManualToken(env) {
  return String(env?.CINEFY_TOKEN || "").trim().replace(/^Bearer\s+/i, "");
}
function cinefyCredentials(env) {
  return { email: String(env?.CINEFY_EMAIL || "").trim(), password: String(env?.CINEFY_PASSWORD || "") };
}
function cinefyConfigured(env) {
  const c = cinefyCredentials(env);
  return Boolean((c.email && c.password) || cinefyManualToken(env));
}
function cinefyAuth(value) {
  if (!value) return { token: "", cookieName: "", cookieValue: "" };
  if (typeof value === "string") return { token: value, cookieName: "", cookieValue: "" };
  return { token: value.token || "", cookieName: value.cookieName || "",
    cookieValue: value.cookieValue || "" };
}
function cinefyHasAuth(value) {
  const auth = cinefyAuth(value);
  return Boolean(auth.token || (auth.cookieName && auth.cookieValue));
}
function cinefyHeaders(value = "") {
  const auth = cinefyAuth(value);
  const headers = {
    Accept: "application/json",
    "Accept-Language": "pt-BR,pt;q=0.9",
    Origin: CINEFY_WEB_BASE,
    Referer: `${CINEFY_WEB_BASE}/`,
    "User-Agent": "Mozilla/5.0 (compatible; Stremio-Kick-Addon/1.5)"
  };
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  if (auth.cookieName && auth.cookieValue) {
    headers.Cookie = `${auth.cookieName}=${auth.cookieValue}`;
  } else if (auth.token) {
    headers.Cookie = `token=${auth.token}`;
  }
  return headers;
}
async function fetchCinefyJson(path, token, fetchImpl) {
  const response = await fetchImpl(`${CINEFY_API_BASE}${path}`, { headers: cinefyHeaders(token) });
  if (!response.ok) {
    const error = new Error(`Cinefy API returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}
const CINEFY_TOKEN_FIELDS = ["token", "accessToken", "access_token", "authToken", "jwt", "sessionToken"];
const CINEFY_COOKIE_NAMES = ["token", "auth", "session", "access_token"];
function safeKeyName(value) {
  return String(value || "").replace(/[^\w.\-]/g, "").slice(0, 60);
}
// Só NOMES de campos do JSON de login (topo + um nível em data/user/session),
// nunca valores — p/ diagnosticar onde a sessão vem na resposta 200.
function loginResponseKeys(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const keys = Object.keys(payload).map(safeKeyName).filter(Boolean);
  for (const parent of ["data", "user", "session"]) {
    const child = payload[parent];
    if (child && typeof child === "object" && !Array.isArray(child)) {
      for (const key of Object.keys(child)) {
        const safe = safeKeyName(key);
        if (safe) keys.push(`${parent}.${safe}`);
      }
    }
  }
  return keys.slice(0, 60);
}
function parseSetCookies(response) {
  const raw = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") || ""].filter(Boolean);
  const cookies = [];
  for (const entry of raw) {
    // getSetCookie já separa; no fallback, um header pode juntar vários
    // cookies — separa só onde começa um novo nome= após "; " ou ", ".
    for (const part of String(entry).split(/,(?=\s*[\w.\-]+\s*=)/)) {
      const pair = part.split(";")[0].trim();
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      let value = pair.slice(eq + 1).trim();
      try { value = decodeURIComponent(value); } catch { /* mantém cru */ }
      if (name && value) cookies.push({ name, value });
    }
  }
  return cookies;
}
// Busca recursiva (2 níveis) por campo de token em qualquer objeto aninhado.
function findTokenInPayload(payload, depth = 0) {
  if (!payload || typeof payload !== "object" || depth > 2) return "";
  for (const field of CINEFY_TOKEN_FIELDS) {
    const value = payload[field];
    if (typeof value === "string" && value.trim()) {
      return value.trim().replace(/^Bearer\s+/i, "");
    }
  }
  if (depth === 2) return "";
  for (const value of Object.values(payload)) {
    if (value && typeof value === "object") {
      const found = findTokenInPayload(value, depth + 1);
      if (found) return found;
    }
  }
  return "";
}
// Extrai a credencial da resposta de login: token do JSON (recursivo) e/ou
// cookie de sessão (token/auth/session/access_token). Se a sessão vier só
// via cookie com outro nome, guarda nome+valor p/ enviar nas chamadas.
// Diagnóstico traz só nomes de campos/cookies, nunca valores.
function extractLoginAuth(response, payload) {
  const cookies = parseSetCookies(response);
  const setCookieNames = cookies.map(c => safeKeyName(c.name)).filter(Boolean).slice(0, 20);
  let token = findTokenInPayload(payload);
  let cookieName = "";
  let cookieValue = "";
  for (const cookie of cookies) {
    if (!CINEFY_COOKIE_NAMES.includes(cookie.name.toLowerCase())) continue;
    cookieName = cookie.name;
    cookieValue = cookie.value;
    // Cookie token/auth/access_token também serve como Bearer se o JSON
    // não trouxe token; cookie "session" vai só como cookie.
    if (!token && cookie.name.toLowerCase() !== "session") token = cookie.value;
    break;
  }
  return {
    token, cookieName, cookieValue,
    response_keys: loginResponseKeys(payload),
    set_cookie_names: setCookieNames.length ? setCookieNames : null,
    token_extracted: Boolean(token),
    cookie_extracted: Boolean(cookieName && cookieValue)
  };
}
function redactSecrets(text, secrets) {
  let msg = typeof text === "string" ? text : "";
  for (const s of secrets) if (s) msg = msg.split(s).join("[redacted]");
  return msg.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[redacted]").replace(/\s+/g, " ").trim();
}
function safeLoginError(payload, secrets) {
  const raw = payload?.message || payload?.error?.message || payload?.error ||
    payload?.data?.message || "";
  const msg = redactSecrets(typeof raw === "string" ? raw : "", secrets);
  return msg ? msg.slice(0, 200) : null;
}
// Detalhes de validação (422) de forma segura: só nomes de campos e mensagens
// curtas, com segredos/e-mails redigidos. Aceita os formatos comuns:
// errors/details/issues/fields como lista de strings, lista de objetos
// {field|path|property, message|msg|error} ou mapa campo -> mensagem(ns).
function safeValidationDetails(payload, secrets) {
  const sources = [payload, payload?.data, payload?.error]
    .filter(s => s && typeof s === "object");
  const out = [];
  const push = (field, message) => {
    if (out.length >= 10) return;
    const safeField = redactSecrets(String(field || ""), secrets)
      .replace(/[^\w.\-]/g, "").slice(0, 60) || null;
    const safeMessage = redactSecrets(String(message || ""), secrets).slice(0, 120) || null;
    if (safeField || safeMessage) out.push({ field: safeField, message: safeMessage });
  };
  for (const source of sources) {
    for (const key of ["errors", "details", "issues", "fields"]) {
      const value = source[key];
      if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === "string") push(null, item);
          else if (item && typeof item === "object") {
            const field = item.field || item.property || item.name ||
              (Array.isArray(item.path) ? item.path.join(".") : item.path);
            const message = item.message || item.msg ||
              (typeof item.error === "string" ? item.error : null) ||
              (item.constraints && typeof item.constraints === "object"
                ? Object.values(item.constraints).filter(v => typeof v === "string").join("; ")
                : null);
            push(field, message);
          }
        }
      } else if (value && typeof value === "object") {
        for (const [field, messages] of Object.entries(value)) {
          if (Array.isArray(messages)) {
            for (const m of messages) push(field, typeof m === "string" ? m : m?.message);
          } else if (typeof messages === "string") push(field, messages);
          else if (messages && typeof messages === "object") push(field, messages.message);
        }
      }
    }
    if (out.length) break;
  }
  return out.length ? out : null;
}
// Validação da sessão exatamente como no código antigo: GET @me com query
// completa de plataforma, Authorization: Bearer + Cookie: token=<token>.
// Em 401/403, uma variação só com Bearer (sem cookie) antes de invalidar.
// Registra cinefyMeAttempt a cada chamada (só status/nomes de campos/erro).
async function cinefyValidateOnce(authValue, fetchImpl, { bearerOnly = false } = {}) {
  const auth = cinefyAuth(authValue);
  const headers = cinefyHeaders(auth);
  if (bearerOnly) delete headers.Cookie;
  let response;
  try {
    response = await fetchImpl(`${CINEFY_API_BASE}${CINEFY_VALIDATE_PATH}`, { headers });
  } catch (error) {
    cinefyMeAttempt = { status: null, response_keys: null,
      error: "falha de rede no @me", at: new Date().toISOString() };
    throw error;
  }
  let payload = null;
  try { payload = await response.clone().json(); } catch { /* sem JSON */ }
  cinefyMeAttempt = {
    status: response.status,
    response_keys: loginResponseKeys(payload),
    error: response.ok ? null
      : (safeLoginError(payload, [auth.token, auth.cookieValue]) ||
         `HTTP ${response.status}`),
    at: new Date().toISOString()
  };
  if (!response.ok) {
    const error = new Error(`Cinefy API returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return payload;
}
async function cinefyValidate(authValue, fetchImpl) {
  try {
    return await cinefyValidateOnce(authValue, fetchImpl);
  } catch (error) {
    if (error.status !== 401 && error.status !== 403) throw error;
    // Variação única: só Bearer, sem Cookie.
    return cinefyValidateOnce(authValue, fetchImpl, { bearerOnly: true });
  }
}
async function cinefyLoginAttemptOnce(path, body, secrets, fetchImpl) {
  const response = await fetchImpl(`${CINEFY_API_BASE}${path}`, {
    method: "POST",
    headers: { ...cinefyHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  let payload = null;
  try { payload = await response.clone().json(); } catch { /* sessão pode vir só no cookie */ }
  const auth = response.ok
    ? extractLoginAuth(response, payload)
    : { token: "", cookieName: "", cookieValue: "",
        response_keys: loginResponseKeys(payload),
        set_cookie_names: parseSetCookies(response)
          .map(c => safeKeyName(c.name)).filter(Boolean).slice(0, 20),
        token_extracted: false, cookie_extracted: false };
  const extracted = cinefyHasAuth(auth);
  cinefyLoginAttempt = {
    status: response.status,
    error: extracted ? null : (safeLoginError(payload, secrets) ||
      (response.ok ? "login ok sem token na resposta" : `HTTP ${response.status}`)),
    validation: extracted ? null : safeValidationDetails(payload, secrets),
    endpoint: `POST ${path}`,
    fields: Object.keys(body || {}),
    response_keys: auth.response_keys,
    set_cookie_names: auth.set_cookie_names?.length ? auth.set_cookie_names : null,
    token_extracted: auth.token_extracted,
    cookie_extracted: auth.cookie_extracted,
    at: new Date().toISOString()
  };
  return { auth, status: response.status };
}
async function cinefyLogin(env, fetchImpl) {
  const { email, password } = cinefyCredentials(env);
  if (!email || !password || Date.now() < cinefyLoginCooldownUntil) return null;
  const secrets = [email, password];
  try {
    // Corpo principal conforme a validação da API: session é objeto com
    // os campos de plataforma (sem campos soltos, sem query).
    let sessionId = "";
    let result = await cinefyLoginAttemptOnce(
      CINEFY_LOGIN_PATH,
      { email, password, session: { ...CINEFY_SESSION_FIELDS } },
      secrets, fetchImpl);
    // No máximo UMA variação (2 tentativas/requisição), só em 422 e nunca
    // em 401/403 (credencial), para não multiplicar tentativas contra a
    // conta: adiciona session.id (UUID novo) dentro do objeto session.
    if (!cinefyHasAuth(result.auth) && result.status === 422) {
      sessionId = crypto.randomUUID();
      result = await cinefyLoginAttemptOnce(
        CINEFY_LOGIN_PATH,
        { email, password, session: { id: sessionId, ...CINEFY_SESSION_FIELDS } },
        secrets, fetchImpl);
    }
    if (!cinefyHasAuth(result.auth)) {
      throw new Error(`Cinefy login returned HTTP ${result.status}`);
    }
    cinefySession = { token: result.auth.token, cookieName: result.auth.cookieName,
      cookieValue: result.auth.cookieValue, sessionId,
      at: Date.now(), validatedAt: 0, me: null };
    return cinefyAuth(result.auth);
  } catch (error) {
    if (!cinefyLoginAttempt.at ||
        Date.now() - Date.parse(cinefyLoginAttempt.at) > 60_000) {
      cinefyLoginAttempt = { status: null, error: "falha de rede no login",
        validation: null, endpoint: `POST ${CINEFY_LOGIN_PATH}`, fields: null,
        response_keys: null, set_cookie_names: null,
        token_extracted: null, cookie_extracted: null,
        at: new Date().toISOString() };
    }
    cinefyLoginCooldownUntil = Date.now() + CINEFY_LOGIN_COOLDOWN_MS;
    console.warn("Cinefy automatic login failed:", error.message);
    return null;
  }
}
// Garante sessão válida: cache do isolate -> token manual -> login automático (1x/requisição).
// Retorna { token, me, valid } ; valid=null quando não deu para confirmar (rede/5xx).
async function ensureCinefySession(env, fetchImpl) {
  const empty = { token: "", cookieName: "", cookieValue: "", me: null };
  if (!cinefyConfigured(env)) return { ...empty, valid: null };
  const now = Date.now();
  const cachedAuth = cinefyAuth(cinefySession);
  if (cinefyHasAuth(cachedAuth) && now - cinefySession.validatedAt < CINEFY_SESSION_VALID_MS) {
    return { ...cachedAuth, me: cinefySession.me, valid: true };
  }
  const sameAuth = (a, b) => a.token === b.token &&
    a.cookieName === b.cookieName && a.cookieValue === b.cookieValue;
  let candidate = cinefyHasAuth(cachedAuth)
    ? cachedAuth
    : cinefyAuth(cinefyManualToken(env));
  let loginTried = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!cinefyHasAuth(candidate)) {
      if (loginTried) break;
      loginTried = true;
      candidate = await cinefyLogin(env, fetchImpl);
      if (!cinefyHasAuth(candidate)) return { ...empty, valid: false };
    }
    try {
      const me = await cinefyValidate(candidate, fetchImpl);
      cinefySession = { ...candidate,
        sessionId: sameAuth(cinefyAuth(cinefySession), candidate)
          ? cinefySession.sessionId : "",
        at: cinefySession.at || now, validatedAt: Date.now(), me };
      return { ...candidate, me, valid: true };
    } catch (error) {
      if (error.status !== 401 && error.status !== 403) {
        return { ...candidate, me: null, valid: null };
      }
      if (sameAuth(cinefyAuth(cinefySession), candidate)) {
        cinefySession = { token: "", cookieName: "", cookieValue: "",
          sessionId: "", at: 0, validatedAt: 0, me: null };
      }
      candidate = cinefyAuth(null);
      if (loginTried) return { ...empty, valid: false };
    }
  }
  return { ...empty, valid: false };
}

// Retorna o valor mesmo vencido (stale): quem decide frescor é
// cinefyCacheFresh. Meta/manifesto com cache vencido é muito melhor
// que 404/fallback genérico enquanto o rebuild roda.
function cinefyCacheGet(key) {
  return cinefyCache.get(key)?.value ?? null;
}
function cinefyCacheFresh(key) {
  const hit = cinefyCache.get(key);
  return !!hit && Date.now() - hit.at <= CINEFY_CACHE_MS;
}
// Rebuild em background deduplicado: uma montagem por vez no isolate,
// registrada no ctx.waitUntil quando disponível p/ não morrer com a
// resposta. Sem ctx (testes), a promise segue solta.
let cinefyCatalogRebuild = null;
let cinefyCatalogRebuildAt = 0;
function refreshCinefyCatalog(env, fetchImpl, ctx, { force = false } = {}) {
  if (!cinefyCatalogRebuild) {
    if (!force && Date.now() - cinefyCatalogRebuildAt < CINEFY_REBUILD_MIN_INTERVAL_MS) {
      return Promise.resolve(null);
    }
    cinefyCatalogRebuildAt = Date.now();
    cinefyCatalogRebuild = getCinefyCatalog(env, fetchImpl, "", 0, "", "", "", "", null, true)
      .catch(() => null)
      .finally(() => { cinefyCatalogRebuild = null; });
  }
  if (ctx?.waitUntil) {
    try { ctx.waitUntil(cinefyCatalogRebuild); } catch { /* ctx inválido */ }
  }
  return cinefyCatalogRebuild;
}
// Pool de concorrência p/ listagem paralela.
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }));
  return results;
}

function cinefyCacheSet(key, value) {
  cinefyCache.set(key, { at: Date.now(), value });
  return value;
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.data)) return value.data;
  if (value && Array.isArray(value.items)) return value.items;
  if (value && Array.isArray(value.results)) return value.results;
  return [];
}

// Total/páginas da listagem, em qualquer dos formatos comuns da API
// (topo, meta ou pagination). Sem metadado, quem chama decide pelo
// tamanho da página (página cheia = pode haver próxima).
function paginationInfo(payload) {
  const sources = [payload, payload?.meta, payload?.pagination, payload?.data]
    .filter(s => s && typeof s === "object" && !Array.isArray(s));
  let total = null;
  let pages = null;
  for (const source of sources) {
    if (total === null) {
      const value = Number(source.total ?? source.totalCount ?? source.totalItems ?? source.count);
      if (Number.isFinite(value) && value >= 0) total = value;
    }
    if (pages === null) {
      const value = Number(source.totalPage ?? source.totalPages ?? source.pages ?? source.lastPage ?? source.pageCount);
      if (Number.isFinite(value) && value > 0) pages = value;
    }
  }
  return { total, pages };
}

function text(value, fallback = "") {
  const out = String(value ?? "").replace(/\s+/g, " ").trim();
  return out || fallback;
}

function imageUrl(value) {
  const raw = typeof value === "string" ? value : value?.url || value?.src || "";
  const out = String(raw || "").trim();
  if (/^https?:\/\//i.test(out)) return out;
  if (out.startsWith("//")) return `https:${out}`;
  if (out.startsWith("/")) return `https://cdn.cinefy.gg${out}`;
  if (/^(videos|assets)\//.test(out)) return `https://cdn.cinefy.gg/${out}`;
  return "";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function rawImageName(value) {
  const raw = typeof value === "string" ? value : value?.url || value?.src || "";
  return String(raw || "").trim();
}
// Thumbnail pode vir só como nome de arquivo (ex.: "<uuid>.png"): monta
// https://cdn.cinefy.gg/videos/<videoId>/thumbnail/<arquivo>.
function thumbnailUrl(value, videoId) {
  const direct = imageUrl(value);
  if (direct) return direct;
  const raw = rawImageName(value);
  if (raw && !raw.includes("/") && videoId) {
    return `https://cdn.cinefy.gg/videos/${encodeURIComponent(videoId)}/thumbnail/${encodeURIComponent(raw)}`;
  }
  return "";
}
// Avatar/banner de canal vêm só como nome de arquivo (ex.:
// "<uuid>.png", confirmado na API pública de criadores): monta
// https://cdn.cinefy.gg/avatars/<arquivo> e .../banners/<arquivo>.
function channelArtUrl(value, kind) {
  const direct = imageUrl(value);
  if (direct) return direct;
  const raw = rawImageName(value);
  if (raw && !raw.includes("/")) {
    return `https://cdn.cinefy.gg/${kind}/${encodeURIComponent(raw)}`;
  }
  return "";
}
function avatarUrl(value) { return channelArtUrl(value, "avatars"); }
// Arte temática da série (escolha do Luciano: arte buscada na
// internet p/ identificar a série no card; banner do canal ficou
// "sem alma"). Mapa extensível por slug do nome normalizado da
// série; URLs validadas com HEAD 200 image/jpeg em 2026-12-31.
// Sem arte mapeada, fallback p/ banner/avatar do canal.
// Arte do card/meta da série (só card; episódios mantêm thumbnail
// original). Naruto: thumbnail editada do próprio canal (escolha do
// Luciano), sem info de episódio, servida pelo próprio Worker.
const NARUTO_CORINGA_ART_PATH = "/artes/naruto-coringa.webp";
const ATTACK_ON_TITAN_CORINGA_ART_PATH = "/artes/attack-on-titan-coringa.webp";
// Arte otimizada p/ card: 800x450 WebP, 46706 bytes (62276 em base64).
const ATTACK_ON_TITAN_CORINGA_ART_BASE64 =
  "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";
// Arte otimizada p/ card: 800x450 WebP, 52812 bytes (70416 em base64).
// Embutida porque a publicação via push-files só aceita UTF-8.
const NARUTO_CORINGA_ART_BASE64 =
  "UklGRkTOAABXRUJQVlA4IDjOAADQCQOdASogA8IBPpE+mUkloy2sqtTsQbASCWZuaD2stc3lRbhD5kbSbPZrzzRv5n5R9svGvr7+N/nf3T/MD5kOMe2f2z+A" +
  "/zn/B/wf7qfNfu87L82LpX/yf6L/Rftp8zv+f/6v9n70f6T/tv/P/pP3/+g79dv+z/kP9t8Tv/F+53vu/eP1Mftv+33u3f9n9vfe3/a/+X+0v+y+Qn+w/5P/" +
  "6evD///eD/d3//+43/S/91/6PXs/dr4d/6z/0/3R/7/vYf/r96vgA///tzb+X6Uvj39N/yP8R5E/kv23++/xH7xfA/+6/7/m77M/+H+39Uv5x+i/53+T9n/+" +
  "B+1/mH+e/1P/j9Qj8y/sf/D9VaILp//4/9N7DXvN9+/7n+h9Qz73/z+mH2s/7H+O+AP+nf23/ieWj4rv6D/t/tD8A/9E/vv/m/zfu2/5X/2/23/C9Zf6T/tP" +
  "/n/rPgP/nX+D/8v+W9uH//+8b98fZq/elJK/xoBmDX/fY8/eYo/yS84rVuT/lefjQj2GYYbWuw1+yoqynBMn1lI21fI+hFUBD8v8EsLq9yQxpLVP3J8fAfZv" +
  "IyOZCp83Y6Y2JmkcOIRMkGVEhYIm8dwvikj9tHt8WRbddmmFHjoHsFDAi+oZLuTmBwGfgeDCRdau3CZNFzPhGrZubncdUAE2w6yPotCI+/YScYQ7tD3jJU7K" +
  "PygRfe0V+FL1xQey5NvBl8uLH8Bzykh6kMGzU+gAqAIQlTOS1iz0zAK0IyxZzdsIs8vTY44J/t/eKn8gyDEcZlc0McOuNFYX7VjMYYsq2X5LAux/0zx2iz2n" +
  "fHdbDbJCmDnemuGt7VbPGXogGKtmQfmKLo4tVkrAKIf96r0bXKPvtluOXxHSFa6BoyJMF6evITBPwnQ8ieP4mo5lc6tzks+j9Q6x8Cz/NV9MnvxE0gDgfdT+" +
  "dmIsJs9f2po/JoGleuRt3u5IONpGGADO41UGLse3TN5Gxppb31SGN13in3a0Xn171BZd/UlnsuhKRTOOFIk+OP6Mhf3ezY3pfE9LYCWQmwVd6r+u6/pF8Igk" +
  "2NTfQdmymTvOj/Ho+30pHJS2GKMlJeirroE5l/Smc5TwKgb1m8GqHqGduT7der3PbhJH+xD/oNAgVXVlJgmbRzue1dtKuv48eLyC6bj4yC91uxWjmTa/3LAs" +
  "MuqOBy/Se2rJ0MM4LDjtocUfBbk7PyH6o0oWdInSAp+csEBrP8nrGtw1Qyvmh3ZIY8Cf+bGZ1m7BRWv9IgPHuQuIulEP0RBD6sh/wN7jantKEGQc3jMmhchA" +
  "qeYi2OY7eIU3prPvldLjMJeGhyaqPY33One2o+irdIEKbGljSbx3ZRIWZc5jFylxxhqgIk7hMhf+az4DEp5VwbloHXChn0Ld8jTBaAwpUPA3sUTBth3bS317" +
  "R9eyWzglE5AbhYLoAtZDxloX/uHLzuzzN/r0Qeu7vqjJgBV7uXpELw1j+2qO2nwPyYlCRVmNYSYwVbGEQ+s+rnrrrBaUG5I71rew/WFDupGcy7JAS1rdbm3G" +
  "LiE2TO3NpYPz9pzZESeS6rZbuTqDX3Q1QUioC/a9iyqhWSox7v2s6Y/HZiyTgb4hqs1PvAjcAAYGL1qVUzJIRC3GMGdnaWgwKog0ZtIf/8kqkoimW39niSJ1" +
  "Zt1xrf2+IRfNcvRB9wt7xxd7uOYFe1vETTM435PJxEcoAcsGKeApBRlT7Mbcph3gav2yO+zVBrOils6J2vhSRILRkMYy0ctBvu5pykGfldPxDQfdrCRtiEmZ" +
  "m/sEOd2lazk38u4NRtdui53xKl4BxJq4wxf1ud70h8yefNOOp0NGKTX7wRfKwnYNemV3zO/pjpXW77cFo2h0Pds22TivdLwWeJCx21PCgB+nzJ2ziRC7FHgj" +
  "yZX1rAvK3Ka+ARmivmtobLH+QZlYQ0sWo6eaG39l4A2INF6sFa8gvfnG7FWNumRyexPjeXRksG86cFTn/LPypvmyjnT2lPBmxHIwNVKgkSdSsa4CIDKpBtZq" +
  "iZHLr2z5LZjjygctk25l1vKRhyhoXJJD6lFdBtQN8YgDARD6E/e3xMOPhV3VE+dfm3757S2jO/kCo4kCKzIGj6V/e5kl8b0swrUm1gM7K4hqOfcYt1yeBdWb" +
  "P7WZ/lN4+e5wR77+okSb4yvWSh74glhQb4NB3o8pmMzw6VgqrJtbqJRpq/L6CdjzStnDfAhwQrY+Ct8aEJ8MU8eKjxjIsCNBFA/c+OW8H8vyNkI3fsetGa4e" +
  "pRra14ixFl6A32uUK4v+wCnaTyq9zvEc2jQmI5iR8lbQDUhhV5NYBBk2eQzSLpfc6Pxsf1KGN4XdIJxa3Q3YxzV5jVYyi6xgwxQrCq/dUVHxMMfVTVqAZrNh" +
  "gJDyX63RukOiUTDc0/t75zHVQwo3OFZpwE7FnphVFn0oEgdjTS+fzA91aLjye77pZzsbwBh1lf/1aZ5vumj6tZxCajw8P2jw4+aRA0UKWHCCOqINRI+Atmjp" +
  "RH10ciDewseJl8tnuR7/SBZgKi50WrWXRmJJQo/50sKXW/+uJwBIWT0bYLggMdDNmCDpPufxIOApxsKA2ozPsgX0CesB56TyeUGRbQhe4piY5DKBp8GPfVgN" +
  "MOtAMMj170aonYSrjBlV9Xtuxv8BOEL39n+YcMM1cXcaQaVZRV48leWGpglAa8Iu8mo/J20hFsHNPO8NVlLf7+jHCtWnUm3WzBvNSq/BrnChx1hBzFQTb+fu" +
  "PjHa6ruVBALgAGjCTE0xzGN7ot2CpXc+xgRSGdLJqm5eK6+/z7XD72grWrUTzQFE8W9tD7eE6rAoEAhbX29Go2Fuov4pmjR+Qr7hx/p9TfPicltY3SZQ1aiC" +
  "eJ5Yy+g7fVJv6ZfQXYPlOoe5/kOP0qpt09++xqfnz+aMF+1FvuAYfhVdJKHAD5hVY2EVaUyI5XT9htn4vnTV/TyilMsRzZPNkUY2lD4hEVHUfH5c00SDk8T/" +
  "daeQJ5XSBeoSEw+hvjX+cGDvVtdDLSNi7RcHcur64OhkCnjV666wHBAypRMWxWpYWaBneQDeGh244MqwkZX7YixoZabRVpQrPn3hJepvu9bHNTnUasUFbzFl" +
  "C9SIbTfTDWcxYlGG058i/qVmXYePGQ96PKEsu5f5USY6P6m01ssEU1uWSRHNk9ZhORiQzY9DuQpa4dmnZS9rSgD75O2SC5xaT8libFosqWggEJBwSrIKc2Ax" +
  "4UKrzZRd3jCrAXpsSqlsyG+GDoX+4s2NTyWLcehY3A5Hx/ptmzj6362/XxWzv9Yv5lLpF5L2/kISVuZyXrx2WiAWx0medF3gDO5M6/w0DtKPWSVXv68IVU7v" +
  "paCYBlqPv5KmJejjdEFXVm1WBHzgUNCIObhW4DSI8G+C8g5sX/D92f/vReIZ2flAr96XQ9sFAwc4UhNo7jm9/cMeLoL0ZmEkDP1vF1a45cRSmtx/nvAyXwVX" +
  "GEXca4dk37Cjn8W7z923E41/BumvdETOBSq4O1bz9MhAgmIqdO01ZZVrdx7i4lMD82ivxFkNfKkxhNgmmPkUa2ZzxrmhwWNok7BAF1fLj8S94vLrmNnSgV6E" +
  "DMYsbDCGTK1SfJL79RqQuBHSujJaErTtfstIgjLgY334WbL+h6aeRvkDLl/wQgjk6oL0kzJ1reuAnFo8wNNoUJ+4G+ZERCrnRIaruttVDp70XSZdvkK7DmG1" +
  "KFofsmaUb2FhcsdJkslK7CAq3eNfp5cxz0vS7e/qWeJ2ISELePRTF+bRMNcS/8AQhtUdz4+Gov+aqKJRedCgRDCwralVD9xOrWk5cv2zHrW0ilnoItxdXwJd" +
  "OXPPi6KFfAghYZKRaPY9DefZjN3Ax7kjzSzUiwUvLImIayma1yVL07pdl0DpVXV2MSowAnXhN2I4MHZsnz4SLhlU8/7UQTnBt1kpl5ao9YaiK/fdQUjUn4+9" +
  "IMqFPYKgq+HwYk34kTfgPwg8NqtR81hHyZm3mHALbsScbuZ8SSftLaliHn6s3fdwcEYpvONFLyU/AOZxuX4HFq378YvBoijE5C/wpzDsdF30pb7bWnQ7FNGq" +
  "+CFG4kF1wYOaOmkcE03b/6STOap0J7lyDhQy9pe5e2sI3yQkkHW6FzSWII5zvA2bgW6ztri2jLd+/jHAhERX0BlZwtSEnCJ9NAlZeUlifYGthjKuAX6br6dc" +
  "M6yfv//XDUrBYCv9GmXKYPDwI4zmUDawLCveZO23tyHBdokYmwDxtT3br7H8pkg2i3YbH9tOeFNdnmDqZuQFMBugNuGJIqVoNZr3LgNyDCPuUI7MMbg6yBhs" +
  "+/mwvkVGf+ADD/Jfnh2SMuaqxpcorWoFhL+HVzTKp6S+Ma+Wc0uTPwlOn39qQn8YzLKgcgIoKdMSzsnhVfJ05QGibL+nGBHYGg6hoQagBL7TizN/x4fS65J+" +
  "PLz6RmoJ/gsRPkDkJdorer0nWVMTD3U0cQqAZzD7EeFDeKR2U33KmIOVmRvTQIVie8slpRaNb+TJt842VJ2HZLJH+ywGXyIUfaO2DTDiBg41aov14XUTTHjF" +
  "xDPUsfugtaRnBvFVt2eAlcoL7GLCyElgdfA0b99X/Fb826HkRxfblQeTsFVMVuKiwV1iA6csFpABgux0v9H6LAb22EH9jod7rc7X9xtPA+70Zwe30JlZO5oK" +
  "bsPgKf3++Bh/w/xVR6iD+C0nN6VL/eMnXRJqlB4GtKx2EF6p4tM4hhEPL1xb5iIBIB7bHp2aN43NfhPzIFt9M7uadawA1NNLYzLbkYYTev+CjsL7LbhdtUA2" +
  "qICI91JLLZpcL15soZYTjmTgAKbarB41pujtfWYDJR1iRVuQuWhDaERrZHwSSzoJTWtNT6bw9srgSD47CkWui5zZxwC3NHE44E/afDUNctGkP7gHd9bYGx0Z" +
  "WFzJm2M204UA8TRLpcr3QCqnNuajPYm4ur6CxObrUGZyajG0hi3os8GjAUC/uihAD5tyYIukHjw5cnmnoSbvG7BBjcJZ2PrbBK8PDCG0eYzxTSJ8beGwTAFc" +
  "DosVoWK458MIj5Fuku1SFOlvVWktUMbgu5psjd7B8+roJZZQZEoKPqhpIpVpeCGR5kM4UvwndlnLHsePxdJfLa1hvkJyE9ViDSddaI6E3n+R2/5Xn2H2g470" +
  "SlC1pFhRA+DQ0f6X9OSXd6SQSyO3pcx9pSQEyMAO6RQW9tGFIMKSKnpSwfoGLoOKLSc/s5FgukD0+dbmSA7PM6IYLMP8h4Jaa2J2goNFPGTgAKNJ3KDH+4E2" +
  "Ss94D4XYa8kG8HV+vFkGAd1NG1DYirSK0/bS0OR19uXurs7gwV9imK1m1awwiZp/+IzmQ0jhJB79vtYcNCkpEicd6BiYB4K8slUJssJsFtbJUUfY/bHNWqV6" +
  "sckNjijunp4IU5Uu8m5Go7rB+rIeetkfPo/2ejZkg8I9bO33BwXJ0PuDltJD5g3hakWEFR5V4U7ImXr/Z4Wf1f4WwTejmjtxZcOUC4ebWXOhYBxLVRZ9qlYM" +
  "Zdwb0Fy+kBaT1jmkPKfw7uHo8HhHZ7Q5nwdgPWdaZDjzpRhm9kVchnUN6BHkhe23fAo81fP2DBbd8To8oB7bp/OFsah1KW4fObjd7VsnP/8nMQB+cBKzy+GD" +
  "HJDFIHWYv5lARQC1xz+dejmKoqL68qaApqc3E/cnsDw1exw3kh20Xjccg+8qFxVXAL6HnbEisBX73fy9fQJfTZmBrRGRIn1tDGxhqk3IiwbLaE+lemrrHApN" +
  "C4DJoSu8QDaLhtWF925W1//P/DPnqBTZopo1mNomjdwdqejuNS91+wqoHOhgbeiYprpn3/dfPNxsQ7MeVGLf2ltB964tDneIyCk7N1CE8YdjLty4XbaZH70j" +
  "gOCWdEqJSZsXCFgDg/lxhlRSId5N6PCf7NfBx5MS8Gri+3RXCyVh3LqQQgKaxr7jmloGPCXOvMy4obcsWG1h2IpttdjjPUCx3ch0yvQLb+RJxzk9rqqYixNM" +
  "GoTp3vVtEyObhhk9TkzdCJEKWllafLq6zEIKUklcYGinoswdXiUHQVBAKpNGJ/tMS4u3lL+HXE3/InyLUp6TmaSY06/+X+y/1Wno7x8u7Gp9vKv6Qfy8idZW" +
  "V9Sc736b0ejtZnmkxS207aP+sMqOUg31/5nUn9IzdRLuZR386oLZexeSSC+4gzBnNqgELBUW++HYTOv9pQO2vA5+mn4Igl4/xNDMtg62YPJaUnG4MfarG1v2" +
  "kPFHFrzFq3q355h+xyKzPSoDKXttcjnsdNffqXxr0P/tWEe5FaCVmSpsxZmBWhjYju++egNurNV61YEUlIe12YXe1PnwAmfX2eIKd/F+KiKQOJlO8NB+9/59" +
  "dHaInUAnlqT39NMVU1qiUa3O33xvLd0KJUPtrWhCpi71aPFZQkO40TkgJNPaiG2wUr6x6e7UlTv/VpsWN54p4Tjgv1gkoYYCuB1e3xh6sgS494//8xtfThBP" +
  "pmD8/GnV45Omzdzo/6LETMQEw+Ab3QuC0imCCDeyvWgpu7V+DOyFJi8CGus6c/adtkGfOcp750OsGYi45EfAPF8+MdLZt30FZQ2spSbJtExUPLXG8cOQf3Ub" +
  "Y7nslxvoH/jpEvkkg9oJzVXVAvPsL/bCvrENtNFnoNER2HeumA5+QrzD6fkm2vlxr3B16qVG57IedHmTZkbd347Of+4pA1kU9iEf/gUfqwtuybK8GqL7ndn6" +
  "oqQ4dOsVnzxOX1VRpQJeLrHVcUgZONt2Lxhf0ywXjAyjAGw4Y7YnAEYaXvtUrHsZJYfhgBMSoc8XLCD4qawGX4mDycF2oXkjQOD6tNeA0lfegAxSbto2goPV" +
  "X+FOcWrcbsRtSvqfAZfWKaO1F/jTXUf7d5LGaHIF6bIlUsXEZbKNa2Y5uQ05p7D5ItmSmJtAyX5ie0afqTk8i/YCGDCoeYd/056y/4t+JCL6WiM4B1yygYDL" +
  "p3NJ0dwhpLVHbzy1JKqj3WmBhVb/32n3XVslbuojZupfCsalaIw/MM0WROUJLJjsbTePj7l0aK0bCGdudYYOnTBRPorHXXnE2lKc7kYyxMhkFV2hAKpIaUcH" +
  "EfpM9/8sxRcZABEPMMYBm46CcUGIt27WUeAmRMwq2Bw8g+YxTKF6ofw615o0HBGFR34Sps/7VLzDWLCa8UqBaDH0OAMrlMdVPMQdsk/tO5RB/ba/VxiiT/pa" +
  "LjeK9bAYlE4MVVit/1K6uf8nII5iGJXPZ1KFGww1e/1HYtRSTg/9cyncjjJcwYZakbtv3tylk3HAb5j4ipDkVBZagxO8ZKDkMHk4K28axIyBpzuus+IsFaOz" +
  "PjtFTM1wid/QRxzrUEXJxNFyxBJKB2jaZ/U8I3sQd8lmeKSeTz10YXIxc1d9/+M7Qu90UoqA+5oCMc9Xy2lkJOB5SvEhuEW7TjdcI4gh2sGl+i3TvQ7fC24Z" +
  "RItFy9t3i7f8FBLxOEFvbl7y+BmuPdjbmDFI59VUxr8q9YXFbHg3F2Ofw32PyOBb+TmzRyROF/u26CwGAWQJC0ANEATu2zs3P2J1h1cX5nfA9Gxl+Wu3jXlm" +
  "KFA9vYTi6XQnNEdHG48fIwmDkKg0iL+UFif2Hrow/Rptzfxb+dXxNLSTePIHh1kME7WPHvZ16DtlVNpU7vJ2VpcpvtW75oiHZ3xp/7UEJT/VWMi4BeymFYOJ" +
  "92xOC/kAmE0MrdRWV4m1KY6NDP8SMd88onuG83tLBwIMrC7O5g2VJr3nwfC1fHm9l/Uk+Bqjk0BVr2IT2/9xQ41gysdewV0QnAvhRBdmL5WjCEiBjpyAI3v1" +
  "HureODDCLN9/k7en623gkZHhwiNtRaTPJ09PPxY/1g8Z3mgOccKWi0V/AoeMIxL90U6qSJzCyfElo3DwCa6T3TqT6hks3nHIGOZmF0g2EUJANQif/XXvlFiJ" +
  "bit9V6tb1IUX2iWjyEIf+tf0Dt4ynV3rr/P/1xO8TQZJHd5ce+AcYTjJCTWhFLKwOCPLme4XvUktDTPw2+c65RiIS7wor4lSWN+Ubb0DDkwZCoYJYUpeAzm2" +
  "a+rXLs+elWG6cGZ/d6k9jAr/ZoDnIPwFu++32+MDS2uEtRku0hCj1zr7LPSXGwOJUWXNfNBJPWBAMWJi89JSGW7Dr3YBBp4KP3PwV/3NJw+ct/ZmGfLV2WtE" +
  "a2tAVGnWI8JUnYhHG13hg277A6f2FCZZPzZEF43orF6G8vlHyR0Ojbq3Bmi/Um2P2pZn7aT1ulmfsALcy1in6hBNjTug3dSNC+6oiXBWIWlDfIGNOibSq35j" +
  "/oVUv+YmIYaHg8VT1V11VRGet00GJdWj/90SeAZVaa5IuwOc5CRcigAA/vBhJGrWrSffiZTzNdKPY6OP7eWVKDTEt4GvBD+yRoW69US4OIKv2jh5hWIK8E5c" +
  "fL+gmfyLptEAmP1r1HWlwAVrWn76dotkYlhefvqIGpATtfJrQhtOF1rGHayXIn7nXylcvDAa0Hg7srWRSYSPo6frs8l+YyNSVuOMzRIGMSKZpGxFZGMuFRXd" +
  "bIRFCIwbZKoB7ET5hUEXp8CMZ7tHL/MXrx1UEl0LuxcqJaL0DZYLxp4CDA8sQJz6iitJp8Pby4/RtRlRtaqSf7mQjufBzuTZRk4NTa6QhmqzEOoaBXhrazIw" +
  "kPS/sHlpL5m5gilm/BRRsT8JJ/GP3utyhkHG1ORedAZV48PR+sXWlEfaASn4yt4YbcTsBRrtbvdymZyFSPaxSAsINPMkUgpp2uxLIDK37zM2Xhuf5ZO5DTUj" +
  "qjeqTV6O1G13SfFQhuHM1HOfDCdSSz8+b2b+eJkKTCx+gPBAJ1tuj5Z8wFyo9HjomLbmx95mtNTSxkMhZOE7my7LpHqwxyuk1aJc0LMibd7ImVU5pL9a3VUZ" +
  "TPjGAhj4F/hBH+/ykA6DuFQpcdl+vqDUI9kbeQJEznU6ecW+uKbVxlfipR9i34VxkqabMb1vjCGyrOaqE+GhPtk2//0KaGNyFeG6z3BaXNr1b/K1fDfXxzdh" +
  "Fezy/DcOwvi/1bSBA3FmHZjCXEoJEh8zyQsutvOtWX/2uwdMTymJuq6zzSZQ4ehT2+TgL8clx8Jyxhj//uT+IMWHYFsGpIAQjVrAshF+9I6wL6L3FABXN25v" +
  "2fD8Z25gjgAnUUuvw9R5C9uuoQFSA26k0QKndSVfrHjk63FmlGnWsKSZwatD3NVam7Gjklk5k9O8mHPloyjtZbiqYVdcnKm3oN7XP85nAe/qmNztl59/gK4F" +
  "N2Y4X2o1/gXqO5l2rO1biJH/BPn86xPVNIZqCBlmhzNt2Ys329yVsMOYJdHAPOK46ROFji/xU4eAiAs7lpUqIK7bZF11tQoqJLQryi2Hn2PlwmdvPDXIZ0E5" +
  "+sWB8+dE6PdEB7WKHHMnwEtl7mnOAeriyt9QJjQfpIf9JqM7llmasKufkVsu4J0/QwTb+sTsdNYavf2GqACd8C+vvJKyoCeGmDdQbM5fiX5W4kScQr4Z1l+W" +
  "XqpYMkyyh7/nO+hF8+PG9fX3UDj6Ms1OEpbIvSEaTryrGUwkBNrvGPDFgHNx9mqAoFnGA/AdLZlgg8xlhfVTcRbOYJG9U/VIgPm7eFi/2X3eOKneojliv7BM" +
  "nFxU2vole0v7yRC2WAWl8Sq9cbW0XpK6nokyer13+8IyBGyvUopCMcV3ok78eYLt54GPHnv0KvciwhE1BupRNbxZKtSkhfJrl36yObZr77kNlFwDF26ZfAOz" +
  "vP/NdRCsIUDbNcUCAM9yB7DSDNboLfnX+bOSLSNSbncqX/cjsGbPCJsfPOlh+nWLDX9oTi3iT50PpB/nWiwpJ9W6MkBjaIgsGWPk7JnrRYugoSAAgzElISXq" +
  "JfC+5KeSlgfevy3R0mhyU1YzpXwKwqZCanraDAIWsws347lyZ8jhy/BuPeweTlFQTUV/oGaGpZf+Pz2s2YlP6EtLDSDhovAWWTnL5WqhcwyWmIBrzTM66c3k" +
  "XtczewwZf5G46ziBU9FzRJG4fpuLzOrfTUL6ap4PkXNYFTmxzhlPxOeodpIDJNzTRkgxf6fZTiW9SSpd7FVD4gbUg2EF+mpfGIUPX61JKRUKdPZV06foXbTi" +
  "aK85ZDumW6/JgcSmbDhMNd9bfUzz23X7q3/1t78T0Py6Y6OCGquqJRvMuPW7N+e/ue1PY1XmAircScIE+3FyErFkdwhIgl66mLy139Mfbog7S9Ej8ZPyDd7z" +
  "Bx/3sJghjq4tNRIKD3Cb/UjJ89eXCXB4UOXiroS0KzcpAGgOxfBCT4N8AVDqfRcUrpBfcE7wdUdqx7K/VoggeI9mPwq8tEzwltV4zkLfmDraejAL8i1iCsDR" +
  "OFOTB36xdXzIeF3MTZ1JC57SKRBWJA92B+0+f6DlQ5qie4vOOIsXid5Ig1WPsPKXQmcjKHX6ZdtD2xm3nO/W1Rbf48TEApg/gwO/xmXCcZw2uQH3TWkiBWNz" +
  "urICLWaxD+RD6oVKX39hBSIEJpvm6y834VhcHaFbMLLWlZ9eR6ACWIVxZZ+msLSajQEGPXDiw1SITP9Kp4mZJB29sbkValu7sXFoo4GyLJqxh1ShLPUnhWKE" +
  "NmmTFIeT9BtqxPBZxnTo+7+IbvE4silK7TeKNUCbbRU1xZXajoJ0WYrkAsAenwUn8RIBpHRqxvG7XQE24rlWs1SVwDEoJCqnG6PKZkvY5jI4CT/M3kjCSITs" +
  "FJ4mgWT6lb9sB0WSMlfhbWLnqwF5w75k544QmJJnTqseh1DcRSaiG7/jIm5jAG1FzRYYICdqicw4bsPe44EIwGatKwlPNyw3/5hGnlwCAGtK3MWTznk8Odum" +
  "ugo7YhRWOjX68Z4iMA0Gw+fJrb8Mm9PkJsq/IZvatoAS+EqN1pXA1RHMMZW9X/Wc5moV+BXENSg1ej9HPfz/eoDCe7heK9VV1otvciOAlpXCwgTXDSBBC9L4" +
  "Mg5ZLF6E0gRPhYaKuL1sYseOdit84Tu9+V9gg6wzTVXVrll2tLB8+jPwC1uCyq/1HoTRy4/NRmnkgAd+ppggtgLWtYAdhSgsEWJTgfN7bXxAhEcUJOJFhmLe" +
  "eTlXNChgaQI9sBc+JIlBdnT7kwB+wPkwY+DzYyVCs67m08BRrsarI4I2P8suJZNfFf9EQVipKgEyFwvN9zU0YINzOiMixJCNfut1LTmtB2yXEt0zwsEr5zf6" +
  "N7862HcZPw92kqfMQVMv5bF+9vb8/yUcvXVad9e9hNzPDJydzpQbZeYBfjwmsNecXLPNC8nKMPy1mBxHmv1Psw8xXKEE4U4H25BWajGtRURf4p4R7gyGn9N2" +
  "aQaup8buxi0CsvI2hOxKSYs6slJK3aNx3mbt15oi6bQbcnlEY9NS31kbcaOBTvAucqEViHIj8Oc79VZvzsuvVf1Coj7GGaQhWUpS1Aw+2lYDNClkS3nNHEnT" +
  "NpmVW4IS2vgGVq836JwYma2wV7ccwvN7w7FZbpmPiS7VXbQ3x5Ivxy7XUodYUEe59/ai0kMErpQHfrURzmcwfbvA1y7y5Clc8o5mZYeTB3WlF6i8UDBoXH4h" +
  "gojmCAxnq2x+sJdZuj/tQmSUAgPTqo/vE3In9rq8R7WXAGBByhyDIWrJrDRGna1oSy12NcbaengoDBd9ws73goqw3XLX3JhxqdZELW4lIbGPVjmcX5ku6ch/" +
  "9icluLp/lX1b+oVKCUcQDnXuIbW/emF0SWQpDN25832fIFlHu27QYNiRC43RqpODNnGRhsn77t1UPhFJhkZ31PwpBhDqw1EVAzIg85yCPXBWQ4ubDueCvpD0" +
  "yTnoQU2LMblAvcWmZwCpagcTejN98K3+U/J4lkQ8RinKjXkC38C8qwkAA+UMteC1ZbI6Ug6fiYvddHcfOWakIwqkDVtYiYvodDTIjIMiFC+WIkmejsyr8u27" +
  "dsCcEqHcv2z0U8QvQThgT46pxK1qag3Lgg3qTp4mEJ59XLf2IqoWjhllmhZMfdlLAomsmp93ljZ7XFymRAedBdhO1EHrVU+4397l9gB7JzfbMP7SHll2BfGa" +
  "6JaRx2UQn9s6GpgNoVXm6zpLQLDdOklOb3Jr8Zxsj0YLzNHg35CJrrWPVncC049H4KDkmjkg8s95LThPj4syBF4lFoduUXgaz3UfvMluHEGjZt0QvYHd1lSm" +
  "fHG8ixuCpMSemvZIqXV55oDIKChzPcjPfa3On7r/AoB/oRROHhSDmw5yx20xqREm25bUUu41ud0PdKAvIwzXASyEu1wKvhel49JMGYho4nXxA4TCrzYoDTBB" +
  "Q2az6PaiUB2pUux90JyWbQ3Vx/Z8x+TTZUxJmYlyNzBx/KDCK7WJQ2gqgFRfLmpOZk4kCTi5zIja6U+5s/nKxZQOMF0w3KnGVJJtglK3SA1+Y1KgT0TzyO5S" +
  "BSYFgYm2KQsBQDQRfIKEshj6bEtSQJd/i0QasbVIIxDrm/7j1OeIb9s1B1iV8smabF96iuKVjUbwWfT8YzuRdQm5Naxylj9OgoARx44rw8OA55SJWQxHpVLu" +
  "kYvNDcUMtjePvtrpXhcQ3dO0dlNRF+DYao2oqsOMAioqbp0Nhp/2HJgn6FesokwsgA0k5Qx+5PbRKU6V0rRhZsjGTWSoDIvPkp8mX/PDAmh9m3wkFoVm0U/s" +
  "bhSHlsPgCqOhGRLhvOq+3iWxhjORwWkOPO82845DQe28kTsBh4/YxdoBiTWfzqrDhIeqTHAeBMlEaIuGqUhOz+wGZUTPrXPwJqFtMw/f8dzCzjIW5sH66Yk7" +
  "q9DfL6MyNwphgyKbmG3rrnsZQZMunhpN075mMjdLzDpcrpzCvBI2JhacyXsp5IO7e42fJxptNAxRw0TnEr+TvZxS76jlp2giRKJWyyyujGgI5O+6sIuU8oMY" +
  "G2QrRmI6X6CtPdWBMpcdXjS+m3b5u+ZKt9TezVMcYaE1KfOQSugnW1B5yNS2dGmJRfRxwjZUfFo5pRYMTPRbwu0g7+PsweKwBUTHv2B4ZoC+tv08F/pLtvjr" +
  "EpytKuEF4DMw45LOK3ZPj6Fv+o8gOG6qaKv890fsArOdYnzKMQ4GGPNQro/kQxxD/98sCn1KS77mQm1TKr7HPY+NUxusmE4CThxWQLTgNHADkVMLk4zKaKlC" +
  "h3PZUtw1+/17D4yJqXmfgffLhd1JdWQBLs9JGhYrDYq7rzotCwpj1nMpcMZy9c6cFayYEqGyQs/+5dvYJN5xZtyIL3zmUX2DrnqVid9PCM8qM2kUcczS8gHA" +
  "iDNiWwhFXdAGPvTzutK6kIquh8SC2oCpVEbBGaC5rvExvpJgvY65YEza2qnGDWZWFdscSDp6KUm0209kCTbI4Ns2R7wT4BtfG4kBhNLhQ8WLIgWZY4aknLST" +
  "T9MvufUXkQM8tQz8Pv0boP8uE5BFrcGq+TQ1IetQCZOEHfvA2xX+IV4vV12w8eYmmh11sGKXUSHhkTQlAGJ7sOH06nsIiMYGcyZsEq0oMrWi1glUVSje0utj" +
  "btkT0eO2IVEoouDQoPXDTjBKGdSLlYCHMVixUQf0Z+C34SUaWJvkLsMhsQrcA5d8CKKQGqPvQDnE22+angfhdlbXxdSonkRxvbgU1aaw3kL2ahCY9d2jateB" +
  "neMGJo+nHUUQuc3oWlNU3+bAv87c40UTI6TPSt8eVybd+Fdo+ZzwhEhNntQjq7QGNVk0uYqRPbeoZWWxwNuEgOp5e6JtqShMopClcrnC/ljCN0uISQ2eopsf" +
  "vKJ1QfMSVOMqRmB7kQkwLpI9v/i43ShH6+DQ6UOpCpaoNANSU/pdwbRSEjR/TbpKbbifi0aTEE6zQ9KmhAexXi1NyJiC0YEH1p9P3C6HzjaCm3bWCMdVlKMk" +
  "qDaqVmVITAKF5DNiXuEVR6eEGuwFiakf0aETNaiFEMQGCXxVJuyOGjTicU9WIjSWavWw5+mlEiwnSaXORiY6iyU8G32MNiprM6WdRU/VH4bPYClzOcFWi9qk" +
  "uG7q2mwW4eofG50+bG2aZfBfVnHDdVYbwy77zViSW/YwH8sXGTsNQV9tuKhk9hDoaaltP7pz7PquWcM/3w9+kCY98v/QwF0SOUXlV8z4nOvkihnZb/2PqaU7" +
  "SBWakvMwTD6pNOqervKOFfBATtkYdcRXyJxFX/g/S5JWCNSXhPR478csvtCvx+zs0pFw6w7OtLgCHmIm2h8q7QFR3lXB2sSoPOfFxz/0H7a755r67KxJ+g8F" +
  "QWsdVvXwMTCtKQBb3vrs6T9Xs7lP2wyIDnnNfveLyBBHMj6Y14HV/8pvv/O61kUAfg25Fp37VYH+wK3Xj+kDO49Cq3IMVIF8DnTvIc1qRctZzhOgJI883jzo" +
  "XMqfMS2fzH9gdB8oWkcxEX25gFbqI4VfOfzGv8QjuQoqqbBSvriSN4xCdAvHMa7G0lAm15wcpLoS8T7jCu1n0e7xn3Avec29Oh4PArmLoyn5kfWwqIIm7kFr" +
  "ll3Kjv+brm4EZY6rVcionHjpV/e063mbLfTXNXqxyhTg1uBeC9wwlOIW+74TKqnjV4VU+rVkWc/YWCFnW/I5EUzi+2HpOxY4udc812y6dnraK6KYpzYGQdan" +
  "iaTLw985zo1Oc1DSMc/vDBjJOTijNxyvyUBrmWYQkTIwvn+DHTDUqNR5TDlyVdMDru8nq2MEKy6hGYoh+X1bZv9Ay+CLehXgqmv9fy94C7tAnrovK1vaC5R4" +
  "/f4CLd6nCI2uTRMmIA3K4wRdzcRyQtdLxpVuNrBTO+1LtAPGvInAv8d5IU869AfhpjUXJZRq9PWY7kS8Hw0hCgYx/wYzVMpWgmwWHSG8epdReQlaGbA3aW5X" +
  "6uamI2u2piTqd9FM9wCiauma1CDX+53PFL+aK2asDcYFSuaxxFyftV8yZebwTs14kZ5cEkL1fxJWWHqpceUG7LoP5SO9MLSblZzuZzu9IvnFc+ue6qXLjr/+" +
  "b3FCYK/JkTvhVEvkl6S3vzj8aeUfaBZ7JWHkAfSoWSE+ci0YjPyUHQfb2L1jyrZeHu7W646WfoOo2f1PMSBr8QaFuVLEstoRXJKsdG4gPtbTq/AChkWFyJu8" +
  "LDXiiqH8o/h0XrDKYXZGv1bZSx1F7VpbyEOgOZ+X3yKxaiwAEF49eWv+5KDfbM0+iZn40NNWc7WweNG7N8wAO/p2BgwL3TttN554avJECzsk4aQNCiw0dMQ/" +
  "GAFF8wwECg+bgg0FFcyYaM0SzzO+qtQx/JgVvU66VZZh+VKnHHWBDShdcPprwHekTRc5seEilmWLFhie+zmPtRFMXv9BkCKrCcVjEsPQ566dUqnDkM52LWOx" +
  "t5tYzdzu9mFxn3vanDHlnztFtxrMk525wtkRE3a33MTd/f7TnGvY5juKrTSuCpSvM3+6MkYV5AfMyWWR7ARTwCbOFBsoGBj/3ux37rjWik6rn1LocAuILDHY" +
  "5BKMioL5Xe5nSRviE27v0VKdiYRT7uRMK6kQScWatAFqQxgu2hx1x1NQcmHEh92mySqs1wrz0gVMO8dMdK014qGyDtvavvjnSZE72Taz/W4ftLVq7us8Ltw/" +
  "dxya664g1pvurNhwk+uMUHG0HBBEXBKtfj7EMKwi7Cw+Et95N/Swiaw4noDAg2kjxAOOW9CLawPOCWHaw4/L2/LPJc8eEaU/s4vYKXyTEAQmNmngkRNOLPCs" +
  "l0/T6/90xuM2Fu71O+6UKuhBCWolpJhTYZmTRa6R0XNKPcia8mhV9nlXCHVjM+3S0XGrPah6lpLpK47Moajzw9rETv1yKwSGIRPYcDVVFw/bhunT59WfiesO" +
  "q6RXYp2O+ps1MM2rTwk2MQLom4GXnWmAPvQOPOGKOdNr8gqh4NiFJ9hWodHkg3Xf6bXU4KTITvkLaLK5HZZ2fPHOTcAiCCrK7xzxSMc9+WqFQsvI700E5Vpl" +
  "3CNSZo8S3vikc8M9+qC/VGX9l5sZ+c/fU579hUdu56Xd+a/XOOQOqrxHm5sDUuaz+jiOiRH8oqOH5cY+BwGaE2uQeJ3ihZbs7bHbz2fcWMoxQTtXDFbtQHFM" +
  "fEqIAMIoiz+vqF3fvLsVcSMIQqBWd9gftxtYy5kE/fd/wz9JBrUagKl21+vP4afNiBuYQ875oApAC28lEG0SuiOrrBYeBqEfUv3BtvForX3flMaTWrE6T5Yc" +
  "FLCHnw5AbFwAx8mp3QO7k7p87B0xigHW59zNPhsaOki4rLzOaYxeYvJ01GHVDMvj5X6y6YWdqe518lkxb3ZQaClHI6YhTLBckvbtaaoSsf50xYTLThbW0DT6" +
  "B8uQJX+Eh8/OGgXUHUoF+m/7TrcnvAxivSREp8OPlehJii24uoxHAwPe4VyvmZS77rjLPiT6mIOD3NqVx5acW2wrRTVb4HRXdCNH8O0MrNbXwzlf74m/+Bkf" +
  "gm18av44/H0mf4AZU1VXm/Pq22pM94uJBxJJ6xZOaaDfsY1UKEhZfoUt0IH9AwjiUovubIiIpv15ESVd2oKhypvHn4SJ29TJ7e4ry4VgFtMbkC9tYYpKoVHI" +
  "4hMh3K6snAhc7zZvFgZxB6v5oxDougjuakmArKlzyuOpWd0qh+jw0HWSyWxQbmrcwuXDOK8zwcxwZ1u+d+a+tFoDIsLIBscRbhyLnn7bVyyWc9Sj5T0ygRn1" +
  "gcz0AKLbJh76KVFlm28jWjHwCYdNHoi78EjbiZS5pDa5UU9hktx/xdbULMAtMeeCNr/0/YsMtURphCecM22dH1sB1i/DJFM6qw66RYAePcunZi/L7Y2aHTCO" +
  "tXQ5P760XBme8+XKDOibkN0SS5g38oZvaNF48JT/dyplTrMTrh9VfrpGpv3nVKcCsbS8zGEQGXhld5g0imm8430usTWFVSiiU3LsoA5nJ9zSV76Mvemryv23" +
  "GHajB80t84b7lTLRtI0MIl03GzpdudyM7x2TLp2g/QppCDePNmASSpwS5LBkrDjoCK0FwAd1dKop/Zhb6dUSItjX8y7bJ5j8giUszN6lJFxtMQxDJD6OnUpT" +
  "YgZORZyVGxZEgpDdJCYj0Cd8ZxNjzHKcenOiIYmaQaci342+iNQ7u/6YFDVE53Qd1xwho7ySlJ7u4djo1QxGBFjPyt15PF/t0+am6ReihlpF+J83Tn4cyBGO" +
  "MvdxEDvoCaI6fU1aZbQ4q8BcWedJ7VsLwC+4qoAjuVv4FQfkXEOGOegp3pK7n1mp8VNT03iwfhEaLy2v7FwG/1L+C9tjmLpG9ObcBlKvbEHUuvVsLef1QwOg" +
  "QSyU5+Jb3OVngy1hMYKUJNtyWWevSlnj9AO3drvuGGCGq0Hsy638KAAZCOsiSdZrHeej+fwzYB8KSLZNnCdZkT87nqnSQ7J9DZFc9MbaxFop4ZGNEhlhKImX" +
  "ssBZ0m4aBlQgGVLR52fAD3Fq07c6FiWdrRF1foUa9gpkzViLQ+eBLYRHTlL/mx7knu8NPvmBpZq+PtJu+sbzkew5tAgCZTrFowVM/xu84HUIA/m5cyQy4zpv" +
  "3/j9HRwBzowisa1S5Wwm/JtpNLynDf0hVyFIv7QFakQN1H9nL4hH84vEVs6l3O0PEvBl7YXCllDprRicCMRyWQexrf7YDi9FNkrFdtwedvxUJvdcBKAKPzKz" +
  "EU3/zm3DjwchFaXo5Brb9S5f8EKipmZ51S/q/tibI91ye3uFf2FtMH2vc51hj3p+M0ICC5gn958bTPMENDzbZJ4HsXTdUhDBmgI8XMyQG5Ucds1H9zU/0whQ" +
  "0brw+lNvbDBnzRgf5DcAxUwXKlFsKGBqeuDG06SVqxpGCRCTVOOHjoIWQRjBadm2nnTfRnlD1DvwViGsSlQWYC20cldCCIgGtqezHYJ7jXQe9FHA5UpOMECD" +
  "uFpbEKMMGPjBhGZEl8C9F9BFRzzIZBuGlWrCimIgXTBzXLqjJrNxBqXDzISTyvraoTc3K7UwtXNdaGDqbr2625/4Ox7n23FQMOlh3d9Cl5hIq5j/sSvGYD9n" +
  "YJ0+r0ZA2+Qcw5rhJv03DX7jrEVgawAyr9ULPP1aOp/wKllsMvy+h/+OYnzIcPR17BC1Wx/NS634Cuk+x9pXlwWgDrJKVhZt3gRfzYx/DZN1V9use0ByUJsj" +
  "sIcwhjKiGfBULdFrdgZ2ElnT/+iAnUGDofoZ+4U9kmlf3WujsKvHML0TSyrZKd1N5m4A3L6tb1NYqLohuK1wL2l9SLGro7B15KGwS3Za2/TsKQWK/UKmknW+" +
  "Y5GmJbojeacJVaB4VNvRvPgjUBjIQgochhZVrmZ/ZiMVc1vcAFz8Vbd8VsQbdvWWYpEbS7dNJSwwF4yaDXk3eCwnKwBfBh4jS0IitHY387i47BL0vvD4uHJk" +
  "9rY146MnAfq6Ipj7s1mYZAWttlBGJ6hbK4jbsw6JZxM4pdKtnXuaQ1Zr2cJ683l4gT01F5lxOd5PGgr8eYI5ZTW0Etd0dbCAL8SU91vwwzUZPZAXZmvr41Z9" +
  "T6ueiXabAijSBpC6pavSCZQkfcld2hG7J+MQkma4CK3L3KtMgjijb0sCo7Fks+/KnSSbUQji4kDJ1jRrhxcrdfeWUf7pUN6LgzoUaJqIwiGrL5KYF0M21NcI" +
  "wgbRhZEaMvUjd3oLAVQ3m0MNmuseUkVU/o3/sp7bMQ1p6PL1tpmq4GJivnQz9oTGlm7R/PCVrvVvq7xK9P8IlTe0QKvDlym9LRG7TcmmibBfp5EGZjP3ifs3" +
  "6h0JHWkl26Pv6ZOzXdEYfCzjxMWngg+Y/SMybk4cs/C3U47p1RALhSOGoA24G38ZyTPJkWM7o7zJbiHj5CeweouyUbwDSJfjsTwiWEyDiI4Ucc5aCEe2s3s6" +
  "yKGlLTg7Ya4AF4yR4nmXfxIbesGyL2gg/jxCWRYeIK6LBjyp537UEoDdzYBFu8boBaA2w4MqmDquL6QHr+SAaBIaxTykFaUeGtPGbYVruEWzGcxj8huoIt9w" +
  "qDMvKyBL8JOvokNhbzsmOFmvkxYIYlc5TfNSDO/p7a5lNgDDjp0UF2OD8oiqnQrBGEj+DWFAMc45tfQhGPL3taYuxcPamW9IlhzB9WaDSh7lGxTSObFxRUK1" +
  "Bsftc18cshJfKySmLQr/LrvL9sgBq5gdDI+lp1K7Tp3U/NI0+IcJjXBADNrKbuIFRApfgZFNtQOD/h0s6Pp3ugiW6Vm5E0tdz9Ak81BpQsljUFFiLQnJlsgy" +
  "IHXFpDGYqkPe58MjN9Msr33JfZybgTnYIIyxzKGR7Ww0xcIfJRj1jogXFDf4PcPXR8/0D2fE+r/2hC9vZZIl4Shj0r8kvLFofz7PDecpYOEcIt1Z2kJNbwv4" +
  "J1VN2PeShUEYTwxfkxt3vxDk+vjBaXrdBTAM47pZZxeQ3EJSuykyHZrek3H2+nR6uHUQNn0kOP8jZ9MO3lrNNlhb2NYGMXF/X2CvNT/ePEg4ZRUFVdTnAxFf" +
  "SQIN3N9u8xExHmCjeEsUi32g3GoxGRRojbM+O4bvr0V6/sVnCtBrqnWqA+Bvx9idmPOuIkZD9r4FK2rFzba7Cq/dypnbn/ZvYDEoMKJsxySyiiKpJZq5oKhD" +
  "Umjkcp0Fg7Xb1iT+wex8UXb9TmguHyttta666EjCNz3X68DZ/EsNleKlQ4KaSPorNN5H3QA0Kql4ZYHBu6wNBBlk9EpA+JyokXIwZJMaJ+zkPFUOl0jlSk94" +
  "imm7BGEj3EJt7uFV4VdTreTc4W8x2tzmiYH1MtBMYvShbTsInxgBjFti64bfZr/VtpMImqHGvvDiD1aOkWpHBhsezd99EYSXw7ZyOY3yR7XnnmhDdEL9CL7C" +
  "lzaDVMfNQ8mIU0Ffl9T80fm0JbKr4IVVq4CRtGNmVNjbBfzWioN0pMleDcfK8rvwztj0IIR4IEenbjtCNJuN/WIgGXFTF3Y6X9C3WEjcRLO+FTfuti/FD255" +
  "p/5AywjhTJBlB95FNNfB/GN9WoEdnuOQ+M06kkP0OGemjckk3eLS/rAkrkbFg+tsD1e2ea234XCSWzM4nLntQ9fJOfV8s7oZg7Expx9XcNQ7+lj2c0sD1ZUM" +
  "LuVvP5uDgAKOv0rxzvFAriGFDJKjK6260JiT3sXeEbDsTmDHuqxawRf8qMj8N7R2LFNa1aURaIhggdXGa7TiyXNM/Oz+PCvhqNSS60A/dUBVRARKdgWD1Y39" +
  "zbaT78OaX1YmjZIV7DzM3xRxIyTrKDGgKvii+RA6/6zaL4PyOa9JVZbXNZEr1KiRrgXtO0FyTaCMcBIaNpGoxcvXNs9whXtq5L8sACSDLDGgp5SIwaCGcFu4" +
  "UkAn86LJ9HLu2Dswu+43/wA9AfTc+gu0warcbI78aId2J+r4EaT4pes+JQ+/7XF7Cw5j68DCqwA85ZLoyG3QITIEtxptFXoP7osZxLnRzFZt2QiqojU0pCQ+" +
  "25/3WO3oM5eqvjwVU7A+H4C9tkWHGeUsZFwN+cNXx5HCrEsjff9CgopgUCsQ2LAYdH4LW7Wfr0KXC9vHjZ6ZviF396DmkdUwN4sCGLv1guQlKupvguYSdRop" +
  "VTO2UWHDAo26YDDBTuaC5Uzd2yw21R8wDZKdy81wOlIAQ59HcjlkueKCryJasbglUAFmEwFQM8jymBno5sHqeD79uliJ1yREH2S2b55eLLmsVQR4y27Lt6zR" +
  "BB+7KAMDmFuWyyb4HKDhFU/BzC/hxbrIL/VzyrB481L23+OQsCE93DVGgHn+jbDVDkQfbKeZQuMcvB4d5ph8oOwD4Pp9kCwIvISITpbXGUTXECTYUDjteTq1" +
  "aGMVk5DgJ6/hFHCQrJ3P8fdctp6UD/1poKX7mHieWtU+owvzudsk+QDcbfy6SkVaLZo6IeBR/c1ZBDAfHk1d4etQYnxynhVoqRU5SUr108pwR5DrT0+6ILvG" +
  "hIQfud6vYQfhBPES58JYe4z3wpPnLN3LVJBbxvXW9Stx+t1qs7FQtE48W4Bj2ziRCvtnFz2fFTw0AcpHmgAI5ylBu1BQyjV65+9X7TnidfzXc9kvOW2gX/sg" +
  "fqlXKFJAN5QYUZ0kc70oIBW2iHgwfDVXPe7aXVFU4sTO6ndbFuqgGYfVU0VCSAjMUi25QSe8Fv7MF4jb+/jim7PMHM59yE9guuYqIlDn3syBpHNx3hI3g6eS" +
  "BJk4vBjxOuaXkA4OrLXOKRWJj/7PFaqMA9hK94roT3xBAc7IvhSgdT5kqNIpoBoKVOitC4rendk/S57TNLvW6ic9wH3HZlTyfi+8DMggPPyRhgvn3YsCpjWy" +
  "+Kmj8E7upQLTiTQjV39ilbOsB7VMIEOvP4XWrXQtTMLcyAwckrbrIqbwQnB5lCc+8kOfN/Gd0GgZ/7OaI+p6couUa3jsRq4USFrASs33nZ0Uj4k5NFTIOzfD" +
  "Eb70IUkbwhvoKkdd+1eLBZs/Csl9xvkPgFplGQEamy6G96vuJNF7lOwuY6rGAjB95p/Wy706ncgGg81Z3n3w12Be8w9REoL83uiErfXqQdX0PPHczXI1t38a" +
  "9Mxcw3mJmKmmq0vauJoQwMgGowTOrEOqUvGzGK9o52ItYDLibC2nSALXp0GKyoYAEM2IuxUz/BZwMdw9rlor675CVAMHgnpq85kZIfe3lpXpUPMyw63XSOtP" +
  "deJX6xpzUFmFEtkUJQFdcmsYP416JF8/SRoswE7kYD1drwNjteSmfASvz8NdhezWt08qA99ATrAwiAdhpLHsN9rMd40bHQTLAp5sVE1hW8whHIGwWn3fKrUi" +
  "EBg0o8FPlnFUkU9eAnxk1mCxdqb2j1Q2bBjelPLecLjhdzFiMYyQWEfGN05zjGUJceKeJ+zHvggR+tn3YtYZJuASsH2O1ZExSpi9TXdhg21KZZ+13Bp3iHbo" +
  "oHNtVofRbx+4VfPmwtezHkXIHQg6jaWZFOlik9lV6/0b6H5m5mdzc1Nf8TUrgiphHsEh31vj+j4/HcCjpa16K+VwNIl87VyLN9yx2D3NmdUZRUjJvFZayqO8" +
  "ppaGvbND7dtdiIesISroeoy7/Z0W+Z1iSWEaOXh/nOvFhEXvA3dlAWZmq24o8DvGJWSpzogaOL6MKO4wMz6kQkDI/R4ApFQ/5XoNcVqVLOSqxshp3gyodk+Y" +
  "DfBZunsBFpUXheR8KFGbgKViwj416IHDw3MoMNYBQ+0ZDBgPBcJ8VwSwW8BLpqcPO63Qa648JAtb9G9srf9/uj5UXwyMXUAi8GzVvKctOv+U4+zkOa1JAbRE" +
  "lnvF9g3PrXMZKrsnmeAw6/PQg/VTLEE8SnegkdTCIRmgZmZ20Ys0Lvg/b5CUjCPgiQB/82MsrdK41Dqa4mS1lvUHWRuXJ+N3Cm65Yz7UOfGvA5SUxdvt2MAi" +
  "oabfus6pu6RueuUJndt0Z/f8QNt8IXhYDq4QEBekW7J8hkjIOejOMmSUI5ybPI4ayBjkYbVA2xANrvIVycsUc6wkNay3nNdDEWASszbVIK5HrlwxhybEC7Wx" +
  "CkXLzVb7ITWp+kZnQsNtP37rh22+73M6G5UJAFiiHvp/zeSvjT9v7SBmKR/E7AJyYINSKQWRK9CCDjRUJmORYNwUTf3vg/kKMr52Su2bCpSjK19cwNKZIS7x" +
  "NtB+iR4VFdi1jMxp4Irt9mghfZ5vL61uYHT4G461u4V8npxLDepREcFHfovZFZU6OungcF16HxRZfziC2jfOLfwR8+7iZN7wiiAilxgOxgZLVk96Jms7sYCW" +
  "RasuKXondYwQfTvuUeHq70doHjx4/KrZkpX9hSVMCAu4sgLByzZLTPWHM9YliXS7cWLVTvFauUPfP/8ZwBi3gkliAt2BghYsKEfyX2xqCqbDkdRkeloM0tsm" +
  "fOm+I4xYtIYgsHja97BGyUSMOnEbFcPwECxc0tdpGmGnvZFECih7zDs7S8zqGAfxvSZgvTHDXvECmWDS+0B7V+EqFgpyM3bRD20VGIbw93dpONCeHT4+pXgS" +
  "ol89p3bospirEjJWUAmcSjKeZNYZdQPzAa2GIqiY/qllpE2KLbxR7Znu5eKid7LGu6Jhrnh81SM3IZyHmC4TSSbJOZwXGPgSczgP1p8smcGW7k12ptBkcTp9" +
  "UllKBy0VuPi5qckKAngHhtMzxvA4eUhykf9ucH23/nE+9/UJ7NO+yQaPkGNLeeAFLFh89+7JJyXsz714sEl6eUhHzahbHbcH/Vdm3rrxVT8SCPPAZ/Y7tm3V" +
  "OVrFAizzjKWv5S+O59IxT2eNvgVeGrDFaMb+XHhq7ZGCTA5fn2ScKMr+54z6fudhI00orvQ1eD2G/OM27bvlEi/Aq682cFgPP7z0R6FdNQ6/vKOGMoS4WKE+" +
  "i6ut1kAq31dJdEJD/7/0Xo7S+l+du0g8MowFHkp+VJAABKd5mVAHqGB+nfnyO8jS2odamJjGexXBnxPJ5yfFJFKR8KaB12XkanAABWgsMe8H96/fxR3ouhJy" +
  "GsAvGYmEMtwsDfLUXTGx/AsnsnJ0dlB9zjJY+GsFPFuw69RtN4JU+zW/Q0bg5PSo40kyDYE1d8zHCjt9EZ3H8SJQD3oVl+2tYQf4QLqEWo0hLVOURVOaW8hW" +
  "u6fCN0G4L/7GuveROOzrQ7896xyY0mJHisOzwAPyv0FEV9GIvihDf1+IlGh9WqgCulLG0cEzOMa/6o95EO53zD41Tq091SYE8/keTnEBOpRQtNSCLQ+ZSSyG" +
  "Rv77xmTBngR4Pqkacfz6r0gkPRwPar3nTfj1Ufe0N5yaZkUQZfaZPcgdkTt42mooNe47UAUE7KiWw9vGytXMACg6VQDYzBFj0HBiznoLRwH0toBqJ6GLVvMl" +
  "dtS/RNhtyz2M0f7m6/hZ7+4ET5wz7fWuuVL16dLvv/cDiKQ017YZJoNov0R6OQ94Xsh5JbULEuvoeIGrDFGTOWKQ6O59BdN3WX/GHx1LoTLNE8Ymq6lhJ4XI" +
  "KhLpmop6zRPtBdg7e2/HANEefYHcTP46qQ1uv02hmtVSStxPbeSsB8A6zY7tgWQ4JyUnqNJ9MJmVZ4jjNJ0omHa5NuvmXzdVUJInItgBF63FBAjItlCVbbiX" +
  "iY5Uzml2YgxUoy9cGQph9OhgodzkDBOiga8kM01jAdYxiRAIC2W4mOR54U1AIzk6cNaMTMtLUq8jcKPF6JtJQjYW9fmFPnHACAa6pb1u6h2KB0sFUOI3I0Em" +
  "NGwikqIqN6G+geREJojuoz7zg6vOj+qKPO3AdjnlR209EaSHDKObHkwyCaf1OBrKdxzP9rOpN5ZLYMOkkd7ReIApg1EauKTeY7iAzWgbmk8ndAWCD/keD38+" +
  "4aazOC554TDOnvwve30vNh11kuvO6l5x+TdIoGfuLDJntsU3z3vOmu03Tyb1YTtZCI3uCh7JIZnP2DliQmtmA8FhlrcyHtpOh6DubK3vTjqrewL2mJ7+XG5a" +
  "aPORMEOyCjnyps/qEzfD9ij64x/XQvpqy/vPUWhvB0ygfHn724sbOn8nA7Itg2l2PmZYaDFL8b37G1Q5ue5Uvq9hsvjIk9qN+37SzlX/LVy0kjxKzu2BoZv8" +
  "t1+zzTT7OoSKAtHyJVjHJiTqmiOO/uCAKuth8XZPbX2d8w1zfL7ZuBdT6cDEuD1/xblkPkrQjM0gRxGbwaOko4Exkqe4Mz/iR4TArASmxztRlZWMfeMGw/n0" +
  "+DfRZiLnlMRGl4+tBKR6aZOSfhy75ii/CpnrpL2VwNfj91hCsX90ZUycJAciq2JicfkIQPF10P3yZc2CEzi1bpQLICGOK0fDqzrWtE6QfJIv18w4oYAa6tCG" +
  "1W9kfBsRAzRxkfml5gFXcC+IzZ6Az6nPZQir+Ox3fNv8shWFU6JV81K1t3J2zsinp0NG2tEs6MQpFL+NBYOCqMjQKCx0k2otVoiMnG+Gh3qZI/dv7ODbvXpt" +
  "KUarYO58IJWt3oXv6lSy5/NJdKG9fiPlKuwgiurxbHm7CQTkQq1TdwBr5/MAfD8HsAOewDhKaBIQuBQ37RfBRgjjD7tdKiib8iaKZhNuvTpOonN/GMh6WLI5" +
  "Fr9KMdRK/E13tZpZHdsAiR98pfF1+RpCnLHGnHHhvdG8Qqtc4b4+S+fHSwNaTeOkSxuPS24WUQ2qconjlu0aVRDAREiKXigtSt7WHLwHNt6p18dmps/Ojd9o" +
  "axygBCnKRqXWdC3GcQa94SKCS+qElBSpRs+dYb/+bABLl3PyXs4FADDD6RfD0cC+3oUUMLsn8IfFpIHqkkpQBmwVkPMQPTHtWiH7CWNGFJ7aEd3o+IVTIrmo" +
  "8DcDeg/Z+RjEm7k8rlCWdnCxD6omUsgznKyyjC7+PC/NLHh5F7JUq2JlfbWpnrgarLeoZe6+O5BeCJM01YXDXjH+8twIGdGUcMJf+uyWpWgn4cgCCjid1mGL" +
  "8UCCyGdr0koxM6A/c6LXwtQ8CVdbNPTXQqLUbwlF81LFYhoOH03sr42SQQLQWP3h2u6VukCigL99AyjR7p71HMGG39XFYTmJmUiF58sJk+qoHeyns0ZfA8BN" +
  "4AafAw3VgKRS9KCPtvlxpsxjD0jUrBljoy7DUsdXaAsJ/MkSP2dT7EtBtpJM/D3iJbLchoPMbPgNlnFitPoPSAnkH9VfuJWbrNC3QAt2RNoyZC9qwLwik+Qu" +
  "6FN/a34HnwkdYRG3M5VQbr8u0KbHCUdq8Q3H9Dl5+Tog2J+YJ05nrS1izTEeZLnvDpHZkjbn2mN6OO7ZP5dOmC1ERc6uffAIfj+nN4utPe8eIJJk2HP2buCp" +
  "pvg4kwvAR6hDbii718zOoMrNFcs0UWSbM2JkDj/YUv9lW7fyRMc1f8MV0qI7yXvlw8tx9pDN+N4bFJyIDMWvtpPiQrl/77QZIqhXecxPTmYQPe3JWQpbSHvg" +
  "AneOc402NPqAafWdtJ/NlPpDu3V3CU0X1Duggu/cumKYEAjC/6LKasnRVellp+yDHSAurRwHZvRTxjeTRoANjhQ4aPYYfqid8orBfrCDK+TjSbZUlQaNHZi6" +
  "McC9GPl26OeNccIWtY7dY/6VyjjeQ7cHwbkkO96ijKB05nCiiHjN6miu9BQiCNm5ol7I2EjSTdughAzpQAFNJ1cF4ACaKprIR5cgOPKr0tU4tYYxhVdEgGke" +
  "zv2qwlthZulWhtfVDCv5Y8tz6p2s695RJy92ljDEe3zBwa2JZ+AyZHXi08oxKG1dB5eYMKftDPJz9pt6mnTuYQ4yWF+gTnal0oEay1PW2YXoVbnXq52Ibgzh" +
  "2/u2uHx25GtE7aGWxZggX/Fu+2GfMfkixYsw2vE5QpqocK4dA1CpJq3h/FL6Esfldyslms3tS6iyD/VZXB/mm/Mz/BmhZAQG4u/CF2V65w+lbwBiPgMPUqOn" +
  "wd+Vi64Ki5QcPZLnsN06o1Hkc6xKVgD37wY/9hWarBYiHrk329TuHHHzpBWR2TLtnjIujEWOQhlm3jlJ7BwruXZAlNvEV3wZ6dwCYS6thU6kOI26ZN5iKnio" +
  "EJ111xv06Sp+6abQSSq1oNbHh+3cy91i2LmECAIZwbrl+9nIpuaKCGgw4zQzjdAUx1abCtPabzwKPgYOVMMFlkv7Hy62mHneQWm0/0uPZLi5BdaUnq7Vgh+Z" +
  "F7nX12j7XUzHhgFjG3ghYykDrYSDwRR2zihfKgyQmpJI1E6ev67hyWBEXhcKRQGU6x2L+amqE1CNeiZhewPEetgIMA5MvR5p8UU3AKDd8tam3W27LT84MEmv" +
  "l+538wL66cNsNc7T/Ulpi8ht4wwk5Cx76iQSUmQU9RR/DNWo4woNAUnuI2OzXnaVlQqaVWC+YvI+VPwjtuSxRxfz8hOy3bFJRg446y5rfb3RoQ4asFsELqLB" +
  "0x6L1dcg2z15/jiBlH2IsyTEmYBPc971+ddvdko79CBStUrJ6e2OQVBkJ1ka0Zi5DOjfooDmrVDfTbyXG7VAVKhZllassdqdF+aiqwqEQV5y83nUEVUXi+AO" +
  "yhih+so6FmpvIg/59DcyN0eXDwuhXqMsUaLleQ2gA2vYImLkI4wpW+C87AmukJMG58zRPtGE64LXVyocyCA7gzzwNE4I6duXNLQTNYiDt58YLovpivPQ2qJO" +
  "B5XRXcgK0L0ZYiH4D8d3lqG/8LROLTEwheaEXydsY3yU1SIodqOKMRKUIUBGwIsIJzGCGtYgl70I5ReRHa2coPQ5eD5GvfeYphhiGNg24bGupvnSFQxtZfnl" +
  "DczKxh4sdeI/y7ymySb03Wqg6MrklBA5Uv+DJf4Aypt+yxcnhmo//ykg+oXW5FHZdM59Iitn+hsvPbBaN8NkOgB/fLPoVKJ5Z4kXiRPwMfKgKuIDq5WA+35C" +
  "p65NZLBqMjEBYaE3jfoXZ0ZaMWYW2c6AUHdPrvX+BcN57A9+KblLQXzbx5+Z3rDXBoIpvr8J/4sBUMzHxl9KEywYWwKb9VrvYXH9hfgiQNM//txyezR1R6u0" +
  "j6e2+vFI4zmH7aSJJKwV5ExLjQwAj0Mi3geDtk5sNUnhIoI0zn2T9tlnazRhUg5LYlXdugQifyYq/UhwEvX0/K3dMmG6drK9Mx+UHxwgo8htluHCOQmpnO1c" +
  "EzcaS+AaqqhJKxl+c+BwydeUNgwCKbwa8qNXQsOh+RVJWvfwcp1jb8E+idCAIb8MLJX3zD3y4Bxf421ZJfAlwvQCp4mGYa+vP5Rz59P8H0djomqy9X5nKgyW" +
  "ly8A+wdyGvLXZYBDtcq/61G6HyDR2O43YjCVE2/7XHPzDPsDk9eZSM+XmUwLk52N639IYxWdp/VN+aWQaN5xx9vGA7LUyRgL8zjiQtEiMsw09nwKpda6phmg" +
  "dY4StcnZic5Bk3Cwr9ZRA7eM52lJXwCdS5ehImCb1MmMhFJFSOSuKYRVZwsV3Ht76LUNVlH0Td/oCGe8iXgpK2vKwI6LG5xeeJbGezac/ys7g7xxu5rHHDoM" +
  "/VvfWhSnR6sBrpBE1FejGAJ1AtAX/X1gzwq9jUAvehsp99y21OK9UqAjxscyHOykKxrOz3QeHKz6fUPcfm2xO7Zq2arAi3ClLGgeTGscqmpAobfaWUYA+YB2" +
  "AKhoYvMhm7eekag+NWgoVf93rQdO2pZowO0qUnhVfjVvYVxMJvBYgVPTfy3klcfjUyEwwRQJYFr7asRD/xnf1u2vBlgzdbauhWrpDO5LXwfsSfoS7rsHDeEq" +
  "0A2n9j8zrWe5tEu/ezFEpS/fkKzdmC4dgmDj3vzZlDhxdDJVtoGMN7pE09bF+YBBwfXb+azp63xMEpubhDOeTq5VecyAFVs5grtlHuKT4UwNnEKGcYcsum+7" +
  "eeW5h1QO/k/PamhX3e7jwG518l5cpwraYbRQas8QN1uNOibPCKgfl6l2uAhxoKHjUW0yQZVyMj/n8p+bFGSI90ZOFVxIH1/PDCrK9fp79A5etjK9xsfY7cCu" +
  "KB29ZVGXyUX7tukMR9Lx7KVIuGeyUtsy9hmN0pkV+zo1gnfkd+1aQ8jWo0+FPfuLo3izEvF3YJ/XIxsK5wz6bEnNCihLWQrC4BLZZYUsIN+smcU8BgxUumCR" +
  "mvNmdoPNtDobX+0byKy1HMR6dPdzwUSu4aj3B87pO4l7BgYv3oLffbQdNbTQV/uiRXin1u4wFq3a9HiS1m03WE/1VitjrVTdyd58KLtDmXe7rJODIBxN8MbL" +
  "yDjmX5P3qpwGz/53tXM/FZpMBzhmUm9b+gt8j/ixhb3y9vAnnWaoDYeq69nfLOZKnOnH6HCGLtDePfvmDEP3oR9E9SzMrfxNer2HKKNMhru2lRZiEmKLX3zn" +
  "9EZaSG4E0+8mO1tx94L+URGrwvJ6rww7nhNZiUhmJbZHabla+uuy4vK9eXS0Co3ipq5CUC5C3jK8zXhULvbbBcqDlTKguXHC8QMT+372LJAgBldsTHcZrlyP" +
  "cBrbyXrxykYQB/xsgq/iVcvxY/2wkv7cMBbWvKfbcjQ2p34wlDdGHgOfmzkZXZSypdCt1VfksU78A75LtIihevpg70iLO+jq5Dtxd+MwEWcW5C6Ef6rO8UZm" +
  "m8OizpMBmVnQNpWl0FdZv3wmatQguQRZ3Sgp9n7Xy1xauRoGKxfTy0KaUfcCEa7BWWxP+kODq3UMlQ423Yu4+uru+LlCbdhmg/WvCwb9Zsm4mcvBCLp4kbd4" +
  "k+X9llzjjHIic1jycy2bcw570sepgwF0yZNNeEjep2kpZ4/boYx5KWt5oD4PYW4gww/UvAsg3S3QrXFkJl44Jxv58FKNQh4+KmDlU0iM8Tvwa0iCrQh3Dktd" +
  "/BRW0cKlB4sxxaGWbHU6IBwugA5AxSPrLSL9gmOpBCJ7L8Pi88pfxL2x+C8H9xIXD7lRTdAfp0ZdeG70Zfnvw57qXkTzI6sjOwHBfd2a+A4Dx3UpOtCybAvK" +
  "OvYaErF5fs4SAmpAGgNTT+2f7cgdVz7t5SFyVgvUcjT3Qyvgeg0/0wOZXCgkbYY97DwjNCsOQ+QONvTdxIbrdVivIRlofBGFk5AIXvkN1WyxE5i/kZbK2LVA" +
  "ofSak/3iRrEa7psHSXOYksafOstIGPWBEO5lubFnDuzfFK+yk5sCsLqVhsY220unkEqzrW2maVmKO4+DBnzRSntc15CWAla20ZrXQ9ObX7PJhHFMMp0Xhs7c" +
  "diVYagPO2InUAVYbtqfUaNfI/2fSNGN/TLKbW8hKKoGGTb25XByjmTRHnEv2p/Uujvq5HCbspysSzkxDFcczNmFNDB1g8QdBo7WnqBt801bIgjVQKe1dNDIE" +
  "6wnvtin442ZCPBwylJY8rFcQ+RE00FRqaklMHSFdjTYJgCPdKScQDBSk6fsvlaK14Ke3TPZ7Vd29mM79A4Tgo3WHRxbTANbT5rfExeh1tVd/kbrUm3eBYei4" +
  "ZEb3s/8uLGiCWWjQAAgULEo0gnvAOvojXoliFstzuzpNAeweT/GFQSNB+sWZXLIZN5lZXTquP5nfAim9xG7MqGqjn4xhHvG5Ys2rgA0CFBR55Z5IaDPn62VW" +
  "CKL4u+cVLflZd7Xeu38AIEmwDJSDyxcRHZTAXUgkrpgTAtTG0Cf+Y2S5FkyaIeCvsTO7ODVLueQiZ4Y9eEme59aeTILnIIBoZKdDE/CGaQeP/qRmKGzYUKGG" +
  "0wfptZ2tMvxfcKUSn0Lrf1ndzhOi8rK0sNFzuxU58bz5VhcQ2Z+ErQVCtOJYOBl209iNcWfIyn3P5l4JfHA6BD7OL+VhmCeLP993e7C4a+UHasaTM2Z1fo1Z" +
  "DhuLbBGrkyLoVFxJgDEy7SnhVmi+w9MTiUf77uRc8l3U2+R38tBjy8BcIkowZNc1G/6TEfSvaRfIlcb6niCZe/PJ0XeGsicy3tgGlTh5qfzLCGKc9Tef2T7H" +
  "rwdpz6d7YptzKfYrrES9ZLYbu3AXJ/V9U67pBL3eXnXeuesTCUJdaStZ/mXcxLje0P+cSTJ+s4C/Mw8+mPa1JjRA61h6JiFaegPQusR8OWKeQdGyVRkN71uL" +
  "DSoNsgKBovy4Xk33AyY5S/l/HiGZ7Cgk3OrnHfuGncYr0g2qRP7EWxi5GUbqZoIJleXGo7109YtRdwcxJiLQcua+shZj2KuJthgSV+ILW+QKbdHLVMjZGlAZ" +
  "N5njOhOWjovdcOu2yqDlcG5kzXOMoQi8eMxIFpsrIJzYHLDs7wcZD+KaepcOvyk15RaELKivj+rsn1aNR0CrMeKpfK9/4di+MF+MxQWB7+M+GEHk6OazVPRS" +
  "rIKhITfU9pM5UjPBKMgo+WdzhG15mZGqLwXeLd3q8rlOnsfIvVnZ31qLrY44kLxuM6X3zLuUgwaAfjEZmpsvaKGKAFRAWGBCLjjCs/gXP3IlwxF52BGI0eFo" +
  "TVL/pla7Tmy1E622Bvevvvz+UiwS6sCUXrhJK9IVY+DvHA9rX1E36G/tU3MGJxGX9rdKH0B+knTIg7KmyQYq6fgyfnYAb58dEYTL4J3XA9rVi/R/TiBHn2s3" +
  "8q8z1t5IrZ7OcXF6l4IIf7DPI5YywN6BRDGtleD+7eKohnXqlEpvqyrbyQz1qXmDThL7WpBfRGz7pB9rHGbn8eMQpoQqt000kvk/VWvn+rWpvBcJyzHutokM" +
  "6rFXU7LQnd62JdoZ7BLK9bNfaqupCR7tfTxhTTW2MJUp3ncyVHgzKJ0Im7AgqSU5Du1glM92yQ1AXu5FITg6KKT/pjX1igtaQISrKYAAEzNK0WcMOzDteeOE" +
  "1i75tZs1fenbrOZ/zoGHaPQJVBnFTnABbHmUXenkzyzC740K/nGhgx0ywAThaYDInZ6kTJ+lvXuMd63YS/+4Pb4dokE2tOUeKlR3YcPlp2/rXdSQxV/FrHSx" +
  "4cnxaWN6AZ1P2EoFSQC6G+av6kp5A6pbUk83Q1AybtHGmeMzSb23BcqZ9MI0W1N4QEh1Yfq2ZPB0wlVTZme2SDLbbB0MHRjBazJByqptZLcopp33eIvrX9bf" +
  "oQGZ7j39dBBFtb4HqULVlInJz8oxQOER8QA+VJL+V1F8GU4vdYi7JWhyAvqEVEa1nYP+2Srm/OmphufzzYL0B7QnucO66KSvfszKWLjBkUC7zNBAA9owVdTR" +
  "/99xgJejjU0kP8I8haAN8qbOtLyiud4l9AdA10yvToz/jSNWfYqaR+8tBATl8oHz/0GxT8P4v4mP3RQPAeP5oDcGLYU7BtkoGvCxcRA1ss5TPTxi2/lMc8Pw" +
  "RvXEiy0e5fzS0NaNFFvxkJLhr451amt8VkcjipqhwzqbIN95qaRUbVW0U/qbLs8w9zWPr+EffbuichVAhP1qhl9Q8vY06/TZY/Elo2BJG+XKOteb0VrYmKmq" +
  "OsUh6yqSPIZZDqyLxdbeGZ2DLBJIoZtosXv1noxfjiFl5OLSbAzpiHkL317anTHm59inkvf1SGVlByOWWhhXnzFr33rUXpw8XMpRueGZuE+SGwUGWXAOjkAk" +
  "aNr68PVgFpMLEncOF7msoDsynBxaiMdcGx0AQBp6eoKqAEpnD497SbJ9pjPX0tQv3bBJkKXn6QiaAx+70v4NEWa5lwODlYRLwVNay8SOAzkxjbjVn3dfOugu" +
  "Y94vAX2U7QyqauDlRR+dHuwWaGQfCBVWGpqDzbsu5iXPBEDzkJfaIn66x0NGB8fp3FTyXi0MxsaJJrXf72MUo9/WG63O7x5CAl44K1amrb+7fd9vcw22oclD" +
  "rrNl9jtUtSc+qg7qSnwgEiZw6qoUZRSUJ06cjrP+3XxN+qqikZTgVeAgWC8xQoFy86tV+OgDS5cGvCx0glPCtkAn+lAe7m2LhRkqYQBj0yKsKgSG2Lo3Mm8/" +
  "ygSK4I4C7Ip5uBNEdjBTctLUsz1JcN2Yg/jZzu4jWZUN0J3x9QL8zi45hztYQIED6kApWUQMJ5yDBcOmPBv1aLfFMYzr2AqZJ8lxfb03r2jUE9eICJ8F/Cj2" +
  "krn2e/3Refln4m4sHBYYYZldlHZBjgV4bXlSK0wrnayT2pWaxyNyZ9cOz0F8ihZ94i8UBkemof73a4UKNnQLKiPOe2OF5vzDA3h9O91akHNaM9tP/++oPgEt" +
  "xDw8ZpQgoq4ImUPC5MbtPL/wTSRX4Yf7dCSyzHUZO4XiDfBykhFt2i9yekZb66WPQosjXV3KTeK2uJYXNKNMIxLNqbLW4k6Tx6hFE/+RPNXLhq5CKaJwskAh" +
  "P4i7UBN8dBY87HKkor1DYW4VPwHojhz8izOHOcCpoCVApJh4hae5phqPywWigQPL4LlNA35nU7Cqiw3HR1ddg22rHhy9g3KAb6W2IXEdi/j+LSOnkyXEYp8c" +
  "X4dg8Dd7euuGSo81PwCmxqzHrhx03+1hplCV9AKQmI19A9DpXlPJVYv5AK0+AGS8Os/JjfqWw8OhcMvkZe7eGmmBhO92KP43IDj1ecyDsFOpISFS/Cachj5P" +
  "Qtnal04FdijdwFqV4MFjBKvi6aRi1EXD7JMKxAIWM97FAX/g8IeU2THsRZhdhbGEKHS4mBA3QePAo9m3zgMOfD486coNN6X4AJxkfLkZ1dnf5iMdVAQHysGR" +
  "S+nW94wevs4+bcA6ib/2QCOqDHDbHHO+zPe+34v9xdXI/lppnGT9hL88qJAaI4L4xnl9h0Xod906btXrG/8+H8vWVE5/8hMAuqu2d8Qh4eSDgm7NaYh3jwCv" +
  "PxyWowv2BQjqzwkjq9p7szEkQ7qz69hSeDYwTO71yKLZtfKZdHc5tJJF/H5svrfcakS5zfI1SmSb8lbXUmny6Wn0YNIJnlUaodIXP30+vH2l7wxKPuTleL7S" +
  "JLDsggjic8kvuo7hufjDdJReKxev6OzbEfeyFEYXLQbbBeaRXdpRPR9bJbowslcAKI4WwQOWn6agSREjh1OFkG8QM/4dfpttr6NHgQhLqangC7HquaoGe+1Y" +
  "AFhC1V7t/x9sDIZ8usRF4NtS5ff5+BeNPJ/ybUWYzAb+rn9rLjX2yUjUkAc6x/xIv0xPH1yR+THJqKFx3TsnAvM0R0qfjQeKyF3Ej6mjdtNvAgbOPkOtwxHl" +
  "C4GAWUe/U0utHMMOcYwg479ihbwUo4wrZqTiG8vSd4u7jxH0QoXaZYtXKsbVJn4q1xwTNRMUsqMjsRATNSF7qQQViLfjM65NDufU9XFFAmJ+PztGzx8bVJqg" +
  "6JsnBHMPbCPcAVW2x/d19RjfbtxljcC13q0osWlLdRz5W8xCXglhfxFL0sk2ZhHirSH3ZgghOV5XihmbbVY2U4eoOAfDN9u7AlvWUTzWxtyYjvbGFPiAmzPq" +
  "OvcMCGI5qEhweUWP6rPAX5rXEPo60c5THCtyGP6KU/tmFgEU8VO8E1hABPahb/F7FtRU1TIy8/+pi3NMNgR/nyWFRkM26CSO09viWmrFCU7abxIrR2FYA/uz" +
  "SCeX5LpwtmSVRilUD9+R5jymkq8iD+wLHdFRoFSITFwJNfbdKEYgY/vzJUY8Ef6POGm0223pw8KMIGXOZq46M6smD0UyQ9lQDLPXi5iQvqqkGxEs42UeU7zX" +
  "H9gThGXCS6LXEQZZgtl4E0bUB/xQNXTqpQhLxLqlW2UT86jOC203QAEvHwU/d8tw9zhmRzuNqJ4fmH7RepG6veZvCWSfOu1EVsp0uRjscghZnQyAou53CWJC" +
  "y8VHRMedCqU6dMxnuVv4zRYfrSyA8XfiqlXyuk4QJ6ak3HZUPynq22Tf0dzFyiyFSrKnubyu7ojACMrx75vbgyF7Ig0CwRuOJjCHUGuNKw9mFjVyPTnAmSmM" +
  "xp2LaTkLg/0yze4QR/WLtHnqwxD993D/VyUd4Dll8JN09tfxdWzoGpdqBeCKYP6D9TZOmgZJVToypR5noU78GCy89mfxTeF9a8N6imylGMrsssHPAe5yhOHj" +
  "eJARrQvzvpz1h2f8gQk3wFAgXP1Ee3enFi2IvQ2N3AP9YqsOn22T+31wYE6GO/Jk2b2huy/F8PbwdSim2dXQVkI0yGZ3yvBjJ1M58N+gP37rg361fWcc4fou" +
  "wGioKEYTMryk1hGAtIXhxYPoK7QVaiop4lad+pX3IQSZ0xGdzuOaQwYKeEDlBqtoGm7XIpxB/LJ0c4m1xBNImgLobo7twl30adE5Zi3G16ytXv2wqWlZPkt0" +
  "yWc2lh4JakfsiIbgQs1CwGQcKhFnfim+0MeD4ub7IYV9c20TJ46tUMqHGWQYUcuMRrfTpeLYm0UlozaHuoZZk9nmIv+/qSjekWr5cdzTbuwjq4igI8RFxiiy" +
  "K9SCS61Qa1Lr+13c2M2yy++Q+kJKcYRlb+UJ908xCGgZ/ovl6j9v5r6ymGs9LKryvja6Ec9cJMRUUy9H3ysZWJomzSDHIcLXXihokiKwThuXEA3C3mBfYPfR" +
  "qOdSvs8fdJKhDjxjZkVjYID1muCvZ80Nmcw2Vt8HD1lQpT9FNfFGWffqnvy0KMl5Icpb8m1/JnKnyjKBJEnnTnbqPlvhFTAszRQMavKo5P5qxjVBuybNklr1" +
  "tTcKtuK2J+7UbE6LJlxkQol7smlX1/K855Sc5jGI+qrsA2RXMQntwKY8o/a7V1+qRF3M5lQnDlUfJu3R8DyKubgDGBEc/7WQhP+4E++5Jc7XYfoYGD9WZLfP" +
  "SOGW48Q/0FMbfEhWoBnP39eDYTd227PuCZ8HtVxgGV/oFpgiyX3Uyrwzavb96l0eyhvnNANPqVJzl2dnEWaEPP8a5pmRuQyXUwV26jeBxnAMYN7snwUPZcNB" +
  "DME4PFQt4ceaIiZaQSp/SY6jv8OAVyD2os6QHcoHrnMiKGzSxnEg+clgzNdsG7sq0U+NeyM9DCsv84BIRYtWH2NUvjdI1y+OwfSzKzSIPmHPcNtBcXAFtRfi" +
  "ESNL0bTqLbeWOAWIp8KuWXZuhaGfewDO70c0GjqFfGXgilLDOJXMO4LpnXM1NMtYkB/Nu6MsEeh6nmymjIKnB3Dv/1kgASxgv1Bh5lAAf4fo1sLUIynpNDwz" +
  "7QyIujvHTl8LKmdwRonRRE6qdc+Lmht/S+Qz98G5cAxb+NAzPuTSVa0BluvQNzufxY4OXjyJnD2kQe7QtNRR9Qi7/ow3Q8GzR0nHJS1N6oDSrHoqtmpkM/7f" +
  "kfvlpKggbwDYUNhhSMSI6npsvsOR3NgQz63PXVVFm91asqy1m23ubAQ4IW3nwMPmvNxUtjy50ON6iZq0LcUwoqRbcERzWL4SA2aOy9om7b/Ebi2w6ocbS237" +
  "iYgSqcPkYUSZujatEHbePJ8dkbaBNDNNsZZFrylF3mvL65CZPH8BECPigkrPNLk/kPt4xz6Decm5JSHpWHVgtN63GgULKZUCIaEoHkBwUaRqYlmU7HsAzSVs" +
  "1qaoqTYY1qxSWzvykUuZuOgANsZ3XEIHRvexl73gXSF70Td/fAG6IupU692T0NKp4pu1wkuEfbXnK9i/P04OIpzcpg3ogblbmMS5ONbhR3NMMlm7RowVD7p2" +
  "whuVqkpaKoMiH4xM1rGga2HgB/vSDDSjfr0GZHpVqh0Vur8YmMTneKmq0TP3y/cPxhGjCWxQ15tPrwyPEY8GkSHX3EaJGMSzLVcg/yaYYpdzd8E5wPhCBpJH" +
  "AwJR9Qn9PuhajZCrv0suwbX2mss3ERnmc5FrCzXzi27VfZtkri/l9JVOpLP5+0x9W5kW2LoH2j+MbZ+fFWd78r/EgPeA2l59neroZJzpx5PDkh/VZnTBp13I" +
  "boqltavhnpIeEiaRJpy0PJERZwuSw/FdUaq9auGaTMTPw5kwRwSx3TGuZgbslLlJta0CNI22mBWie6ScPkbOsMLDQ5lX8Ac3DTOp+6yq/1zXKzRaz5XdSBA2" +
  "1FoZX09tpdkp+ederRVczMwTjufZ60+fNxC4Mu5EcR+eOOtQO/HFFoTFMJODblld+Tkyscu3WxR6nxQAw8emvj6HcvEbSU3nEz1Iin1K2yNuoN40YFSgOdGg" +
  "hTdKXIfTh7Wd27yjqfYnnUqnqVw1n+3j9/MOrFPiSeFjChBRI3YiI3H7LBcSmt9LwTFgic9gROI0Stx0xxYaEdTGqSBvBGkeAGjPF6ge218j0tW8MK/x8JzQ" +
  "34jNsj0HbvtwjhVSEY5xWbkaiQPGSqEJXs5S3npKWX5GkYQg5kFnu3N098B0Iq4EyOflon6RRapUNO8mPiQuayE9BDd+Jcx5MS8pdsaJS6R7U7apBcx5/fBB" +
  "SGgq2siE6O8ZVbq5QXEoek5gEGWCuMI57dMnYZb0S7kB2PlvLDlLp6D8uqcyzQOvnRw3B/WLbFA5qNx01p/305YzoPH+AsUtW+tqcq2xvfGx9MA/7hlGH9Mi" +
  "k3ropXF99uPPpe3kfkPgG+8yUbpdkLd19H1zGIJZ91+po6dfm82AYk1f9JhGNN97j0HuO2k5JLRK9b0iCyZngyaYFohrYA18yYQXJ/hSyWmOld+L3gWKcQm0" +
  "BLFAbzDmXlPGrGNfNFCJoU8oUPdEr2Wsb1NSGPEknJSfHUl1SpepqOCZpRvInYQMYoxeHAKnJzXyPcZhCNfeX3oSbDfkReccXRZyAyV1uafXNbzmVvk89MY1" +
  "cI0FwNylvDf7e0Poz42bzqizyOLlSdDrohbVw8jTfdrFDociZGwy9pEI9yuScSZGwzPnhWMs9HU3aM6iyaxPRIm/QmIUMp7GApclsbNxBwPrplDEoIo8t3bS" +
  "wvuRxm6uWOhJqqtIw0FzodKdEyijrUSxMs4cs/qpqQibXz92z6Fz6sLJowBYrcJPTV0J2DccpBBIpLMmiqSj1rcl8lVD2EECZ9AmVFP9JugTTXEzx29ZAef4" +
  "vLJfgwbGlFk0Gbjgdz/0sY/mvv+5R4XkZyAujAQPVXjRQMPI9+X7QeTGwEkHrtv43nPmXq0BMgGHinVBNwAu+MH6Ht0gycxcDBd8TEi9dt/6Bl8qgAdBnQfH" +
  "8JXw972zFA5nhRhEy0g5JsvnYKPeLUkPBwAYO3y2EVxInTY38YrF65LsOaBamJGXFY9jMdT16nNvVL0UQkl9mnStY30MMp3fBQiv+44OYPemhj21WzOpPjHf" +
  "/IniJZ3z199b60M13h1tQM0S6A7YbrBjvgdmj0oWVd1oMCW0VjGTFA+J0W2IFZSWsbPy4YbXmi/SFTmXqfeXv4EHRzOZlZRlmz7VNO0Q9gsSDfx8WWJLy/ta" +
  "PIGwl2lz0lFln80Duiwh9uXIiqqoyPXhxWfGwUnksCMACC5TYzUnsAwS0GyyYjOZ0V1RAyg7M++ssa+wfzI0uK5WSinBzi8ma4lRIa5OqOnpnK4hepMWLbXn" +
  "PULES1kwvBH6e1q2j1jutr+iB9rR3Q5LAq1ehH0Nc2wB757V/fek3fPNQYCTZIr+SWJ3z9/Txb/YYRfG8ZErg9hAf/SXID/wa4eb9wM+/Emy2on/Zj+vz/Tz" +
  "4aQM1iijOuiCMXlC/7tnHXARG4Ez9BoWdTI4aOq3+vX1jlCnHG1Aw6x8YCJiY+YulS8AcUnLhG9D6cAffMT59SFjln7mdU+0tLK8zQGsyL1SqL/Vwd/Mciu/" +
  "s34xyYdEOx2Jei9AuZ1FG344TSCOcTZKRt8YKpaT/CDnFKTiwU5gqrsPbZECSwR5b9E8bN27zKjsXiIfF34JJPRy6YrXa0CQ6sc3ncq78T+dPZaTD9XQY3GW" +
  "pJTS+YbMrk6LVUZ1CUk3PNIwp8jNh1ia6LmTkOx3cKb0aNCxjHxlc0S/WII0dqrr0u89mzykhQ5S3sMIH1VnyB+9jLnxKo9efMOcQwQQDiyn0O63aIF5YOMx" +
  "NaSD7EOMYRrdUpzaO6dNj0A1B3iiffSs5ZdZsHLVEtdz6DuaPIhjs4TX+W2jocKaONJDDXTKK5I2rikcJEQ2y4Ro3yu4x1p5E3IlSduJLxe0Y6Fb4EVQ1kbw" +
  "tRHpvgcxama4zeBcW5u7J99Xv4agTXys7vmJzG0pzpEah9eWcy9a0+tQ0bL1Jfx2v1GUhi8qPgQW7G0/R5azOTG3LQWkRH9jVM4AGMGGa8iaoK/U9wLwX7fK" +
  "nWyAKsFVSSd67DUzxtIzr918uJmqb4tloC5jVuT7jLDA9qiDpQc5PYielAkWQG5v80h+HCQxA/uPZytGyalUr4G8faanAjsI8QhiVjIHovaAPaRd2V4YL4b2" +
  "cVwdD8sRthmogqynYQ3Lms4docP6pT5KllYJsiQczIqvgu/JsATckbIEdAECa9QcbBZyz0XNmpBB4IlftTfIioXRnE2qr+IfMnbD0caOVX5zqCx1J8dyAekA" +
  "stq0VkAk3dUAyHhKUKzy3/4B4AYNvxNNSXrNFHMwBWaarf3FgZPFui0ztAR0XHVmbWFonx5G+ed8roSqAL4GnGE0zpuqwCHhq+XXe8QVuOV9ak1jbaRc0zkl" +
  "yCvDeBpNkGCw5WF23SMFWQgQfVAQvNdvgNMldfJ9ZkdcFKckKt056/eAGBhhDVbl6WDBHYWBOytJ/pPLPlQszKnFRn8qx8Nb2Eby/z82jNn5iZt0v/BKGb41" +
  "HcZ7ix8HlpEdIWUfI44axHHkgORW8J/eeYq8TyBKxZg5NpQDqsog1qu3UWcQXCNV0n84zypQX8C+FyW58Ia9XvX6SFK1Vfr5mrIVxssiBgBTGsdbP/3gt1b2" +
  "mOkWE1mexj9lWFa9nT53WfCGunf848p2IJlvLoaotFSsD3Cxd8/yAnQTeXyisZ1g4cPYpT+R0jcSI8KR+vID2B8YmmL2GiEl1pIT2yZt50fiN40NPm5K9xr9" +
  "rWDLc3fQCYa7j4+zOSOTr+rCdnstb1BlcYOFJVdmMTQE+V80rBExUJY4PTJ5s1IRyZQfzMYZMVGP9ArDVH7tjfA1ZrEAfRXxjIcLsaL19Z3+YC5nRbA8Kwns" +
  "bL3dYpoojkW3uGvN3MlJ/x8T0KayP5sHWZeb9beU9NBvuKxmRKTb2paXvZCc47KvfwpV2x9oP+9RFuFX3bspxlwlaQyhMrfVCcRaH2Lj+I8m4lMywZaVXWdF" +
  "tL6YedK+8VNDo71ZED7bn4KG9fvgpOZqLlySHmOqpoMzBflKK4drdlDnxqcJ0FyHtp6A3jQwAtuH2ih7peUguoOYVjC2EtetLmNeKcYbP0MntS1finraWtIq" +
  "F7lwfhG/fgJMSwRpsHpY+rWhySlvwEQFjgts0iRAlSvycaiHqCYnzvwLx2xX1X9OXapB32pDY9CU0yHEYKdGRTaCYyOZKYNAv7EFqSf/IWmRk2hqfXxh3Zvr" +
  "FZqnpYEgbEkWePMExNJpubGqfFkMiCGKQEyIa+PpHBzhshFF9kE18+cDGDL6BP9u84gIUC3tzpifT6jWBp5g8b9tU6vueDlmK+Xxw3tzCFQe/q1dWxq7lmL5" +
  "70t8jeFWp6pi2YgOCA4C0MghzTT598fH/fEr0Hr4u2K3HJv9sb34PRt4zFVApM2YHfVaeaDqOgCUofcVNKv5e7dXAROHWxfbihlfJjEgHgtePZGLkTwJ1eKr" +
  "spufOHGPFO2Fz2iYaIEhU0nBiwQKuM7B+5fIAk4F5CV8E/cFW5+bDlNF3tRMLM/YsO4D2b31VzJF8u2/JdfKaSTLF8uDzMn/yFh9Rw4RzDzzbduh67u6JyTH" +
  "ZDlL/HHKKA3Pcc8vGhTOR9uwI9Aw1Wi/jhZK8ii1HMz2KykZwcdmKtqnmQfvqeYRusaL7oNKHg7wzGd6Dl9KtH3PW6RmahF4xaQjeN7gSCxRX4a6DmovOC6m" +
  "F5y1b/u5/4DFGXq2mpDHmDfTD2FWLZZ+O764lv94X4P86jobiH+TCHsGRIf3DZFK6+TowxVk+ViG0Ixo/G2RIiLugG2xob7P2C+XeIWungiFKlL6O/J4uZX9" +
  "+0xK2roGEgeYUw12o3UpiQDo4cZiDMLRJsCiaksLWwHzLn/xUbEpINYlTK/xRpwAj3uHvNciF4hzxLE2MspRFjG0cri6kxXeFpjb6BeGO8ErzBA5abOjzOD/" +
  "DI7r0j2KUw7Xm1+nymuUw26ENbhcIOriv/5GzA8DQfAt61XlTn4em7OkabulatTfpLIx48wY78Lzs2brBazBCj/kTO6alXvLXaSY96hJCblaCo3udguxFItZ" +
  "LUdCH9yjNpN+fBlxrTRXCnNOmh/c4LImapCWPSlsZrvBI6k7VxsxJsRe8hdYeMZvlbh0WbbcApWOLTKV9NpYoXEk7j9pXD7M1p43WpDiY8ocl1kaZBz0uSq6" +
  "2gjoMwXZaicOjvlxudEf0oqQClmMKh9ZA+sBYNfx4CTsmF4XnbtmCLMX9srp8Am58/O/Wh5x+a1GHvK5fKqn9IUfAh2L/lnjyRo5y/BtYhZVM0+AY4CsSF7S" +
  "j4Mqgm064ASaTX7J6CEh/ZQrEcEEfU+5rFsBhHSzcpU+4lPCbHNsyDb5bSuCFvosAzU22aVEI7qNBq9JFwG6uKCw6/RGvus/vQrpi4AQjTlGAIs9wkWQyVH+" +
  "MD8zYAIZ6rpKUaGlxQrpvQrceTD9Y2/dJ2uILaASHmhK40tsEUVI0ICCoh3TLvYWdscjFfl3CjSDMywbHT0tqoBd/VpuLxdm7kv2H467OhzlYgfoEN4OObe2" +
  "z1kgw3P5k/Qepm6npKKLJfrCyaaPAV/hG/VA0JfrstZk1YyVvR2s0hIR/GwtB/adUKHlGvOleyX0XooXeJRymWrOkP2WnrxS07h/8a/YEjELcO0vwE1qlyZa" +
  "TALknIX/+jKxTGmmH+N0ixayubzZbEURpVjTs+YvqA6O7iSARn6ye5zxs8+78KQnyX1hczaJH8xJcO6cbYQemBggeiG53XgOLXmuIirFjgE6pS4JiL1Az6/B" +
  "dB0ZQOhiNwqxpvoPRgEk8Bg83pMrIyRp2sNhgiM8FRxipbTFs8K9JIFIonGYKuTdKLSFtvB+CYRF7djTFiONDdYBaWpBc4w0oQX8SNFWXpTc09IkxSXoPgMo" +
  "M9zCPucrVNSn2HnY77c97BFcGUkcyKjzRendwAyI5qRDhIwnn6f0BmfOsMkk7ThlbKw0RztvJSygqWllM8evok/K4tQTKf6XYRgEMw1/nvZA4KUhiLpPppEN" +
  "dgeRYxeWjDXzxiaGTr0DduSz4Uvsx618WCGQhjBegG5AyFLVcwuqMnQjzCl5+LhnAkxJHCu6yRn1qcAHXaHYupMW6HyDv7YLUY3Dxpd37r2cEcQgNK8TM+64" +
  "nxSZunO4V7j7oVr9kOSDN32Z1vbbDxBIvF6ecH9HbWuTMZLnt89KOO/2iyVWdZxtqXSO+pSxdEzNNb1jhKwAGVlFZTMqw3obmZPl3fjd5Y/CmanQcGoEarCX" +
  "nJWmWjDmnIWvqaWT5ihNVPT3VcCmohUe3+biRe1fcZK5c2g8Ia/khggEGjXfL2pWaejpjK/nXOJC54GO/Gu1oAyB+kAWnSuj4FUlZrVojsCgnaXMhjWFEBtR" +
  "jQia7PBGbu4YtLloJrJln4Qm3GAT9LKBme1abu0zCQmhuSGXHuTqr3ae8HcdJeXQcDhtlz06J6UJDnO2ftj3koVBGcIqjo375t3CmP6hxv5Qg1YW8xGcqcGU" +
  "5U4CJYRXCammjK1ra3TzpO9LiON5ATmvWrvEjBZs8/GRlfZ/MSPauUm/Cv7vDInAxyK09Vh4PPFM7z6Dpo0ifgkSYE9pS5zzbMrvTBhsvZ3daa4W820enn76" +
  "LPZVKucJxDCrmbHIhY0dVUJkJrKmMYeRefJgr5LKKLmVQXmRvU4iQ2rsm0MLgAlIkv5TgNGWv6qLHp4EVh+0Rcb945IcgRALT9Jhs0/s1UserErzyDfGCmjB" +
  "byzcV9GY+siOLG4bVSEffQ+h50W8QeSKsf7sWQT2mDecjlbqnE/Izu5bAytyqnF4q3fQnTTgTUEUrl6lQbtf0TVOpGbv7NowT1oYl5TEcOCV66/vSRQyHuuf" +
  "FkTMe65xoXNIZm6W6rmqfjmyqDOKGVUtHC0NEmC2RnSiBLnniukO1JXLV8hijCk+ktydhbwWMok70PuGX1aYN8Lrt5epYS83ESIsHKQ+qVSDUJ8GvEQCBVUT" +
  "qtzACf04FiQaYHrCj6ixreKgF0htEBMdmC7khyAWP+gF9v7L+J5LN6jxJm3xbFXOwM9cXE9rLi640ZUVoAIsgtIcf1NXszOh491XPa/CpejME2cyHfyRAFn1" +
  "h3lpN+39QDuI22vyfSYYVKmGx4xydxyAE2MbOGCWwAIXaDpa7IifLABAwcY7GRW2PLikm1HgtL7AuhmdvwuK9IW0bI+HVTRosQ/E3kArd0F4Hc/tMY1u3X8W" +
  "GLqPDVm9rpYlsB72e/E4kkawd8iLWrL2+h9fPhPrTh++cdET9ICR9MVH2EgwnLPz5ilusHNOm984/LX9L1/85uw62dzm2aVqaUnUEjvJ3A696n/QQcRxhOq0" +
  "MtYPPOUYKSBZubAuAPSOQ4Zka73/iGfGfCcCtUPABJraZECne/5EEohzz7ZRwZb3t9PFheIiBqqKhOY5eF3y6K4ikZaWgghRF+i/g0mpkeL+nPvUf1F/CjWS" +
  "PgHgfh1JWzXXVa+Yhh/aZo8GfasluKxO4bx8f+i3HVGyUZNhzN6x3+sfgd2phb0AcdEWs9sPQi2m9GAN772xZIQVx12bJGvq/wdJ7Oln+DTPwmL7b+EbJhiw" +
  "F11dds3SZ7ZlXuq/Eb8THeMF/FBOBlIOEF4Xn/r+yiMPdDHJvEN4Nixniq385CaeKhi61fbddW4vT6s1c7xBjez22NWCIAjDp1c9iy1/yhAnuHLHVYkvlr7c" +
  "OjPjYEbpEevJ2M+J2Ykh79S4oW6pHOsNuIf1VV+c60rx4y2CejOgLExhID5YJIzWz2/uJHfZGsRloGAZpKk+v5Vr+RgEzXqHhydD5aPVqjkOBgT+wm0J+CBQ" +
  "pZ4BfM5M/yj99zBgvRFIfk+oWA8Y6NiXw10jVDpo5+/3a675DSbsMwyqJ5rr+l7RaH78tT0/epNy6LIDs8TFiulYlIyCZQv7gOU0eNudwP8Xk4sCisWGW3yg" +
  "GIAMH7cpyGJx/oIXVwI2lelW+FoUwuzqt8Uu20pv6MB7caXqFABM4SKNdIhpcUKzqoK/jiGKjo1kAg4xEEZF+pPaZVPpsYpmpNU7Ec4158OcUM7YdGCPhZR4" +
  "htKZ2kSEPRYIdZn2f3LUIVwbvgdZd0yS3p2LHfjL84hmWdKySHAQ4FA+LK3tUmHOB3yoGL/XYw5DlTekkmylZahFwTE3q/8UleRET+dOdlicys8NO6RuRGQS" +
  "uBY1fWjjcllX52llFyLsZyaYxv11ZdGi+fv4dARIeGlFMkJaMknzMHPC6/LUrkt3W+zr0+020P/p6KUsnRatwZbVbiNUp/2EoEjaQj9Ln/xEQNgJhcSKH/IW" +
  "LoWMJkxa3Ot2XzXh/G6OX2hTTtz8nmh9SWmkNOKE6OgiT1aEbp+sjp0yhCorFB4KV7VhjtQzWT/f/R/5vwOpxcbMJmTrKA7obrDtvq8on/Hq7t/k2QMU+DhT" +
  "2ynLfV22/ihpQlursDiIYRGRdIyOxT2Df5SFFNLJL9eF8UJ64R94d6o6WAAO0NfGViUPALbS5BO/ehqETZNSoBiGBonZv2rhGLlSjrjRkPpB7Zxd+NngcIt5" +
  "+zIMaCYjLL2hgjXl9YUid1tUk2H9H1VoMN9NDpAElAgDUvPKVLJfv+3j1uoxOmDOkxYbwv1qevQlVQZkABiouLjB+0Fz/JaT9fyNOwIX97jF5y/386tF1etG" +
  "3DxLei8vTHyt4w5aWT2m/Y1LdRcMO8uM+gKks9rpwF3/JJV1m2iWu78AotfJ2hxHHK8KWV+gW8VU2LtuXGT4rNPqCawya9DdDy6v7n4WejCl7DfvilhItPS+" +
  "2L8Z4CzZZt2874nl9e29tcI1grdL2LGjL3V78190d9R00rqHUHcj+c9m+LIM3TJFAas698+ikNLS4F5FFkKT05VxWGPFDyKDTFYYjbVktlVDerdcB2m1qIu4" +
  "QCWJdCqe7xpJZdb8rM/OL6Pz6bewQHsi0G42kZuzYw1mW6qVeC8mGpWFu+wFr7Vv++gUQkuh0pc4Hen4CH3tzFDCo2YSEp5PK7jkaOCHlXMfBK7mGI6r7SkL" +
  "D6q1wQDgRLJp7Ta//PjZlhB3FJDlVoFbiFVsHZkz58TMivhlB1Dpkbh3u6Di0LnD8CVWjfOQC+DcwnwkEHeLbOQy9/9O3hwbf3qDeGgY+tbCjK4OqG/qfqCo" +
  "W6RnoGKzSD7r0Va8NF7LSv9fNPItwAvOpImUi3QMuv/EYKar76O27V7baf72HYzK7o/j+GeerbGiR59rbZFxg3rpastY3/7OgqJlW2dKQrFqDVvvqM5S96WZ" +
  "Bv9iqpppZLz1wKFr0bSme9IB4Jta6oGYvnZ32ODucvtcrbkzNwc3gPz3hia0f0AOfrFaAhhZ7GW4WnY4tSOGm71NjzW9N1k4v7RTD4i58DM+qx84PIRFv9So" +
  "IUH2FT/WCZr4FCybJPvhFdx15TPFR6SdvldRbySUeTtFZ6nMbB+wYxRGCaD6+ZOMB/1dmfCqkXyR6tjrQ+vni8MZUaO4Ww/ojmz/V7AA31CU5rvpaQJoqNDB" +
  "fyrWfB9dSdM5ACWMR8jXaNRGUtAQLA4AdTWoSM3GNNZa6qh2GpNWRf8T6d1i8ZI88HuPM4YevYyXYHCiZI0kIskAcsbA1/sGVQXGo2AI6ds66OF/qk6fvbpf" +
  "lnshk8TJj+hDu+nDQ80V6GDcNXDlxuWL3TDVHLMMPgVWtNjAuxIJ4l8SH62MD8oqSO3OhyBrmuWBpvoFbsA9H9kgiznKnnNAsVP0AGi/x3cysKrlK0FyX1jT" +
  "9qV5hLPnW+/SUsreSeyUMq6IJzwW4UnMV/XycT5a6Y1pw5B+uSpe6MJCjUdtQNnjxmQMjnf90vRkKZet0lnJe4+ss1uqOvnCeVLfw2/jlbPHcwHD4HSW0q54" +
  "J5P7G83D5SuW864x1D4X55z9v1n6VcX0cDUiUsVpAbCxghtLYH8HzKyBDptW/BmKSLpKDQnuJoXNeYqHa8hzgfQqSa+abLKN1KFsH8U5v4F7iL06MzDAC/Sx" +
  "v9cHlQ3TE8CdmxHGhczEBs9tniWV0HLS6wRXwEO/R4ho33bzyWx+qvhncrpwAxd+UTLfgFX5xrltoB+bfUDe6zwqryUwY8CExqj0YutcuQlqLzPlyeUumvWq" +
  "TAkjCkSt7riYRjBe2sDvJ5oUfr4LiAFAC+uFdGR/9hTlBDQmB5iqJ308HWMYnUqoMF4OCApSq/ooeESe85gSpHeluk06fSm70YKPSKiIrIW11kxbSVtKs3Td" +
  "fOZoqW7O3DL/sfH4Bbu843dvxzqnyaX7G13uoY2X4Xpi8IUfmMup2zLRFMfOmI0N2wKfsOafOxERt3uGPaF2FmyQN8H1/ZazcbOzIiNwli2s/Atsz8zjkMes" +
  "ZV2DGjI+DSByipD2zlJid2SJXF/V+q7M3MJxq9llGAtWs+MyDVbi1NkgeAQn+LwAso/UWVjpHjxDJlp7YIdO2BQ1EH7eTiy9HqZTWLx3Zc/jndYveWl7ekEl" +
  "mFjxOmKDSo783cJaU8fuuwkMF+0lx0OnH1RtJIxgFDU06VszTZOAvvMQBL9UygFLJb5J9spIGV0VxXros0yLqnTx3iJTHp13Elx6BPKwhO63UbeYg08ee4k9" +
  "FaIUpETEWQ+xVdf+TH9I/K8TyEODBTTZSenfyiPFipVgWrRtqDSnGyHcTrIi0ZSIW8py4569AlB2NCiBiJDB20pMKkxbGxTiLkOQ6wxEgMKIDnwrI4PuDi7w" +
  "4ABQ+SJNxFsEmMuPwR5rDoD6RXv9dddEjvwdPiJuRZ9A5wqBc71tREOEuYFpdpG7cmf3PpCdbtZnlyqRDMu64fHQcFt5pUse5dlfKZKpO25OMFu69bXl0jdo" +
  "23uia8bYZIF6EAag8ecTzA3XRjRYXsSyY4TlndnqqScbuCQBz3kS1gytMd/9wWOSaAgPrhi34tJ3TZXquYG+W2aKMFQFTWPs4MTQ9zvKB/e6i1jSOjyWKEBs" +
  "VAb/54j//pBYlJm+K3DfYEsO7TUBuF2/AGQn9XB/tuyvnjryiPoWU1hL8B7wca8y1xvEs31t8sr5XCD5/LpKbELhPDqX8POThL661bSo57juGA7DfYRXgtNm" +
  "kMl0zRU4TjYao0B2qSGNeQVZAMHbVR22Ljx/U1m+bHVdzLAFRYMniDsojnCgB0/KzQEmd/MOVbpONU3A0nKEuFRlNAxvQbD2IQ3Feb/ZZWmF7lTjaa9s9NX8" +
  "icpWoa/l5ndsQrHEEhM+vWz3QhMqNEyvsjaJwJktLEqENKkBy7MZ/NaoQZjRQi3bDCfcv2/sjjUfuMsIiwDcTqP3Qt7jvRMF3peB8J6gNxltDDrAYMZNFITN" +
  "iy3oJXrfqLVxze8ZMFrN82YQgarHEHfF/zrRsRbp4oTNeXOFCtFdzVd6kAzBHIS12V3TvkK8T77TsC1PNZ7ZOqfQGYJMnf1HEYaaHXEa/0n6ojl4q9EGOizl" +
  "Wtod28KP+tQIE5kuNx9yWy0xuO2b7NqMGQDg+3EPq774F4rIW+vA4HZIjkUZvwcuwfBVxOfSAWv+WSxm33ao4oF9V37Dsr8xiCzwMJ8qnKdQGEkyPpf2Nbbf" +
  "NocO5GWPK3R5RyZj74uGRh32i+qeZRDLBA48ruAwmWEQJ+0nuB+GIiqxyNm6fzPTiEerqVaY4Cd+cP3XRYph0lmErjChvqN30R6keVj9EPocOrW3XZTWyeyG" +
  "AbNFtMAy5KP+jDuEcr07KIMh2NrWnM6mAn1PU3cE2/PxHjLL8tBeLeVcPPimu6bY3AiItkFuLn6vuqSYP9TenPv8MI2wiBoJKyNfjjtAMvaf2f2TYZGKHyg1" +
  "pkHxJds3jwOEay2CB/wrrKeMNbRuuWbI8vpXQ95a5mo6dAytMtw5CA6bz4nIgI2F7RvkuCj12in1ul6qfM6VKdoq2XnErmyAAT+QbFGa24T+xCaUpfkiJduJ" +
  "nbShHLMeM0WOOMxDAQttDd5BzNYHHEhnQVqVWMv5WgLLmEp8GCw+kPQCjlt14K4ckQpNKRTdAFXnhGMt0EgRtrQjUEuDEUwjUP6hx639h3eX4exYRDcx1Cgt" +
  "AGsgaIQHPmSm73/768afnC8rvXxVhMoo/zY3EFmke2XRyfCeqwoeu3RV6K/7N3DAjVosxBwOXEuMmGqLuQ60a+Idr8pT5VmI+UoX6cMjbuh7PFeWUKDIWm5s" +
  "TIaEEbM9tSaXEXR9LbiO5BSFqVM7JXQrtJVpA9pWo2kdKjWBs8Yden3GEbIW7DxcSSL/ww2JVxXgfLFN8MJdSC9CJvhDPGM1y6CkianNL0yXPcVxC2yfX7iq" +
  "YxTZezcV7zoVSbLia1e825M0wNPXL3A0BOiqVWri+/j2vEBwo2iEdFB3uHquOek+oGGKGWO0XFuGlGBX/5xiN9bcayQ6YFkF5AHIM7Kl5llxeQydttPHaE9r" +
  "krQsOoNEAhUgXrk0o99s6EGyYNmxskHpij9NAUZoUPPtbmOSDZYo2QYseZzE1fuuxs5XvhviXG/teFW4Xfm4VkIKPVQPwRbcX8kEmKKvXBPv29Dmoyt9966u" +
  "TsJzz/gMR3lpbqeq1H15BUnQzR57egNoWeZxlWz6qgeBwS07g0QRLd5WXHOZ8HjTrTW8h1cfdVRJ8bpfl8JjbkzOfIfTQnO/O7Z8rpwaowZH4hGWDAkfb2Pe" +
  "+DZjy5rvmotlDJQqus2ZL4Q6RtMjRVMkQ8amHc6y/cC1SwJ7swk56xk/MgdJWyjiJy2EyJjNzZ9ZQFhpS4SZG2eWxiV3fy5969uoNdby+7DBUMrbmZSTcJKh" +
  "54koA+wrSXtjJ5zMdQqREQqvntVY0pa/B8ty5ePxuh3MSNrN3ZmIDcfqveDTO9pppyRZ2dXhk6uQ8hYFBmtOt5mcBZVBm8q3BF8eVNkq9lfkG1ptcmYeV4e1" +
  "lGTNZjKr8iW4uS7U2zYUNZfiYZDJqGgePPkgPSrgCGGEe9Gus7hzpefkqgR8Ca2XYtHoFS8I/YZfz/iAVco7Xjq/ovvIQtpEIqWS4Cv1p+s2NWPXxZGf+RTD" +
  "sB3WyGiaQy/4nu8WE9wxWUgEkXTSMGmU3v6JxblhMod74frI23BCyKPS70gnpVm9zamuAvyYOlhVVHKOyawjX5EKDqC4F+Gf9V4qwBmhCmthDZ6FN+NuC/qf" +
  "7kX43NvuM8pqgQ82Uw5kGsqWvqHCFGjONqNcJg0J5MB9h1fvmKrm6C9lKi0zhYf7W2CpIS/agjs1MYt5RCxABb55KvTYxvNEY+GlLNexineveljbm8mXdYjc" +
  "3XjmjzPK6DiZV2urFlMz+bq7zfDm8CERuSOlQFqiMrEywCACvVm9nXgOi7Od8LHantjQ5ptWIotd5KItcB/1igv+5VP85KA7cMn4mtbd7vknXyOpYdeZcdTd" +
  "5tL+7pqOFMgbLfIf8ndUMs3/r+6f13sfmVZQEEsLBOIWAOKQP1GbRki47zNZ9mwbmCuHjwp99QUiScdAGP1e/v32G/x8cS68Ug7vl++neMaIwsKerXdQ3f37" +
  "BWWkDvxlJGY42NKO6biDPHBPAGCuM7UuxLYK9ahAykXa8j/wZ51ve3uOzMrzWDOm+GEQHx6F0lqwU3lcy1AG4W6ou/Gcf9MDMzSMhMF4xDKw7WfepcH4ivmb" +
  "RPFaljc0b7ZU3nvpW/iLwI71VnhDVCqS8/vYXV7AXDDJUdOrbWHtnaX44LR08Q4QGv3zba3X+DFU7AjId6SZFfT8Hj2hCJrQ0UQ5Wjndn8uJoPs862VJgguT" +
  "ZJLTWJxpzJCGjrELRB6omx3lZoiX5gZkV65kTjEnV5hralR5RAYLeSQD8Ri/wc55MapvDKVvtJzRCVGpHZd9pYH3W5sMXLfw46w2X+wilW0XUhVjW4i4/XLI" +
  "uU+P+Fel/FndnFyLBEO9u+OosKMZBlhQm8G7+Gh57XmCwM/5a75fZtII1kWq3D3nlf5pWhpZu7n1fRcGyNnPrVPxZYIwAUM8Yfj55mfiZ7RbW3T57gsKUUc5" +
  "lpntXpjWKD3fLv4+Dx/PINb0WCkHmMVKWZJEpyUKIad44W+MzH+9VkRK5n7QX+mMBkqHaRUewVPrj6yKPM+ONeoqLH8L1basgR45Id238plKAcU2Hb20B685" +
  "CQdWUHqCrZJBzwIPHfcBe4Vk49HKUpi+DEh+ZvHn11GU/elS9rsROofFgIC0SOJjlNWYEYP9OJBRmzrVwfXhOqpcIYZIzrupEmU82ZIwMgrER1aDVSNmvcgK" +
  "s4XBoAwlipCdQEHOuPlbiX/UjW+oecxVTvKvS0G7juutdlQaFmEqvweUxwV6HHDLXlmGJUyi1Q2y4VWc/Nkp0kJ25y1nqR0ASFDfDhVki6xyTeD1wYYLOtBQ" +
  "aogAvJfZ5c4XgZzIhU+DQtZ8i6nXoUS1LK5UlXfLrw+XwcDxaXkDQNTXhmKP0014T47rDhOSTHOphcWuVbz8NdF6Iu+R4w07rISwUYIkHWEg+4NP6GD5G7GH" +
  "qH3QQbvtEB3+plNREbK8xJGTFfiEz/88Krhqx3w6pcMF6BGQXhd+h32a5kUfLD9Zr0Y5ifOo7v2SViAW/TPbt5B2z6Mv6+y9Y9vRTDYAR/7VlxCjXOfkx9Ka" +
  "umGXQe0YLC3aqNB+4SLWylYkSZ6THrXU78fQOYxTWSk5jF73NWFDtTDDYgo0K9qEk+jju7WLD5fCf8AUAwFQD1adhXJVXLeoOW9tQb1pCf03QCEsvtMmhBzO" +
  "+No/G1bpm0xTMJe4cfrGK+LDXyVJJyClRqTomZbemFVpbPsyRPualR7ECaMRLHAwaNspJ3jMZsjUMa4QCo16bnxWBMhsR0tjZr6EHHiI0kbacvr4zEVfAvm4" +
  "MiK/uFSEJoMpeg0uyktZ3EYnvsLv/Tu9mC14ecMqJCby0Zk/Mp/oIHrJFyf6Z7NQQQ8QJOaAuzUIw80k9vjfwKeRLjtA5y1LZFGI+pH5H3+WdWTL+ZhD4AYC" +
  "uzr5EwizMQdf8RxRZrbHiCfALgXz2+v3T3DhH2B93BbUUbNVVdFodRIMx93OKTQsIzwG0Uyeo5WJCLqz8WMUKkdCaZBVjhrQENysovZtTra8hjiy0GC3vKf5" +
  "vVDRPhnVilB0IA7+xqRa4MRODay4q/Ik+hmGS/mfg6XWrbGVhh0QWhWXJ/rbSnBDr7cMDGKk5lkk2cd+SSr2Km9SkXg68y60g/Mxp3CmA1ZZ5k0wSjOauqcG" +
  "ZQvmOMDpIz/rTuwbaBE1M0CAnCgPYtUeFcwPlyv96t4GUFl98LgcSuzfv2voaJQPoS40opfwP9P+H1Qb5abJigO7/vcZSQ3R/u+mtDgJKj9Tpnu+6lgUDgB3" +
  "5JzFH+j8tCXZbyD8KkdyJQAjlqG3GS6zEE/33GC4QQVUIqnKWIyXQJeeQlFR1bc9p23s0lNF+MYczOt5QwaM9jObNTQlXHphuxQxXpsMtgbtjYKcNvE9X7Vz" +
  "EBDvi/rdiS0RwtjSvTLHcNPEsHNS/DB3pKx04cjduStXXwcxdX+PaQ42Zn88GwtetkoAIbK/yKWBIdmTrl+EuFuOcMrdrLILZo/ct9sVhpMY94jjGuRsrSho" +
  "u6USINWwtJEtq8zxLUz4wev3YRLNn/HLpGem3wi8At9hwgDYYimFlhgBaoRyI+yexd7EYn+FZk5hm5NdGfqhI/vkqGmGNPKGVa5v8Y0msSHZZyllU+tUSFgh" +
  "4yF0d7+RpzFIuwZZII9XlXYM3ZPIrj63aO0HIXQeGCQi9lEpwXSOjw4WjSspHgiyFAyLZ+9A5u4+2COmezcU/px5Kjilo9yVDTa4D8iqYPqy4acQ0+/Y8RkY" +
  "7y06Y6hQbAPaLj27lNm52pezcH1FkHUPnVaPwX3etjgV0R6dxOUdmnE+94ixitbkdLUHMLL5CPt5X66wrI98NlHEpE/beemZtHiVs8f70Ve6bk11SDDvDl8t" +
  "xPmCJ5f/nULYCj4XylXeSCWam+PGMJ2QP+Z3O1uJ2kSz+9TYSFn1m2k1z21bO3LdqW8tKJbLMhcS+6TYVqkeumkVpsXP9Mcz8B4Y0bDsqFz8amGGK1+SQoLo" +
  "6SgMEZ+m6nT4lcNfoLtUFkBEqFt1b1zX47KSo0nka2wZWH0gJuFP5m1vo54236XTPWjiFfj3NUC0Y5MPcQOp8TNSInK5AIXmnn3r/p61+/i1NhiMvr/M5OMY" +
  "BZGM/NQviDw/yllQek5fAnJEemvL8R79HDjDOceAbSFEpTeGzemhlYMhguSPJBdzsnHSGtid2+At8VQDQCAF2YuZU64NNGH3i0rSD/CG/YzJ2w1OmF3jzUBG" +
  "OVWdAgo8V8Kg+lMSPYUcacs3eNxBChugC2EK3RWsm/ud40o1/cYjVdZg2uR2yMJ7C31T+N6oMjo51sWtc+LeZBGEJjl+yayPwb7s9UyHzP3v8HDr6NAt8mqp" +
  "1nDcdAVqADezNk2W6O5BTPN1GIPEQsZaWN4jA7mxPzUOOcTnw6PQrGzLQOkW1MfbhEiXtd32erHgyU8hRoUCXebBHCOBfUz/CNmqiqsRXw+dpq/suBO1YoxE" +
  "Lt+UKsk5IgZJzGYBAYG4rLHctOnocJPJeFi+e2cjJNsQ7CBezRBb9OrGQr/UZwPb6rSXJv8+XnyKWs2SVvnlc4lyNcN/ISZvCVAdMpSmhtf3+vkRwrv1oWZJ" +
  "CgWZbn+Fym2NjyI30XXq5Fnms9pJYnvX1sprZTISczbORy69hZFSlS7vmhmEI3kyNksGAKR9DxZlrxNsQ0XRIeCDw1ywyPZVOgzcpOvSO7i0dyIPsDLmUmoA" +
  "M03szabmsteZxSvBarN8ysdWq43Ip4Pl2tzaHb3gU7MtaKA3SaAVC1IVTtKC3t3wC96WBhh6c9GdwkNirEZDqLcPhRwrnTQp+VCXLf8B87SM/M8nPxdfYwlS" +
  "NAtp48t/AOs3gymmNaIYauFfI3IJgkcYtEQglcP4ZfAMO1xO04Zt/dvOoA+9JqRf/9eif2b+Eruf+Iw7NvaIxE/KqZB+0jDOsGj/ze+Sx7nB9cb5aNFfxfH3" +
  "Np3p77GgZn/LO+sv4AGxTfhKNDrduIGGCp3/aGn77cDp3/Zq+CUdZKadqlVEI1KOhJ4ChtuXjA8ZQQmSQF2JWeqex1YPzqUvSwEIsLbESXeGqciREcGRvO4+" +
  "aWZtifPgX4hia4QB6SGsiyZ5ndZNNJ/mVDzRfbsVt7Lh59QHdNX19VEh+yRZjEmFMykvUDtxSv6777f/4HSNLsP7qsSMyfB+XghK9bkundU/U/QXRSkNZqsT" +
  "PyrySHMiCCh7H/Xd6hCkCO5LmWqn/fOK7gwprJ6BTcHR75M3izC010ZDuvbB6LYnlRMv2KPNITr21r+zjJK08qyWzyoccOrksd1DL2cqwZNmT7o7X4hCoD8O" +
  "lPi06J6VFrKc1PXnVR8zZyqVXkqzxdw57IT9+GXEt09GnMKsuf9WQzYVV8aDcrQp8BRYU1wwv2YVhxS5uo2kBPgIX8Cs/XF8vY0SFVO/OZOAe0biSTN6X9a3" +
  "74pVS36ks570pYo4hKkqFLfd8PCkfs2XlrK31TtfXbTUQv8xYIviqgYG9NnNpCbbgVTUnObYEoZg4H968+rA7bGwMyWs9iDavrDbIvCQL82Olfq+LX2qGYOl" +
  "lrYuRmvr9rwEBQmAtDWMMiILrIjKCFnK+D2VD/7YgEcob8jClg3zzzrmM6Adr7q/vddWYGOj9hREbn/VHcvHv0tlsAZIvVi8kNVBJZMZlZ1orDbjbG3unOUh" +
  "be1fXw1DzNaw/71VChJh/a8ebLLnpzDqRzCk9+V3Zr433cpFKqsrXgFeQYvz44vLvMNoT4t1cZzVa4vDfhH3m4menO34OcZZN7tBSryVwe+74DP6zACGoGz7" +
  "JgS2QDLpAf+XTKQA8qk8bRakicTZ5mFQQL63DkqzotUNFeysljscz0JrheYdKCGOLnd3RGA1EG1214HHBBHsAav0MN5JwgQ4CkcajLM+MpVK2lR/y11oGzI6" +
  "eHR7ou+VqPb2y+NkB/ZJNOU+uyATfei3aZHCjntoQhhXs7bKh5zXH6VkrmDTlu8LCXIC5tm+RWH52zJg8WsqNTvCMFRm7S5Pa2L/fXZsdlQ09T983V5mLsyX" +
  "3CSEvaejkcYGiYGWgPKNFu7fH5IYfb7R1n1oKJtrkv1LgQDIC08zCULndcYoGNvKfe/KUDJ/aTkNBsNK90lc7fujhgpOcKoiDVcgFIVgmkrcnCpucF6ReQ/R" +
  "mGIZKv00ejT4AMBCx+UFA47s6QHuIM48jYVNx1vatX4zC/S/Ilu4W+6dxG7jAdw2Vu2cfsMX0NWi+OaQ2Fe1kFkeqRX/ZvU+B4VFCLQg53LZskWPhfLAuSOL" +
  "62Z3CLYkFohNpZMSTsjdajBpLUtOb15oXa5Czcapr/sbenbeFCcK9XNx5nZu1+c6uU4JDVByawn2EM65WbCck5VX2dB+1aT9cQhv5noou08SzC15l4SFSuJE" +
  "dfGoPblUkY6p4UfB5O7G7HEE3kHo3w9s3jhgzOrnzKyljmcDWA68FWI2VPPQp1st1LJ/nU3ZZtnzK+IkYzhGrsvnByQaT2sW7qN0HRweYxBJlbgUbee9BeY3" +
  "oFtYeW6Nb4LXNQOr3CvzXRuqe6kiPZXSz5O9mZjcYVjN1JbZr/32tRgjYvTEZi1no00PcYwdSTv83Ts0NhCGSjyfKxUtZBIZL43DkegKhChi1FCeHwiZOTYe" +
  "t2krCgyoaVQb5njXAHIAH/qxQ5Dq9Zek1ts1o7FaoUyEh324FUueAbCTg5TgAwy6qVsojiRV6hKNy5dh17JnnR8hixpRSHz8dRrQwyO/DXN3H4YM/uyee7xC" +
  "6lrdnjgpX7+gWjniW9FDghgZIj79yn/QVl4A048KvRbDOthtr0Ni6MMcg6jTVWD02Ln3xjZyvsTQdLcqoDlB+aQhm4BcSAUGWTN0k91wYJ6J5jLHKaefJlt8" +
  "pi65FGVZzacY6Z6VwBakK+QC+4Npaz6qiVjlKqsGHGBLLe1zzKTGBxXeeD3xIEE7pVRRMbc2gkxQdWDnOqETqGu9d/bPwvMVSEwaxWpTZ7DNhsLATUN0hY+Z" +
  "qvp17jYJRJXQlwfVS9AZ/LVF7V4xdbViV9v8trK2dXXnNUrVnjuckml4pjrKTh+/YUxE+cZW2kIicnmfdaj+xQ2LdG47/9Ri0XoEA1eORa5mYrs5fbvMhFpv" +
  "NHHWX2AQPezfufswruZSW6a+4On8rMaKVsp/VYCKFY+BlaLjHfbrgB9X+Jd9QY7A7iV6sNXJtfIkddIYYwsf6LUc1nMyCYWVq5H4zEbDP7nK4+hV0GdnD0XJ" +
  "vIXlgGV8iXBqoMsMzmYexU1IxneVRgp+1YKDKiBqeN6iW0T06yLzpZp/slYnn0Ah912C5yiW4sjWVIUTw8kD6PsD7P9YLPOSnAXiYAIVlkoMgW/VCs9RNPbv" +
  "rbCgJFqbJbpL/3L+o+s0WMCHf8zXnw1l1eGd/djhgz2DZ2q1iYJlD2hojuetB8IOAbzQISIXGKvn4pER/uvjjrnbhuxsh/2EswUkWQMicH4pZyO74US6yyiL" +
  "Hl5lJK6+iGjFtXGsw2YfwRSQCyfAeVRbss2/5GA2cNNoxLoaI9q/W3wfT5S4z2apqHwhhqPNVBb6nWcTUiMGfRvl7t5hd4qW+jl+3hFZM6mh1koMXIlYx/3X" +
  "NCwsnQoFIf168o3jtvtBUT1FMEMhDxcSDli6CDSdRE+aGtiLVlYXyK5ZJq8gpx6CvBtNJ0YDhd/+M3xs5xycp868AbGrWrvlEX6+6TrSogdMmRQTtx7nyCx4" +
  "Lz0e0+cHfL60mhsJX3wGautmK6YF3HYUhxDLHXe9PLTM2/Y2gINJzqnhnVzM7SiIhy3Bt1gwroxx6vYvVQvB2IX4/E6FYkGJUdac+1BdGYi5WFvPhdz4SIUJ" +
  "L8npCl+K3+Z9S5mrUl1n95Xix81I/rTxlsBNs5iOyvs9ld2shn/sf/L4zd+hqmA2dnedPnsLfMg9VyOQE9Kq05R9qNi5H651yrXEl9JnUdLSD2xH66fla0lg" +
  "JwyUoj9n79rTja+aMIeGHszV+nlCC1lxJxwROik31CqfzjTK9BKsQy+SJGaB27PeCiBoJtc8GO3uQCUQ/6uQ/5UdigK0RfVk0xCNg02fSUE/4A8/5hOIZrt0" +
  "h6vaRL9QITXlDXHEAIwrLDhfAB5DaLyCfm5xljRiHt/oTaXyakH45y2Tf0I8Agbz0SrmDUNBKPRqZsgp1Ui6y+o28neHrdYw57TYU+tMPFz2ZEnZIlFzCgUr" +
  "taU0wVuwmrskOuSvd1V5vxl4BEWB090JgKVajde+eP2c8IK+e24CH0nS5+VM0Xb2Q7GlLzCeZHAOGFeIwJt8Hj4DWMELaT6XMOfRqfNTowQqFBjvga+71GbI" +
  "dAwKP3ONlWqIYr3bOpuFFH1C24QOYpIQFqOfbv+srM4nd4O1z4bUJLR0T5YVALATtzEpITgegeHy74k5/nxrpntMS3NHtQeGJCW0XeNyuKTKVQ53SOMgY/T+" +
  "TkZ2Uitqigte9tugeZvsRYG5oajo9UpBUxHQbarOlU8VvMDIdZXzdNG22+WKxRozLRWk73bSj3JL9bf0dZwBBtXHU46qqTU7xjbsCoCrQjApxWm5hsSUoHl8" +
  "RZsJWq0NgmaxzpAHY8d8Xs9tYXuANTtZVOWYZib+c4HqI6NCu3eH49UQFgxaNFgHu86oSs/ckYZq53Ui8qmwlVaHvWvuYH5OQx56zQyj1q+LXp9cl4go8YIo" +
  "YeSY3YDJH+wyyszAKN9UtxCFt5HcGZkDMGeQNYCFjVJUku8Z3b2Eb8n3V+TxNKG3iA7J3fe+uufJkxb2FliNMQlwIosYMGVloXic0PmVEmURuacjwaofzLpH" +
  "/UypV2FOnzaNSlaglCCGPxTqVSmc2j//wlFVmMXvbvgSSwP4mH6Ln5GkPhpu/onm8vJN7uddIIkH094ykPVL+4at5SRoIfe4KQCbn6kNAdRKTqhu+idHuluW" +
  "2wvyWeQbsuNxV7WPtvSc9Cr1lIgGPJW41eiN9egMdo7tXBy27JmId4366ExJpJZ1+CYFFqoxRpeqyUjvZWGDp3e77M0JtShHM8zjLyPwHJvBXZJEZ/G/s/Im" +
  "Cl4jm363RHPeMogQeQP5fNbdSRoHkMZTvQA1/73izyQyNy733j2MzGTUHkYPkQctrRsbHwPHmXBHJ9Zu4hRsRcVJjyJEYau0TXq2WKtoDubVPdGb6NqAgPcJ" +
  "hjPej+z6zdJVm6Cn9jtuLeimil+pA3h37MA0srw5h8lv6YSt7z4nQOk40oLyRaJm353PdFsuTeZtdJmX874B0hRxr/tGlzcpmCEbm+ybzLN/MqEgtEhhBCz/" +
  "gNKIUAQ8+4NiSEU+yCwcHc+trpYAaOHyEQjaQeIQvgMNw2KrZD/85Cpn9jBf4WpOXc/hznVkM33XxQU3T7OA5eakcAryw4vgeaG24lA+iMNSQbMrXvvPnGWD" +
  "zRw8A1qVfrgvq5SyTmh9pPK6VEFIhtScj4Ik9PGJ36jr8VnpjjueXxEjvJM0RYPyERgZSqBoHRU6N3Kw81n0+J/Pfht4KsJhDvZ6Sb+CuUgbwA4V8Jp7xMtO" +
  "lPmPc+oafJFhYpXEgMP0+b7uWMwrBXUYicOqiO9U6eJsTtO/ooedeIa2def9SPKxomFk23Eib20vkQht1KO0L5PR8/n2bW+AoRfvDThwy1m++HRSlq/uMGxA" +
  "teaxYDjGVgpEdiFz3YiGhW+ZpW8888Qctipt6OerQGKUv4FbbnADGRpV7Kn2AI7mOXIly1QtaJbDgiT9Js25XJmjCJAabbZfyQAnlyIsVc/CwMlO1o9N4vNR" +
  "Cc+S3nPxmfdMl1+n3o1z8AGj1vz8L/GjDYjTuxJ3mkBJh2+vi/kpNFp6hpKJ3WWmipZADayCECBOKngaArl8tji0msjkJI+QXy5x0MHwfd2n+h8i4u0lT6aV" +
  "zbHNa/2UpEMDCJ5Ru6gawO5rBn/3ER72DjjxKHTP4Oy7KCOlXzsqumEr/9fMp+UJnp2+hYrTtt/NP6bnsn1dRYbTRfF6WmCEmlQQq5ma/UBJl51HQazOC2yM" +
  "BlryEcn2BV+rAgDYYY7Zz7xa+jUnt1gTdyk5dNFsWqy2CBFNUXtnl0BP4ZOHJwlqIlk4tL6r1BmDfyXa1KMFEu/N/i/xczmS0sgU+OuvrKn2Lcc0AyNuJnrR" +
  "cMGIkjgYk1ZvT1x0PyKO3EIGzGQiQi3bXAI8fdH8G5JAW3FyqqIUYp6SEAixOH4/j98dwc4519xim9bw0nBrilpkhmmLchT5WwA3Ei0IkxLEFJ7gR+d/WLXa" +
  "keDXG6+wGgFhRXdEuFRplZjZhU3Lwjp9+149Pdm5UfyjHXQVGc5ggdT8kBOJw80oRYJcJx9i4W5DtMX6vw2LdONbiTUalHRRY40oN6f/4p+/nprsJp2/fR+U" +
  "hKdGs3rFpOv76iDvQaBz7lhluvjEzTSTO9x0uMgLnSyOPLzSXz/c1QDmWhy7X6x6ez+n7wwXQ0wKIACFQ7MiWkCEast3ccav5iHFkF9w6f9Ys3tOfW9dJmRQ" +
  "NiBS0B4JIZvd1VO4JXy/tJfYvb35O1iWlsguwKjYE0qvS0cAqKZBxxQr9InU0S0X5qKRYlZbwHNVHwV+Q+bwq8u+1ng0YzlMX9Urv4j0y3qzXUyVl4Xks8KJ" +
  "0b8kkj1kiIlgYeDin3Gczs8ENOWumABeQeqeGzkbKPXuU7vNG0hGiIF54JC7ARR9t6z+d29r0aV0aGHfIr7i9VJiYpBclrGye6WBQQ08FHefeVpewke1bEGZ" +
  "bl4bET2Mthu/mYISqpHV3RdeNTUXnn/c9A16cx56tZ7KSDf0atMT2C8Ulk2nvS9UWnm+jv2SqkxZ+xYdui/oDQlDW1eAnEHoaKnNFO3+AWcKRy7hMAGif3gB" +
  "doKhhApkKOmz8hjZIcZ+49/3rAI+m6LjMCFC8Tm92AJOZK+OF8rmZwkxbCOZTJZRSGDPS6hZVlpmzBx06FZlRpC8EcfNEg/VjwpIDT5FZ/8kyx9QL9gDcwX3" +
  "3wPTOBAPuBo/ej8ZLUI4DyvnpyhYiG9RIhf/MMQcf8v8BxUQ2ACj2IoWXPKS5cwrUQcOe5LryMYiVwaeUKsHxENiv1+bniP1vyeJnrHLqT8g+Mu8A9ckLrrZ" +
  "3j+4oHIuILUKtp9EOju3m6WpAPGz0hXKmZQ9e0i0zpDR549wVwWxII81m4cZjFqFdIFKbtKYqRoEdEnNg/hMdofdYY12crNt953afwzyaUdTqgvDGmUX5c6g" +
  "QYY/blYHR9v06KjydCT77nIFWMWRIE3vnskK/j86v/wxtqXA+HwENGR2rYV9CnzQLM+cgfGd0P+1Fd/YrTuz6eylmxfjL72oAk3ft9j8CiLPeBckSPqit9KG" +
  "AnUDg6Ybo6F1bqwYcEoqmxFTcDU/ZDwicBwqc8CuZNQ+7ecXgc7DIJcjpgkNF42M7LQaJncqatTsPLaVaM4zYVYsPbZHV7HBUNDUNifoqqIpPZs12wd8KyJe" +
  "0PTkWexXuO7cdwS9FshrZ/jmG25BKuCStRTBio5rSuYFfmKahvkCt/etTuhfCXeRxh3iQe47vRPisKXxlS4chUrrpZ8D9uOsZlXsBn9L+UEGJkNcCUmJnOl8" +
  "B9/xoiAohQbWMoQX27xmu/ymfv2VWtkgTdUV1EXApvKoXGBLTxf3qM/oZQuv2fqGLTdcDNiqTGoOxCh08LcY0iQjAAWd4iyZTQmp9xRDqxwh7M/G/aN3kbG8" +
  "gWfV2IWjgaLnSDDW2d6UhVIhX+vclys3nO3jYWZnCdCdhJ8ey953+AsH0wPbPMBMO2KMFtzQXCqsj8t/Y3+FQpjxcVMXi1M3kb2iPNjV33nm4vJna9mt0lZ5" +
  "xpOHMmq1BcEZoPWd3+DkKJ0Bpv167IRxoKjZdMw13pMsZbs2MiUNuGhbacKH5tdj393El9cpaBM9qAPNYbeHMcCm9V+X+o0t9+M/4lV1EpQMgYMW35aE6ZUO" +
  "KTOXEMdY95vVVIkw5FcgfAknqLD8puG/ymIQ1ZV5pIITmXVW+7KixxCVGk8lRgJOQkSX/hXtXQyu1wf8MsswXItIR3/AjjXakA+1REibZbovVRDBzT4Eizjq" +
  "tfGJLWcpnAEEKMt7mFmeBbTcQZYa+1FynYK33wmu1gFjFKRFW8XVoCgcOqCd0ZpnvNd8NBNZmxTyqFa0DoHlhntPAs9fo5xCgzH0VSeNzliVvQAANnDSOynT" +
  "tq3F9ZINug4iiUyVBXRnQ9Up8G49HpbQEShRoiQtdEkom/la20A2d255m+zrGhMHWsvkdHdC/vqpKeHj9doL0yxMY4zBtoMQ09X67S2h4Sda9RGnvWgk4yEO" +
  "7cLbgJAr6kIUDuVPTrwN4TlZMTZc/N5YX6uSqxkvUyHZxAc4DU4mNtLLxH5IqpYSkjW5hj8rAsLCfF51hDAelM6pZh5kTWO4gJ7TgsGJkEiwPtUSJT8Z2mAk" +
  "wqtlk0hAtc/5JCDf4xEjWDpccEfHaiLGRZoZFZ+lOfnJuNDH2SRBqtnqTtHvOnUKtRQUwHI8nDt58LICnTEly+Do1kLMDWwTmWBL2CJXCAZWZiNXN4EoEO2M" +
  "z+28tL3X8Gp29+Ds5uS00OpGqpzwS9b9M4mlpOfczv4OCT/DNcSjm9b6QKvsEMIZD1U79usdwohOfsYWFXd7hl0PRw9HPNFlzX3/hv3Hq0po917kmuIC7pJ+" +
  "fubm7G5Ofo1R6ekLxS+Tt64l6kI0uJJqKBFD5bjBBrvJrfTErML89oP61GSps63zvLL6GyFZbfbMuA1F6GaaD5JaB5NmCkB805OEysKh6fHKwVhMWqiE8dQZ" +
  "R+Fxoe1eVS1+YBXAOLnHQX3GxDyFweNNdCx6qVarXxtqZf/scbumQ/G2Zd+pFPkb7UDd0OeyGeA/yPKAMAexs8GO6OOKreS/KQ4G0jgueNI5uX6RGAf1DLyX" +
  "YhK0/viXyaP0AtNMo5+2D04hxppjfyQm13paXDPb+Xf+oU4Ll+n1jh2UfiJZMK4MKk0mJNWrGWwe7ZnTsszbs9RwgrLmR39T/RBJ0rd2sCy/cIv6stCFyzzC" +
  "pFu/9Kl6mHjJ0PF96yK/iktFj5YWulRfgOtEYGZORqN/mwJ4I6jAA0mAxfOF6FEVjJyEr5AV67YTJg7G989ZpuhzqQmHio6Op8RKa8V8Jy+X/Yq4GTdIFs+7" +
  "6z0lbr6UfJXxMDPqXk31kP+L/TBPnW71NeDtYIflL2W0ereh7ZUlG2TtPh/viAf8NS0jBCjkj0iqW1RxI8MG5sr9Eg953o8plp1A0LPjjtYGLRUSAPmV13WR" +
  "96DnnUQTHt+QjELCe5HZCz5H+93Hpzi6sOwp8AP1m7PUtnWtzsZ7ih9EMwmUScAxjnES7lRtQcgUb4jJPiwcHFu4HeDxO8qTjhcteIvuTPMx4XwioQvlHBKl" +
  "LHJiwrOEW6awqVjLSSIyC+w7F/HAK7wfmAtph6/R0210mSXnE6HavvmEBp7dvqEYrWpK8sxBjcgWzsz/5UNauvbeXUL/F/zzywbAeNgmE1IAhQaZ8xZWt7CP" +
  "MHQEsnjBxuhitNYD+bJAjh0TLABf/IHSWgE9EYJsVWFoL+1SjfBEvmIki0z/aPWqODY7/rrS2K+1JyWgIF3mTyRzp0JfZREVY2mR1NotvOTVlKUvrNhwL9Wk" +
  "eGPTX0YmiP4apdzxBBbYwKuXyBb0O+j6l8cDMNaCwQoJn69jEXnOfqjkPB7lhu5duxhC/255te75/gFrsqi1m0t0kp3fM3eGjVx0RCPiP7olngLYYc0ab7KJ" +
  "KqKmQ0U3QZP7QSuF0Rb+u30c81A/FCGR/CmAZr9gHN1BdkFCLG6sR2hat48qE/fgDRHbrLrFaxIQtzwYsvc+TOP2eCdC4FhRt1foOwykiiR/KA9oMUPfk2I2" +
  "BDl6oVF2llnEi5mS5mTeBzW90n4Zi1eZTE+AJU14eUHmcuHBM5kvGXhkAJsPVB84qeDpZBeB/4rjS52LfmhMzT+Y2qfjNJUvwtiNPDZaeZTg7g/f9BDlDuO4" +
  "WfySSsR2XmXLEF3nBD8+rDzSyoI9RQVxtfPyrfWIbG3LPR+Id3fqVLej5f1OfDTNtLxLis+ijF7qK63V8yhD/p7vwVYs660ZhoWDvZSlRPDsgrG4B1VwP5Uw" +
  "RdHPl/rcETcB29AamYtvU/1AxKQDhakGf6jVei34p1tQGuihyvsbJvObgnAz25pee5uT4D8Sk2BdQm7nTKiSqtMz/8uJVCt7NDzysVgeU21CCLufHzfIrG8J" +
  "j+10O0nZNp/CL8OX5vE4SofbrgREQnrW9WbA/K4T3p/1q5dccXUsjOp71jEzh8+OQS92cy7U6fK4ZuP1IEdCap/fU+w7Ng4jU1DYNRJ66GQ209HyIWTs/7Va" +
  "FrQ7OsBhKHzTCmjluYOG1TGkEbCCi4s+rhepepHwyFRVCRVH+7fUeYuRQ0K80+i/kimHI9U9boj17IAD38r1ToHU8feuusfeNvowEtz1/B5USaet3xoTHS9q" +
  "Q6S9Dgmy5MFKEyvi5pZPK24LMz0+KRgcpBU2LwlyVbwnTqhVbl1Ylv2Js49yZC6nK/Y+EiHL/EKO0tqK37tV2v2AzmGc37LSA2oGKwY+i93hgwuwIHHfTHuF" +
  "Z/JeTBXp4Co/9hv9TMejnbcqZty1z81t0/RgkTTVbUF6Kw/nuolt9GRzm21pSgQ5bvYmsPMXOA7Cm/VYVxJ77+IvHzvt7FY5QQkJ9tpL3+yjUwlVQ7Gey42i" +
  "Ok5eMVJIj8xh3dyX/DdKRf392+4d3AQcWS28WTzWX1B+P9QmILih1iOc2g2IVh5XLlgFZ38mvHsGsynnZDUpuKfMVxCQhT/5ufeMeCtkT2KmR9BfdzpASe/o" +
  "2Drsi3CU8EvmjpkLcy+zh3vpfnjv2kQhRZykJZ3kGGGxGd0+7Bj9abN29XwHHDX42EtT+GJdbr1octh+Ehuv261ctRYd9cjmkpK3Y3JtmV/BHywMSrIsQB5L" +
  "qozPkTvnCu0l4FfwQNPU95IkODCS6KfUfk0yQ1MpywDtbqt9VnNjrSc9sn9ojAbv2lCfXGYgIlJOn0HTC75R9dJHORj1H+gcO5HQwRLjglFqnJ3obYpFljwv" +
  "EuFsJP1FyyWaa+8XkUEHsb2/qF4/bv8hDIn43LppRtPIq1i/ELsKkjKBSXIrydA+ENUwXpmtLZTTI6JkMRpy4p+Jk3C+vwuhXWBigGdIQfUalMphUSeE1pam" +
  "wA5oWQn9KD7KjNmLKPyVxqbQRBbfDPjWiNekQDG/vtxF2GCPdoAy0v6wZ4bKm6ieuoSl4D3oeXLFMNYX2uX5s2WJnrkTRdiCuopHhBeiLJAzcRWkjL3B5Rm0" +
  "2aH48LK/2Ux+Ex83F5IecUuNsyFKRPe8ElIeGvf/RyAZIXMaCvDS6i0/ZR1f/8HOBMuZlXEWMPGEqGHMk3qTqzHgnHKNzjOxnaArK39XmE5aOmjgJCRnfY3c" +
  "RuD7r11ukL17pYjMDX3KdJDFLrnoC3ymlOodmARLFiR8eKBryINRYhSPlYQi/GrKcq8PhLe/9gqOjYLrjBizhuTqDNEONd346mEmvm2NV4DWGHaduKrM2WR2" +
  "tZFomqCph2zGyesrlAi8BAxo8LYnh+HFpFg1jOV2iOXCLWF6QIv36+v4Ih44E+mdBCNk/zkt4jz56t9wBsEAUP7fAe3eaTO3WNRuQhwp/ecAWlgD0p2fI5ZZ" +
  "z+lf2FkVBsUnqV9dulH8H5uObLZfE8VmTal4W3vqHAq3g9B1v3c23FW+i/htO5/8sCW24yo/QZxp8gVPxqi+Puq3dJMAsURh/fkn2WWkHQb9QImg+IXH2yBA" +
  "QOc4Zkqt6YibpZWGCEt25Rs2MjF6Ltlv4rvkCAgAtKN5GR8VHn8TwvD528uA40dtNkbqaJOkD6dOhIf4NelYomCAiZXrdCoYhn3EfR8WkdekGpccqvWsYrFG" +
  "OX9J1Y8K7WVb1H2V1+PHPUGei/hZk9wNqIAvTXlacRSdpm1mlDdfVcWhmrMViu6rSGGdE9aT7XIxSqHnK3SpULjgmNfRRVMKMjACRKMO5bi+APKAFnQ8s6w9" +
  "XmgKrRjKTXQ88Rs6Q5ZkuAhBp9LsqQa2ZTcJjvODwN/enZJQ5vGySHKfo9qqndgXwOzWrRUqwx8W8LHC0ek37zEo397yCFhPEfG58etfSr5auPvx20ieaImz" +
  "Gaou9V7+GUY0rfJJ0C/07aTgiIY7Dhp6EIhVSQHtiCvTb8GZBB6KjGMJVhxUrk/4kyC47kycvTR2XEjwF26A4m+jn+YqhXa9KxzB/0glCA5X7e1HmOM3I70u" +
  "n+srx5BKwTcyGChPKKilkt8sOxetCjTrq7veI4a9JmWbf1Y8o7AGsSZq5OoaRHjWIOAg8FN8G16q7qiJUsbNk//DjNd+l8B+wqA5ACast6Y+t3BrNKh6n9l+" +
  "OBF24OHn3lOdD7uUbyTE4T3Z9sFZdt/g1ymtbqhWE/vXItAbWRBhCarIni+a6rxSqXtrdNmUaAonVKKOPhxZQ5AWu8cHU917dc+1i+vhu79poZ9UZR6IFj5I" +
  "QGyjuscdkOBUtTVyjY/GBuWeYHJL2GGr2ro44Ixkb6abvSHi8+uMCdclFBQl5IM/4GNGXX52TDgqAD8/TTkpN2pc3xihzlu6gOT+EB+DGqvlMPmB+p6g1YHS" +
  "/wDG00mVuag/3XEdNzITPDlmb04aRDHCYyPebCJwI7JM77JJIJQOmYYu0gLRPKj5I/gB3NWyunqY5n2l2975uXnNalMNTRrp5l6odHJoFa7Xace+qC9J5UaF" +
  "Wdx9dj7ThTW9q8rkK0D7yyx9xh1Ike66fPlsyIaFO0KxWCY9vXbC4Y9MjES0NevAwlEq9bkwrWKJrypZjMdaOmKKo/aViiOnlAycyuCNxxkd4yLjwyMZFk6m" +
  "JpfrS+3qzmbP4DXRzfGJ9NduETbv6sL3mUP1FXf43mn/KaRrIFoJNVQ6joRjAyMunGwD9+6olCa4nYd1P5mBrH4+NtJAglhgMx4KNd65TmoTNdRnN4CPx/9c" +
  "mQwarzTrfaMIWrWKBU3/tnb9zGYCzhO/EYZEBJ2AHdMQmzdvK3MY9F8d3GPH/5Y3s6//Tbuj5Vnp4mZ7P6rBaNLVPd0Y2pUH+xHyzQHp2iYYMoCUwR8CU8an" +
  "UfSJxr74TeecF0nY+jkwwSTvaUuO5gbU+ncZUaQ05vwWQZapGw2gjsu/rL438M8ab7tWnh/keIReHqey0KjwJMCLH0n4i0UrGicPtzAoU7hrNr+/Op9ko6oJ" +
  "fv0q26JLZ0fEExItOwF/KsebSEZ7cvirs1pm0v/fe5ICz+K6sBE6QIurw0uGyzhkbaHsSYosedzbAEAhsT8BKSUbR6NNyDlwzNEYBGw1FCyFekMVh3BoTCGz" +
  "ZkNErlevFECGN50IIdx1t9jt4ztUMXkJiJYTAH/mdC9b/ouC3MB3kg5cTZ9dU+tleiJGf6TLEzpC+2KihbhC2k7mYCOnnrU1nq8diyTOvCptuC8OR3Xm/VtN" +
  "FNBeCmXeU4TrQSKDm7/AswVIbPylybmlhnIMofsrrKq/BJw27o1lUfXz5UtKNcwWtCWRuBI1E6rCKwtc6M/FYzX6P5g0YoT7j9C90Cf2UL85/HnSTW2xCd/V" +
  "/Bg+ZIIBZIByR4/eKJ6eUr/jpWvyE3NoZ+zFIPGi8IZU8KxbmAQ5rLg0DrWNvofLP6P49MNgQbXRwxPNXrIpWCjoBG4jPrY1RlgHwNwaTCrseHtRVrsFf8SO" +
  "fN6Acw6lj/CVq37jZX2suL/9U062PjUMgINNctMWN7wIuC228OlQzrIq675E6+g6dJE7x1spWS72B2WIyIaV6NrgOGnhujO1G8AeO914jW2VDR46dkBilH1F" +
  "lTIwAh5NKt9SSo+mtqGXEGz5MHoiKORg4cVVAsRHikjfXuHfbiCgVwuW2aQtVMEOInAr1cIMkx6TAv+HUkbSrvyKluDHjf8XwvIAhVqM0w/PX0o8+JClTsT3" +
  "754do/MTIwQEsRrrxEsGjI197346LipP8wU6cQxIgg4Iz5XqNx+yHKaXelwn2rb3NBRb5VuqTEx3iJ5exq3D+N2irPrVHzMnw8Mmnlex+PeWsIyhAdxcUO6L" +
  "LMCX3vmpNPxolhmnEFSWntto/DSB5Z1rqOXxB7rf2gYJ6wd+Nn1KLXvLxLw+/foQotJH8at14Mq/fLcY2hTYxArNSqB3seJbcLqUuXhdRtanqfoY0qDWtflF" +
  "dDcXiJUbXIoq5DSBRo24BzDkVv1F6kUtsiifoS5JcsyA/Nxl9Z1TcJsJv6L/z7wMp6JWArCDX9KfR+8i5AJvcsxeSx2DRym5vrZX5w9yVXpeWGptGeFCRKn6" +
  "vJFKPgbMNu611I2BPdnSOMjfONRFcxA4+7w5M+Hi1jws4oC65lrsVjHxq8dxRIlDZb9luXybd9QRYTzfvODKWEF+9xaZwuHt0cXqeMsvUE75v2V5MZQFXC/y" +
  "L+9/sGhDUebzFNZxUTs0fCJzFW0CZGUD5TAt4rrmj4D+OBOA0n3zCX9vTrEToDATRQs7wA8/MLcUHJd2cOks6AzMxV6iM3Qf7pKhZKxjUyM9sR3rJeCdy2o7" +
  "Ap6UOABbFgAAAE+Qo/8A8TfzLUGhctY8g1zD8uA3+xweNbEgyBDYp0BhpxGraaM2+NIVES60kqP9jqHCbSR6Q26MkwCvygyFRghc2CdWf0w0zfxXUz258OSW" +
  "OBd0AGaU51RGO66RKuXfNUnWOEmtkSbCG1lKdPgQ55o6gkQi4v4bTb4xz6V/4XVCYdF8OUgWaAkjIkV6tdKpbYX2Jp80ROn/+hBX9/zb/My5cdnsrCZi5dW/" +
  "/Je0HnkuM+DFyqy8OQGHQA/ygDfyHAHUq9wP2Y8bWHOhXwuQvIniIYyi/gYPNwKACdKzQwJ+9jSfttzdEx/o5IXJZ1DgE50Zt94Md3bNWN1GxrvjbNvcxMmO" +
  "zecLkg4jBcX0KZm3vrFwVCPID9CJ6vzKhtKiYCHLogvITrhPw/xwEY/v7r+qjZVz7heHLDQ0HURQaj13a1OsT3GFjVvTVQ54aY8gjC0iP15+gEIA4RQL0amd" +
  "xsmYrG+CTsIAVG6byIFa7dVlrXvenJ7bw86zkpaZK3pYJ//A0HZVgWIeN2ck6o617Gz65U+x6BN/vECFo10Cu9ow2uT4HH0BIkI59hswEv6gig4WHNruPoLp" +
  "KaNSSgLmgCq+5kDQVFNpubdNBER3y2wmR9VjzM/hkBqPzqYzJHHRqRffuFWZIPKJC8nLsTbgIGTSLFLu2IH468HITtQ5FXh2NZmW9a1zoF2tQQEZhXFwRRkE" +
  "Qeu5dv8N/5YZ2yNO+x1ZHLQW5/JMrkyKcawex5frTL7PIOgwTgaxiPoCKVPMn53pyYtoKiZqa5YqqMvyevKhTP9n8y939iOyV3aJLgPCNVzPB5OjVnxzQQTQ" +
  "6YYTK6S1K/GU6+CRS7e1qcSfMmR47d9VaGZLNPTvGroDeWmMEpAS2r0HxdtmIbBJIMUyS1yzZLf/UW75gtqOHYg43T9YS4EbVM6xjfcX8+3t8zQs7LEZ93nS" +
  "UvsrKfIL11g+ecDMXee/9ZoMiZ2Tw+DRSn29BKZqdB045ySwqufY/GPzQzoiH54rBWoHC6WaoFQQI1xspNcPy2obb634FqPH4MbhkcTH8UDtvxqmGoICedyd" +
  "QQcVXnH1+E3N/Zy4FcoZaD9TY7ulr0qK85jG2NyoEuAt6jdUq2RPRbrhhsUbfa5CGD2ARN9GaNCHH2aTeo+pGMvcS4ENSTtBqCiyqZlwxwW3n/CXFDQvgUpv" +
  "pzeYQa6KUuPCu+9epg4jNkxsvtdol6/cZ8a//KzITZUaeq1bMRhz286EdxNmVPOk+EUJijtkoWV2x794+rujkt4v4Y+03J0uJ6jFYrM5Qs98yIybwD+CUw91" +
  "oPb0EHrVLkJc/tIogke8CcHS+6zj/n9S8vfvnDiFeYwGzFGzFycAkp0xypR1jNEy35WxdAwzR7BAYhwpbnMy87TL272VkEMOFNFz5Mh5C8yDbK4qrWdspwu6" +
  "jZqnvwlC3Ckh86Ska2BnDD7WfPOI/axtDMN5fGv1+TKhRKXftVzM3N52026kdDQtkqEkQ0nZjZAdQBwJDlUAmzh4hiOfheOPhRJXCkBukqZiqd+chDfWEMFa" +
  "Kus/QEGgPXbT0Pp8XUadbo4f23p3YdaAA16VZYMjSnysE9iReruWN4zWTwbHCdiMF4KW8J/9ZTlwwLumbPbfaISqyRq7TpGXCMq4fPUXBddFQIRVLywCKrhz" +
  "/wnhjOlgXi0jnH6h463ZdVFa4gjSnAAAAAXJUP5sBE9AVlqQxDJDmyxBsKQ3cAA3HI9BVzPL5mcMvhKmICsf8gq0BiSlbJ6wUPtr1F5z3qg4L/Da7V/YBDrN" +
  "NLDgBZ372BYP0Kl8uz4d6sTSMdxBp+bH+o7svpEDh/hTTAN7ISNrwtDKiTBe24srbRJyQhv8IVb24UNMuI8asyo4NHIrBf/J7ZExSr3pbQwb00/qDyJYphE0" +
  "rz28B9RtxUQUkfvRmRaZHfIiAkhtzA6LgUZRToT8pt7Ss6q/ouytZDdeDsZKKxmTv77vJDnHLUXVjBTpjryvV5FpIOC+EESqmARn0SL192tcx+CfH2RhZgoO" +
  "6WT+0oqgudH+D/cs121F0Sac4EqqR24SmkOm/QXu1DF2GNwCJIfX2XswwJ8T1VXJS+lrmWvCoYekTU4y1PrRd7X4P1Xqm8T8dwn+YYOCwBM/1lycSk6nGJ38" +
  "h9PGBjq/U9H1HDr/2nHaQm8JuVuwu4/YtOr8RrARDULwfuhX1Hu1twcO7c5z1KkikslnuvKySGSIlh1qYEUBlyMDRkyg2g7U/WyTqYAZ2opFfyB5G5AfW6yQ" +
  "SeWrcHiCJMTJZ5yqGRHfwNCQ4X14rud4x37+KnZNYlRurFJ81ukqybAaaZmkOXheZ4uY+vJf8H9slogqHm04AJ+p/RgSkjDf4G2FDTR0jsbMii9BshORKrBu" +
  "sdHRPLKaBt9EPEfrdH4vYvkHr6xFH0M1UhW7aqFUIyA50T+9sIn/G84WIujnsktGzFM8tMgAnwAeVfwCuZGI8F2NdHNh+aiUhFRNy2Pwox1qlKNoIX0do36v" +
  "VzlK9A7mC3VOQ08HHjmESi1uipRHvxLYuEQxLTPLiUc/1CeSQM8Qz+KN1oASArgnpqL07gBSJtZjp6E7EkY/qsOnz1dtkEq9/SBOwA+2GpnI782npGu658Sh" +
  "kNRbIbM5RueOcarFxFjYy8Kfln9nc5hC4ryOvRnkv50KA8jM+KPfOdd6Kx2lzb37vEM8jbpCvYaDAHYQlcm/Xe6YSqailKTm3yWHBg8XsdjvyT7EdCIr8xCv" +
  "aegFzqHsJh+TjQ0m+is0YAtkP0rY8xzJcqqd1PEMppIo0qgzdQtsFy5V9C6XzMxk5xf2UdmFwSR8Zs700ans5/LHQQjW3t/GaV3O54x2tHXrkmSgtdj16BDk" +
  "v9khr1bNjVSUmFrBKTyI/ocyNPSMW2bOCMpw+cKiahiSVjc+YANydLVMTE5bybnBpestgHOq09yG5MYZu/kg/RfEXfLFEu2lBgCB7O89MxL4xmkGNM3iCt7I" +
  "EoW3zd9TegXYJWtPNeyySotUqpzty1hT+zR1Iv1/Tuzy5KxfP4TScerKuzUMw8SO3HzDUZ4CtkJB3oRd7bAkwQ76CUXk1qmLv7rVmLQFNurWFmrOAdxre1uJ" +
  "owWVV9pjr6a1W+edCYjNmooSoxzp8X7EMw8fHqMBbDKqWaQUO7+NBTLFsUibdXbdVAN94vWORcEJgEEi627B65j91rKI8lAUX0MhrrasHlEzURdnVMGfBee3" +
  "kqCKFymQfZYSVeAteyhr1f/+Coc7gheH+WbWY1o+D/1V7SP7TI7Z+TnBTqp5Io8AlYfmaczrARwc7SRCMMxyy5mhzxm94+R3wIEx+y9rrUd/8c27M3VHoQ7B" +
  "9tjghD7tUAAAAAAAAAO8CSYlaYwdOJUd7Wv/NVu6YRKWO9EI4/d44b5hBxx1dTfkpja7KhqXSP+Ni7T2mEt/cjiU3gaee9+v9dYLlKmTLJoqSQLABus2dHLQ" +
  "e1WhgEAB0TLqfUrghKvN47J5kY1O3FM04ujSeu8snv6+Fj6B16KSEWB4tiLaCSCBcf2UP/fcbW2dI03a3Sq2L3Qk6g04MFv3TzxZsB5t/XknIPWcM0I3tacD" +
  "ujmJbFMJCv0mmz6Dk6hIP6dsbjVcPgxdkiojYKHMG7Q45qI5NZlyhuu4x1cdpHFau2jWPPb2Hpxs0GKWovKYxVgFmoSAbaE2z9wgy2MTRjdKCIrzUu3HHS+S" +
  "JbQOo++8sglbU1eudb3ggV7YNj0zv+nTkln8duRYmBuMtdPjusSWxYkOlJWOueX5qetz2r4ALNNHvPg9X68ZkP5O2XOJaAgs/VWj2J0I3sJo3qeikYST6N8e" +
  "b+LRM70Wu0VxFx8qcAZwK/NAtLTuJecM5eDvCkdFfFydYS3GF4cjw7GAfkVNq5lxyGL7xmpmhPJ6Sk9e7yAZKSvyBTlBzRd7CfBDcpvzZuPEQzIUbFA3CdbE" +
  "eg2KsoZLy1QX2oePSfPUayTM5KK7/Zrrx5ThpYXMf/M/vR6FHvspphgwMjQ+6p3ArRW1P1cV59YhiAiNCFo8tgZMwsfMmMYozpqhWWOwR8iDBf3BKKAkRj7K" +
  "sA70j0hB6M8fuXmSiYhIMuH0z0HfeoLKQ4Z31k193ajk/DkaLSxC12yaxD+/x4eIjbQP05sxEe7nPwfuHo8iy2uVG+Z4xBRaBNvCL1iPkLsu7bX1XR1yrX1r" +
  "eq+S0/vbnJRgqXXN1L/EVcYwDtPIaKRm9LFQQEL9SSuLR8v4AXH3es6oy+5zbXw1LLbXr28L33mLs2KBSZsE0AgpTFM9/n6bIcKpI0Ju5QZ88FPU8TnUjTAf" +
  "06RQgfLgAJSELlvxscThI6s7hbtakLG+bnnAQ5o4qa64xucbhfpBQN6snIAOkimxYabK1yYAAANwEAAABofPEa4wDAL5YnuGaVSLKlPm15J2nLH2Jn8bb5Ss" +
  "/u9WXUKIL7ApHQiXki98pfxY2UT0jXPr6qw0ot71GZiw6Zh2TPu25QKgNNuuWwDUnL87B57vJOGI03/G3Hn0/UMqkYR8L6kSWbtaFxbzClhLzGDnJ7fRJ0Jt" +
  "e0bTHQ6k+BkZJG9z+18hePUI5IU41HgjAA8wsWdzSe6BfY45LQZkfdSiuqCTPFmz/gB7Qo7uR7KWbiSlfwCUEMBgbuR+kKxJPA24uQuhZyX16HThAjieryTQ" +
  "ev4hqFZ6Cbids3EfANiu22XPNdOFproLiBmUcDAMdfOgy4vaiRFt+Cl4i3NS8EwBbJlkaPkXFQABBcumts1AAAAAAAAAAAAA";
const embeddedArtBytesCache = new Map();
function embeddedArtResponse(request, path, base64) {
  if (!embeddedArtBytesCache.has(path)) {
    const binary = atob(base64);
    embeddedArtBytesCache.set(path, Uint8Array.from(binary, c => c.charCodeAt(0)));
  }
  const bytes = embeddedArtBytesCache.get(path);
  return new Response(request.method === "HEAD" ? null : bytes, {
    headers: {
      "content-type": "image/webp",
      "content-length": String(bytes.byteLength),
      "cache-control": "public, max-age=31536000, immutable",
      "access-control-allow-origin": "*"
    }
  });
}
function narutoCoringaArtResponse(request) {
  return embeddedArtResponse(request, NARUTO_CORINGA_ART_PATH, NARUTO_CORINGA_ART_BASE64);
}
function attackOnTitanCoringaArtResponse(request) {
  return embeddedArtResponse(request, ATTACK_ON_TITAN_CORINGA_ART_PATH, ATTACK_ON_TITAN_CORINGA_ART_BASE64);
}
const SERIES_ART = {
  "naruto": { path: NARUTO_CORINGA_ART_PATH, shape: "landscape" },
  "naruto-shippuden": { path: NARUTO_CORINGA_ART_PATH, shape: "landscape" },
  "attack-on-titan": { path: ATTACK_ON_TITAN_CORINGA_ART_PATH, shape: "landscape" }
};
function seriesArtFor(slug, origin = "") {
  const art = SERIES_ART[slug];
  if (!art) return null;
  return art.path ? { ...art, url: `${origin}${art.path}` } : art;
}

// Corte automático da capa p/ série SEM arte editada mapeada (pedido
// do Luciano: automático, sem edição manual): rota interna busca a
// thumbnail do 1º episódio no CDN do Cinefy e devolve cortada via
// cf.image (trim na faixa inferior, onde fica a info de episódio).
// cf.image está disponível inclusive em *.workers.dev (doc oficial
// Cloudflare Images, transform via fetch); cada transformação é
// cobrada da conta dona do Worker e o resultado fica em cache na
// borda + cache-control longo aqui, então o custo é ~1x por card.
// Se a transformação falhar (ex.: preview do dashboard ignora
// cf.image, formato não suportado), redireciona p/ a thumbnail
// original: card continua com capa, só sem o corte. Só cards/meta
// da série usam; episódios mantêm a thumbnail original.
const CROPPED_ART_PREFIX = "/artes/corte/";
function croppedSeriesArtUrl(poster, origin = "") {
  try {
    const u = new URL(poster);
    if (u.hostname !== "cdn.cinefy.gg") return "";
    const m = u.pathname.match(/^\/videos\/([^/]+)\/thumbnail\/([^/]+)$/);
    if (!m) return "";
    return `${origin}${CROPPED_ART_PREFIX}${m[1]}.webp?src=${m[2]}`;
  } catch { return ""; }
}
async function croppedArtResponse(request, url, fetchImpl) {
  const m = url.pathname.match(/^\/artes\/corte\/([^/]+)\.webp$/);
  if (!m) return null;
  let videoId = "";
  try { videoId = decodeURIComponent(m[1]); } catch { /* inválido abaixo */ }
  const src = url.searchParams.get("src") || "";
  // Validação estrita: só thumbnail do CDN do Cinefy, sem proxy aberto.
  if (!/^[\w-]{1,64}$/.test(videoId) ||
      !/^[\w.-]+\.(png|jpe?g|webp)$/i.test(src)) {
    return new Response("arte inválida", { status: 400 });
  }
  const source = `https://cdn.cinefy.gg/videos/${encodeURIComponent(videoId)}/thumbnail/${encodeURIComponent(src)}`;
  try {
    // Thumbnail típica 1280x720: trim de 180px embaixo (~25%) esconde
    // a faixa com "Episódios X a Y" sem comer a arte principal.
    const res = await fetchImpl(source, {
      headers: { accept: "image/webp,image/*" },
      cf: { image: { trim: { bottom: 180 }, width: 800, format: "webp", quality: 82 } }
    });
    if (res.ok && (res.headers.get("content-type") || "").startsWith("image/")) {
      return new Response(request.method === "HEAD" ? null : res.body, {
        headers: {
          "content-type": "image/webp",
          "cache-control": "public, max-age=31536000, immutable",
          "access-control-allow-origin": "*",
          "x-capa-corte": "cf-image-trim"
        }
      });
    }
  } catch { /* cai p/ fallback abaixo */ }
  return new Response(null, {
    status: 307,
    headers: { location: source, "cache-control": "public, max-age=3600" }
  });
}

function bannerUrl(value) { return channelArtUrl(value, "banners"); }

function normalizeCreator(input) {
  if (!input || typeof input !== "object") return null;
  // subscription.creator é objeto aninhado: extrai id/slug/username/name/
  // displayName/avatar dele, com fallback p/ o nível externo (feed etc.).
  const creator = (input.creator && typeof input.creator === "object")
    ? input.creator
    : (input.user && typeof input.user === "object" ? input.user
      : (input.channel && typeof input.channel === "object" ? input.channel : input));
  const slug = text(creator.slug || input.slug);
  const username = text(creator.username || input.username);
  const id = text(creator.id || creator._id || creator.creatorId || creator.userId ||
    input.id || slug || username);
  if (!id) return null;
  const name = text(
    creator.displayName || creator.name || username || slug || input.displayName || input.name,
    "Cinefy"
  );
  // author= pode esperar outro UUID que não o creator.id (ex.: userId/
  // authorId do dono do canal): guarda candidatos por NOME de campo.
  const altIds = [];
  for (const [field, value] of [
    ["id", creator.id], ["_id", creator._id], ["userId", creator.userId],
    ["authorId", creator.authorId], ["creatorId", creator.creatorId],
    ["channelId", creator.channelId], ["ownerId", creator.ownerId],
    ["input.creatorId", input.creatorId], ["input.authorId", input.authorId],
    ["input.userId", input.userId], ["input.channelId", input.channelId]
  ]) {
    const v = text(value);
    if (v && !altIds.some(a => a.value === v)) altIds.push({ field, value: v });
  }
  return {
    id,
    altIds,
    slug,
    username,
    name,
    poster: avatarUrl(creator.avatar || creator.avatarUrl || creator.image ||
      creator.logo || creator.poster || input.avatar || input.poster),
    background: bannerUrl(creator.banner || creator.background || input.banner),
    description: text(creator.description || input.description, "Canal Cinefy")
  };
}

function normalizeVideo(input, fallbackCreator = null) {
  if (!input || typeof input !== "object") return null;
  const video = input.video || input;
  const id = text(video.id || input.id);
  if (!id) return null;
  const creator = normalizeCreator(video.creator || video.author || video.user || video.channel || {}) || fallbackCreator;
  // Só descarta live EM ANDAMENTO: VOD de live encerrada (liveStream
  // preenchido, liveEndedAt, type "live") e vídeo comum (liveStream:null,
  // status:"active", visibility:"public") NÃO são live.
  const liveStreamStatus = text(video.liveStream?.status).toLowerCase();
  const live = video.isLive === true || video.live === true ||
    ["live", "online", "streaming", "in_progress", "started"].includes(liveStreamStatus);
  const media = video.media || {};
  const published = video.publishedAt || video.createdAt || video.uploadedAt || video.date || "";
  const date = published ? new Date(published) : null;
  const validDate = date && !Number.isNaN(date.getTime()) ? date : null;
  return {
    id,
    live,
    name: text(video.title || media.title || video.name, creator?.name || "Cinefy"),
    poster: thumbnailUrl(video.thumbnail || video.thumb || video.poster || video.cover || media.poster || video.image, id) || creator?.poster || "",
    background: imageUrl(video.banner || video.background || media.backdrop) || creator?.background || "",
    description: text(video.description || media.overview, creator ? `Canal ${creator.name}` : "Vídeo Cinefy"),
    creatorName: creator?.name || "",
    creatorPoster: creator?.poster || fallbackCreator?.poster || "",
    creatorBio: creator?.description || fallbackCreator?.description || "",
    creatorBackground: creator?.background || fallbackCreator?.background || "",
    creatorSlug: creator ? (seriesSlug(creator.slug || creator.username || creator.name) || "canal") : "",
    creatorType: creator?.name ? `Cinefy - ${creator.name}` : "Cinefy",
    creatorId: creator?.id || text(video.authorId || video.creatorId),
    publishedAt: validDate ? validDate.toISOString() : "",
    releaseInfo: validDate ? String(validDate.getUTCFullYear()) : text(video.releaseInfo || media.releaseYear),
    viewers: Number(video.viewers || video.viewerCount || video.views || 0) || 0,
    creatorSignals: creatorSignals(video),
    // Tag genérica "filme" do criador: não agrupa (é genérica), mas
    // classifica o avulso em "Filmes" mesmo sem "FILME" no título.
    filmTag: (Array.isArray(video.tags) ? video.tags : []).some(tag =>
      ["filme", "filmes", "movie", "film"].includes(
        seriesSlug(creatorSignalName(tag)))),
    raw: video
  };
}

function creatorMeta(creator) {
  return {
    id: `cinefy_${creator.id}`,
    type: "live",
    name: creator.name,
    poster: creator.poster || undefined,
    posterShape: "square",
    background: creator.background || undefined,
    description: creator.description,
    genres: ["Cinefy"]
  };
}



// --- Sinais de organização do próprio criador (prioridade) ---
// A API de listagem expõe tags (quase sempre genéricas: "react" no
// Coringa, "games" esparso no gabepeixe) e type="vod" p/ todos; não
// há coleção/playlist/categoria no payload da lista. catalogTitle só
// vem no detalhe (ex.: The Mentalist) e esparso. Por isso: sinal do
// criador/plataforma (coleção, playlist, categoria, catalogTitle ou
// tag específica) só agrupa se for consistente no canal (2+ vídeos,
// ou coleção/playlist explícita); tag genérica é ignorada p/ não
// fundir o canal inteiro. Sem sinal consistente, vale o título —
// que é onde o criador de fato organiza (série/franquia/jogo).
const GENERIC_CREATOR_TAGS = new Set([
  "react", "reacao", "games", "game", "gameplay", "cinema", "filme",
  "filmes", "serie", "series", "anime", "manga", "live", "vod",
  "video", "videos", "entretenimento", "diversao", "humor", "cortes",
  "corte", "reacts", "assistindo", "maratona", "completo", "hd"
]);
function creatorSignalName(value) {
  if (typeof value === "string") return value.trim();
  if (value && typeof value === "object")
    return String(value.name || value.title || value.label || "").trim();
  return "";
}
function creatorSignals(input) {
  if (!input || typeof input !== "object") return [];
  const out = [];
  const push = (value, source) => {
    const name = creatorSignalName(value);
    const slug = seriesSlug(name);
    if (name && slug && !out.some(s => s.source === source && s.slug === slug))
      out.push({ name, slug, source });
  };
  for (const [field, source] of [
    ["collection", "collection"], ["collections", "collection"],
    ["playlist", "playlist"], ["playlists", "playlist"],
    ["category", "category"], ["categories", "category"]
  ]) {
    const value = input[field];
    if (Array.isArray(value)) value.forEach(v => push(v, source));
    else if (value) push(value, source);
  }
  if (input.catalogTitle) push(input.catalogTitle, "catalogTitle");
  const tags = Array.isArray(input.tags) ? input.tags : [];
  for (const tag of tags) {
    const name = creatorSignalName(tag);
    const slug = seriesSlug(name);
    if (slug && slug.length >= 3 && !GENERIC_CREATOR_TAGS.has(slug))
      push(name, "tag");
  }
  return out;
}
const CREATOR_SIGNAL_PRIORITY = {
  collection: 0, playlist: 1, category: 2, catalogTitle: 3, tag: 4
};
function titleCaseSeriesName(name) {
  const raw = String(name || "").trim();
  if (!raw || /[a-zà-ÿ]/.test(raw)) return raw;
  const keep = new Set(["GTA", "VI", "II", "III", "IV", "V", "X", "MCU", "DC", "QSMP2"]);
  const small = new Set(["de", "da", "do", "das", "dos", "e", "o", "a", "em", "no", "na", "x", "of", "the"]);
  return raw.split(/\s+/).map((word, i) => {
    const bare = word.replace(/[^A-Za-zÀ-ÿ0-9]/g, "");
    if (keep.has(bare.toUpperCase()) || /\d/.test(bare)) return word.toUpperCase();
    const lower = word.toLowerCase();
    if (i > 0 && small.has(lower)) return lower;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }).join(" ");
}
function stripEpisodeTail(segment) {
  return String(segment || "").trim()
    .replace(/\bGTAVI\b/gi, "GTA VI")
    .replace(/\s+[st]\d{1,2}(?:e\d{1,3})?\b.*$/i, "")
    .replace(/\s+#\d+\b.*$/, "")
    .replace(/\s+eps?\.?\s*\d+.*$/i, "")
    .replace(/\s+(?:epis[oó]dios?|eps?\.?|cap[ií]tulos?)\b.*$/i, "")
    .replace(/\s+\d+[ªº°]?\s*(?:temporada|season)\b.*$/i, "")
    .replace(/\s+(?:season|temporada|parte|fase)\s*\d+\b.*$/i, "")
    .replace(/\s+[-–—]\s*filme\s*$/i, "")
    .replace(/[!¡]+$/g, "").trim();
}
function isEpisodeSegment(segment) {
  const seg = String(segment || "").trim();
  // Só segmento que COMEÇA com o marcador é "só episódio":
  // "ARKANIS EPISODIO 1" é série+episódio, não segmento de episódio
  // (senão o sufixo "- MINECRAFT" virava a série).
  return /^(epis[oó]dios?|eps?\.?|cap[ií]tulos?|parte|temporada|season|arco|fase|final)\b/i.test(seg) ||
    /^\d+[ªº°]?\s*(?:temporada|season)\b/i.test(seg) ||
    /^filme$/i.test(seg);
}

// --- Divisão por série a partir do título ---
// Padrões: "Attack on Titan │ Episódios 29 a 31",
// "ADEUS NARUTO! │ Naruto Shippuden │ Episódios 499 a 500",
// "O ÚLTIMO EPISÓDIO │ Naruto │ Episódio 220".
function seriesSlug(name) {
  return String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
function extractSeriesName(title) {
  const raw = String(title || "").trim();
  if (!raw) return "Outros";
  const segments = raw.split(/[│|]/).map(x => x.trim()).filter(Boolean);
  if (segments.length > 1) {
    const candidates = segments.filter(seg => !isEpisodeSegment(seg));
    if (!candidates.length) return "Outros";
    if (candidates.length === 1) return cleanSeriesName(stripEpisodeTail(candidates[0]));
    // Chamada costuma vir em caixa alta e/ou com "!": prefere o segmento
    // em caixa mista (nome da série), o mais à direita entre eles.
    const mixed = candidates.filter(seg => /[a-zà-ÿ]/.test(seg) && !seg.includes("!"));
    const chosen = mixed.length ? mixed[mixed.length - 1] : candidates[candidates.length - 1];
    return cleanSeriesName(stripEpisodeTail(chosen));
  }
  // Título com hífen (padrão do gabepeixe): "O MENTALISTA - 2
  // TEMPORADA EPISÓDIO 17", "CÃES DE CAÇA EPISÓDIO 7 SEASON 2 -
  // GABEPEIXE", "ARKANIS SEASON 2 EPISODIO 11 - MINECRAFT",
  // "CHEGAMOS LONGE! - GTA VI PARTE 4", "HOMEM ARANHA 1 - FILME".
  const t = raw.replace(/^filme\s*:\s*/i, "")
    .replace(/^\[?\s*(?:react|reagindo|assistindo)\s*\]?\s*(?:a|ao|à|o)?\s*[:\-–—]?\s+/i, "");
  const parts = t.split(/\s+[-–—]\s+/).map(x => x.trim()).filter(Boolean);
  if (parts.length > 1) {
    if (isEpisodeSegment(parts[0])) {
      // "EPISODIO 1 - SERIE": a série é o segmento seguinte.
      const candidate = parts.slice(1).find(part => !isEpisodeSegment(part));
      if (candidate) return cleanSeriesName(stripEpisodeTail(candidate));
    }
    if (!hasEpisodeMarker(parts[0])) {
      // "NOME DO EPISODIO - SERIE EPISODIO 1": quem carrega o
      // marcador de episódio é a série; o 1º segmento é chamada.
      const candidate = parts.slice(1).find(part => {
        if (!hasEpisodeMarker(part)) return false;
        const stripped = stripEpisodeTail(part);
        // "SERIE EPSILON EPISODIO 1" -> "Serie Epsilon" (válido);
        // "1 TEMPORADA EPISODIO 1" -> "1" e "TEMPORADA 2" (inválidos).
        return /[a-zà-ÿ]/i.test(stripped) && !isEpisodeSegment(stripped);
      });
      if (candidate) return cleanSeriesName(stripEpisodeTail(candidate));
    }
    if (parts[0].includes("!")) {
      // Chamada + série/jogo no sufixo: o sufixo é a organização do
      // criador ("...! - GTA VI PARTE 4"). Sufixo que é só o canal
      // ("...! - GABEPEIXE") cai no slug do canal -> Outros.
      const candidate = parts.slice(1).find(part => !isEpisodeSegment(part));
      if (candidate) return cleanSeriesName(stripEpisodeTail(candidate));
    }
    return cleanSeriesName(stripEpisodeTail(parts[0]));
  }
  return cleanSeriesName(stripEpisodeTail(t));
}
function cleanSeriesName(name) {
  const cleaned = String(name || "").replace(/\s+/g, " ")
    .replace(/[\s\-–—:]+(temporada|season|parte)\s*\d{1,2}\s*$/i, "")
    .replace(/[!¡:;\-–—]+$/g, "").trim() || "Outros";
  return titleCaseSeriesName(cleaned);
}
// Temporada explícita no título: "Temporada 2", "Season 2", "Parte 2",
// "T2", "S02E05". Sem marcador, null (a fase decide — ver assignSeasons).
function extractSeasonNumber(title) {
  const text = String(title || "");
  const patterns = [
    /(?:temporada|season|fase)\s*[:#]?\s*(\d{1,2})\b/i,
    /\b(\d{1,2})[ªº°]?\s*(?:temporada|season)\b/i,
    /\bs(\d{1,2})(?:e\d{1,3})?\b/i,
    /\bt(\d{1,2})\b/i
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return Number(match[1]);
  }
  // "Parte N" só é temporada quando é segmento isolado e não há
  // episódio numerado ("GTA VI │ Parte 1"); embutida ("GTA VI PARTE
  // 4", "EPISÓDIO 28 - PARTE 2") é sequência dentro da temporada.
  if (extractEpisodeBase(text) == null) {
    const segments = text.split(/[│|]|\s+[-–—]\s+/).map(x => x.trim());
    for (const segment of segments) {
      const match = segment.match(/^parte\s*(\d{1,2})$/i);
      if (match) return Number(match[1]);
    }
  }
  return null;
}
// Número do episódio a partir do título: "Episódios 29 a 31" -> 29,
// "Episódio 220" -> 220, "Episódios 499 a 500" -> 499 (primeiro número).
// "EPISÓDIO 28 - PARTE 2" -> 28.2 (ordem dentro do episódio);
// "GTA VI PARTE 4" -> 4. Sem número reconhecível, retorna null.
function extractEpisodeBase(title) {
  const text = String(title || "");
  const patterns = [
    /\bs\d{1,2}e(\d{1,3})\b/i,
    /epis[oó]dios?\s*[:#]?\s*(\d{1,4})\b/i,
    /\beps?\.?\s*[:#]?\s*(\d{1,4})\b/i,
    /cap[ií]tulos?\s*[:#]?\s*(\d{1,4})\b/i,
    /fillers?\s*[:#]?\s*(\d{1,4})\b/i,
    /#(\d{1,4})\b/
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return Number(match[1]);
  }
  return null;
}
function extractEpisodeNumber(title) {
  const text = String(title || "");
  const base = extractEpisodeBase(text);
  const parte = text.match(/\bparte\s*(\d{1,2})\b/i);
  if (base != null) return parte ? base + Number(parte[1]) / 10 : base;
  return parte ? Number(parte[1]) : null;
}
// Ordem dentro da sublista por série: episódio crescente (começa no 1);
// sem número vai para o fim, mantendo a ordem por data (mais recente
// primeiro, como no catálogo "Todos"). Empate de episódio idem.
function compareEpisodeOrder(a, b) {
  const sa = a.season || 1, sb = b.season || 1;
  if (sa !== sb) return sa - sb;
  const ea = a.episode, eb = b.episode;
  if (ea != null && eb != null && ea !== eb) return ea - eb;
  if (ea != null && eb == null) return -1;
  if (ea == null && eb != null) return 1;
  return String(b.publishedAt || "").localeCompare(String(a.publishedAt || ""));
}
// Agrupa franquia POR CANAL: "Naruto Shippuden" entra em "Naruto" quando
// um nome normalizado é prefixo do outro, sem misturar criadores.
// Retorna [{slug,name,count,channelSlug,channelName}].
function groupSeries(videos) {
  // Sinal do criador consistente no canal tem prioridade sobre o
  // título; sinal esparso/genérico não fragmenta a série do título.
  const signalCounts = new Map();
  for (const v of videos) {
    const channelSlug = v.creatorSlug || seriesSlug(v.creatorName || "") || "canal";
    for (const signal of v.creatorSignals || []) {
      const key = `${channelSlug}:${signal.source}:${signal.slug}`;
      signalCounts.set(key, (signalCounts.get(key) || 0) + 1);
    }
  }
  const byKey = new Map();
  for (const v of videos) {
    const channelSlug = v.creatorSlug || seriesSlug(v.creatorName || "") || "canal";
    const signal = [...(v.creatorSignals || [])]
      .filter(sig => sig.slug !== channelSlug &&
        ((signalCounts.get(`${channelSlug}:${sig.source}:${sig.slug}`) || 0) >= 2 ||
         sig.source === "collection" || sig.source === "playlist"))
      .sort((a, b) => CREATOR_SIGNAL_PRIORITY[a.source] - CREATOR_SIGNAL_PRIORITY[b.source])[0];
    let name = signal ? titleCaseSeriesName(signal.name) : extractSeriesName(v.name);
    if (!signal) {
      // Prefixo/sufixo do próprio canal não é série: "GABEPEIXE NO
      // QSMP2" -> "QSMP2"; "... - GABEPEIXE" já cai no slug do canal.
      const words = name.split(/\s+/);
      const creatorWords = channelSlug.split("-").length;
      if (seriesSlug(words.slice(0, creatorWords).join(" ")) === channelSlug &&
          /^(no|na|em|joga|jogando)$/i.test(words[creatorWords] || ""))
        name = words.slice(creatorWords + 1).join(" ") || name;
    }
    const slug = signal ? signal.slug : (seriesSlug(name) || "outros");
    const key = `${channelSlug}:${slug}`;
    if (!byKey.has(key)) {
      byKey.set(key, { slug, name, count: 0, channelSlug,
        channelName: v.creatorName || "" });
    }
    byKey.get(key).count += 1;
    v.seriesName = name; v.seriesSlug = slug;
    // Fase original do título antes da fusão de franquia: é ela que
    // separa as temporadas (ex.: "Naruto" clássico x "Naruto Shippuden").
    v.rawSeriesName = name; v.rawSeriesSlug = slug;
    v.seasonHint = extractSeasonNumber(v.name);
    v.episode = extractEpisodeNumber(v.name);
    v.groupSource = signal ? signal.source : "title";
  }
  // Funde slug mais longo no mais curto quando é prefixo com hífen,
  // somente dentro do mesmo canal.
  const keys = [...byKey.keys()].sort((a, b) =>
    a.split(":")[1].length - b.split(":")[1].length);
  for (const key of keys) {
    const [channelSlug, slug] = key.split(":");
    const parentKey = keys.find(other => {
      const [otherChannel, otherSlug] = other.split(":");
      return otherChannel === channelSlug && otherSlug !== slug &&
        slug.startsWith(otherSlug + "-");
    });
    if (parentKey && byKey.has(key) && byKey.has(parentKey)) {
      const parent = byKey.get(parentKey);
      parent.count += byKey.get(key).count;
      for (const v of videos) {
        if ((v.creatorSlug || "canal") === channelSlug && v.seriesSlug === slug) {
          v.seriesSlug = parent.slug; v.seriesName = parent.name;
        }
      }
      byKey.delete(key);
    }
  }
  assignSeasons(videos);
  return [...byKey.values()].sort((a, b) =>
    a.channelName.localeCompare(b.channelName) || b.count - a.count ||
    a.name.localeCompare(b.name));
}
// --- Organização dinâmica de catálogos por canal ---
// Canal de séries (Coringa) e canal de filmes/avulsos (gabepeixe)
// pedem organizações diferentes, decididas pelos títulos:
// - série de verdade (2+ vídeos agrupados, ou 1 vídeo com marcador
//   de episódio/temporada) vira sublista própria;
// - filler/especial relacionado a uma série do canal continua
//   sublista de 1 vídeo (pedido do Luciano: "Fillers 101 a 106",
//   "Rock Lee vs Gaara", "The Last Naruto: O Filme");
// - filme solto ("- FILME", "FILME:", "O Filme") NÃO vira sublista:
//   vai p/ o catálogo "Filmes" do canal;
// - avulso que não é filme nem série vai p/ "Outros".
// "Todos" continua primeiro e o manifesto tem teto de sublistas por
// canal (séries maiores primeiro); rota de série fora do teto segue
// respondendo, só não aparece no manifesto.
const MAX_SERIES_CATALOGS_PER_CHANNEL = 60;
function isFilmTitle(title) {
  const t = String(title || "");
  return /(?:^|[\s\-–—:│|(])filme(?:\s*[-–—:│|)]|\s*$)/i.test(t) ||
    /\bo filme\b/i.test(t) || /\bfilme\s*:/i.test(t) ||
    /\bfilme completo\b/i.test(t);
}
function hasEpisodeMarker(title) {
  const t = String(title || "");
  return extractEpisodeNumber(t) != null || extractSeasonNumber(t) != null ||
    /\b(epis[oó]dios?|cap[ií]tulos?|temporada|season)\b/i.test(t) ||
    /\bparte\s*\d/i.test(t);
}
// Classifica cada grupo (canal+série detectada) e marca cada vídeo
// com catalogKind ("serie"|"filmes"|"outros") + catalogSlug.
// catalogSeriesSlug só é o slug da série em sublista de verdade; em
// Filmes/Outros é único por vídeo, p/ a fila/card de série não fundir
// filmes avulsos num card só. Retorna só as sublistas de série.
// Franquias de filmes: sequência do mesmo universo vira sublista da
// franquia em vez de cair em "Filmes" genérico — mas só quando há
// grupo de verdade no canal (2+ filmes); filme único continua em
// "Filmes". Dicionário cobre variantes que o prefixo não pega
// ("Espetacular Homem Aranha", "Aranhaverso"); o prefixo comum cobre
// franquia futura sem dicionário ("Velozes e Furiosos 9/10").
const FILM_FRANCHISES = [
  ["Homem-Aranha", ["homem-aranha", "aranhaverso"]],
  ["Homem de Ferro", ["homem-de-ferro"]],
  ["Capitão América", ["capitao-america"]],
  ["Vingadores", ["vingadores", "avengers"]],
  ["Guardiões da Galáxia", ["guardioes-da-galaxia"]],
  ["Thor", ["thor"]],
  ["Venom", ["venom"]],
  ["Harry Potter", ["harry-potter"]],
  ["Se Beber, Não Case", ["se-beber-nao-case"]],
  ["Todo Mundo em Pânico", ["todo-mundo-em-panico", "tudo-mundo-em-panico"]],
  ["Kick-Ass", ["kickass", "kick-ass"]]
];
function filmFranchise(videos) {
  const tokenIn = (haystack, token) => (`-${haystack}-`).includes(`-${token}-`);
  const films = videos.filter(v => v.groupSource === "title" &&
    (isFilmTitle(v.name) || v.filmTag || !hasEpisodeMarker(v.name)));
  const byChannel = new Map();
  for (const v of films) {
    const channelSlug = v.creatorSlug || seriesSlug(v.creatorName || "") || "canal";
    if (!byChannel.has(channelSlug)) byChannel.set(channelSlug, []);
    byChannel.get(channelSlug).push(v);
  }
  for (const channelFilms of byChannel.values()) {
    const assigned = new Map();
    for (const v of channelFilms) {
      const titleSlug = seriesSlug(v.name);
      const hit = FILM_FRANCHISES.find(([, patterns]) =>
        patterns.some(pattern => tokenIn(titleSlug, pattern)));
      if (hit) assigned.set(v, { name: hit[0], slug: seriesSlug(hit[0]) });
    }
    // Prefixo comum do nome-base (sem número final/subtítulo) entre
    // filmes do canal: franquia não mapeada também agrupa.
    const bases = channelFilms.filter(v => !assigned.has(v)).map(v => {
      const tokens = (v.seriesSlug || "").split("-").filter(Boolean);
      while (tokens.length && /^\d+$/.test(tokens[tokens.length - 1])) tokens.pop();
      return { v, tokens };
    });
    for (const { v, tokens } of bases) {
      let best = null;
      for (let len = Math.min(tokens.length, 4); len >= 2 && !best; len--) {
        const prefix = tokens.slice(0, len).join("-");
        if (["o", "a", "the", "um", "uma"].includes(tokens[0]) && len < 3) continue;
        if (["de", "da", "do", "e", "em", "no", "na", "o", "a", "the", "of"].includes(tokens[len - 1])) continue;
        const sharing = bases.filter(other =>
          other.tokens.slice(0, len).join("-") === prefix);
        if (sharing.length >= 2) best = { prefix, len };
      }
      if (best) {
        const words = (v.seriesName || "").split(/\s+/).slice(0, best.len);
        assigned.set(v, { name: cleanSeriesName(words.join(" ")), slug: best.prefix });
      }
    }
    const counts = new Map();
    for (const franchise of assigned.values())
      counts.set(franchise.slug, (counts.get(franchise.slug) || 0) + 1);
    const groups = new Map();
    for (const [v, franchise] of assigned) {
      if ((counts.get(franchise.slug) || 0) < 2) continue;
      v.seriesName = franchise.name; v.seriesSlug = franchise.slug;
      v.rawSeriesName = franchise.name; v.rawSeriesSlug = franchise.slug;
      v.season = 1; v.seasonLabel = ""; v.franchiseGroup = true;
      if (!groups.has(franchise.slug)) groups.set(franchise.slug, []);
      groups.get(franchise.slug).push(v);
    }
    // Ordem da fila = ordem em que o criador publicou a sequência.
    for (const group of groups.values()) {
      [...group].sort((a, b) =>
        String(a.publishedAt || "").localeCompare(String(b.publishedAt || "")))
        .forEach((v, i) => { v.episode = i + 1; });
    }
  }
}
function organizeCatalogs(videos, seriesGroups) {
  filmFranchise(videos);
  // Coleção/playlist do criador sem número de episódio: fila na
  // ordem de publicação (a ordem em que ele montou a sequência).
  {
    const bySignal = new Map();
    for (const v of videos) {
      if (!v.groupSource || v.groupSource === "title" || v.episode != null) continue;
      const key = `${v.creatorSlug || "canal"}:${v.seriesSlug}`;
      if (!bySignal.has(key)) bySignal.set(key, []);
      bySignal.get(key).push(v);
    }
    for (const group of bySignal.values())
      [...group].sort((a, b) =>
        String(a.publishedAt || "").localeCompare(String(b.publishedAt || "")))
        .forEach((v, i) => { v.episode = i + 1; });
  }
  // Avulso cujo sufixo é uma série real do canal entra nela
  // ("ACHAMOS UM PÉ GRANDE! - GTA VI" -> GTA VI), em vez de Outros.
  {
    const counts = new Map();
    for (const v of videos) {
      const channelSlug = v.creatorSlug || seriesSlug(v.creatorName || "") || "canal";
      const key = `${channelSlug}:${v.seriesSlug}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    for (const v of videos) {
      if (isFilmTitle(v.name) || hasEpisodeMarker(v.name)) continue;
      const channelSlug = v.creatorSlug || seriesSlug(v.creatorName || "") || "canal";
      if ((counts.get(`${channelSlug}:${v.seriesSlug}`) || 0) >= 2) continue;
      const segments = String(v.name || "").split(/[│|]|\s+[-–—]\s+/)
        .map(seg => seriesSlug(stripEpisodeTail(seg))).filter(Boolean);
      // Só sufixo conta: "Naruto │ Rock Lee vs Gaara" é especial
      // próprio, não entra na fila do Naruto.
      const last = segments[segments.length - 1];
      const target = last && last !== v.seriesSlug && last !== channelSlug &&
        (counts.get(`${channelSlug}:${last}`) || 0) >= 2 ? last : null;
      if (!target) continue;
      const donor = videos.find(other => other !== v &&
        (other.creatorSlug || "canal") === channelSlug && other.seriesSlug === target);
      v.seriesSlug = target; v.seriesName = donor?.seriesName || v.seriesName;
      v.rawSeriesSlug = target; v.rawSeriesName = v.seriesName;
    }
  }
  const groups = new Map();
  for (const v of videos) {
    const channelSlug = v.creatorSlug || seriesSlug(v.creatorName || "") || "canal";
    const key = `${channelSlug}:${v.seriesSlug}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(v);
  }
  // Séries "reais" do canal (2+ vídeos, nem só filmes): servem de
  // referência p/ reconhecer filler/especial/filme da franquia.
  const realByChannel = new Map();
  for (const [key, group] of groups) {
    const [channelSlug, slug] = key.split(":");
    if (group.length < 2 || slug === "outros" || slug === channelSlug) continue;
    if (group.every(v => isFilmTitle(v.name))) continue;
    if (!realByChannel.has(channelSlug)) realByChannel.set(channelSlug, []);
    realByChannel.get(channelSlug).push(slug);
  }
  const tokenIn = (haystack, token) =>
    (`-${haystack}-`).includes(`-${token}-`);
  for (const [key, group] of groups) {
    const [channelSlug, slug] = key.split(":");
    const name = group[0].seriesName || "";
    const allFilms = group.every(v => isFilmTitle(v.name));
    const related = (realByChannel.get(channelSlug) || []).some(real => {
      if (real === slug) return false;
      // Franquia pelo 1º token também: só "Naruto Shippuden" no canal
      // ainda reconhece "The Last Naruto: O Filme" (token >= 4 letras
      // p/ não casar "one" de One Piece, "gta" etc.).
      const head = real.split("-")[0];
      return tokenIn(slug, real) || group.some(v => {
        const titleSlug = seriesSlug(v.name);
        return tokenIn(titleSlug, real) ||
          (real.includes("-") && head.length >= 4 && tokenIn(titleSlug, head));
      });
    });
    const specialKeep = /\bfillers?\b/i.test(`${name} ${group[0].name}`) ||
      (related && /\b(especial|special|ova|vs\.?)\b/i.test(`${name} ${group[0].name}`));
    let kind;
    if (group.some(v => v.franchiseGroup)) kind = "serie";
    else if (slug === "outros" || slug === channelSlug) kind = null; // por vídeo
    else if (related && (allFilms || specialKeep)) kind = "serie";
    else if (specialKeep) kind = "serie";
    else if (allFilms || group.every(v => v.filmTag && !hasEpisodeMarker(v.name)))
      kind = "filmes";
    else if (group.length >= 2) kind = "serie";
    else if (group.some(v => hasEpisodeMarker(v.name))) kind = "serie";
    else kind = "outros";
    for (const v of group) {
      const videoKind = kind || (isFilmTitle(v.name) ? "filmes" : "outros");
      v.catalogKind = videoKind;
      v.catalogSlug = videoKind === "serie" ? slug : videoKind;
      v.catalogSeriesSlug = videoKind === "serie"
        ? slug : `avulso-${seriesSlug(v.id) || "video"}`;
      v.catalogSeriesName = videoKind === "serie" ? name
        : videoKind === "filmes" ? "Filmes" : "Outros";
    }
  }
  return [...groups.entries()]
    .filter(([, group]) => group[0]?.catalogKind === "serie")
    .map(([key, group]) => {
      const [channelSlug, slug] = key.split(":");
      return { slug, name: group[0].seriesName || slug, count: group.length,
        channelSlug, channelName: group[0].creatorName || "" };
    })
    .sort((a, b) => a.channelName.localeCompare(b.channelName) ||
      b.count - a.count || a.name.localeCompare(b.name));
}
// Temporadas dentro de cada série agrupada (por canal):
// - marcador explícito no título ("Temporada 2", "Parte 2", "T2",
//   "S02E05") vira o número da temporada;
// - sem marcador, a fase do título separa: o nome-base da franquia é a
//   1ª temporada e cada fase fundida (ex.: "Naruto Shippuden" dentro de
//   "Naruto") vira a temporada seguinte, na ordem em que aparece;
// - série sem marcador nem fase: tudo temporada 1, como antes.
function assignSeasons(videos) {
  const groups = new Map();
  for (const v of videos) {
    const key = `${v.creatorSlug || "canal"}:${v.seriesSlug}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(v);
  }
  for (const group of groups.values()) {
    const phaseOrder = [];
    for (const v of group) {
      const phase = v.rawSeriesSlug || v.seriesSlug;
      if (!phaseOrder.includes(phase)) phaseOrder.push(phase);
    }
    // Nome-base (slug da série agrupada) primeiro; demais fases pela
    // publicação mais antiga de cada uma (ordem cronológica da franquia).
    const phaseFirstSeen = phase => group
      .filter(v => (v.rawSeriesSlug || v.seriesSlug) === phase)
      .map(v => String(v.publishedAt || "9999")).sort()[0] || "9999";
    phaseOrder.sort((a, b) =>
      ((a === group[0].seriesSlug ? 0 : 1) - (b === group[0].seriesSlug ? 0 : 1)) ||
      phaseFirstSeen(a).localeCompare(phaseFirstSeen(b)));
    // Fase espúria: segmento de título tipo "Naruto vs Neji" vira fase
    // própria com 1 vídeo e cria uma "temporada" fantasma entre o
    // clássico e o Shippuden. Fase com <=2 vídeos em série grande funde
    // na fase-base; ela reaparece se ganhar vídeos de verdade.
    if (group.length >= 20) {
      const counts = new Map();
      for (const v of group) counts.set(v.rawSeriesSlug || v.seriesSlug, (counts.get(v.rawSeriesSlug || v.seriesSlug) || 0) + 1);
      const base = group[0].seriesSlug;
      for (const v of group) {
        const ph = v.rawSeriesSlug || v.seriesSlug;
        if (ph !== base && (counts.get(ph) || 0) <= 2) { v.rawSeriesSlug = base; v.rawSeriesName = v.seriesName; }
      }
      for (let i = phaseOrder.length - 1; i >= 0; i--) {
        if (phaseOrder[i] !== base && (counts.get(phaseOrder[i]) || 0) <= 2) phaseOrder.splice(i, 1);
      }
    }
    const hasExplicit = group.some(v => v.seasonHint != null);
    // Fase-sequência com temporadas explícitas próprias (Ben 10
    // clássico T1-T4 -> Força Alienígena T1-T3 -> Supremacia T1-T2):
    // a fase seguinte, publicada depois que a anterior terminou,
    // continua a numeração (5-7, 8-9) em vez de sobrepor a T1.
    // Fase intercalada (Arkanis Prelúdio dentro da S2) não desloca.
    const phaseOffset = new Map();
    if (hasExplicit && phaseOrder.length > 1) {
      let offset = 0, prevLatest = "", prevMax = 0;
      for (const phase of phaseOrder) {
        const phaseVideos = group.filter(v => (v.rawSeriesSlug || v.seriesSlug) === phase);
        const earliest = phaseVideos.map(v => String(v.publishedAt || "")).filter(Boolean).sort()[0] || "";
        const latest = phaseVideos.map(v => String(v.publishedAt || "")).filter(Boolean).sort().pop() || "";
        if (prevLatest && earliest && earliest > prevLatest) offset += prevMax;
        phaseOffset.set(phase, offset);
        prevMax = Math.max(0, ...phaseVideos.map(v => v.seasonHint || 0));
        if (latest > prevLatest) prevLatest = latest;
      }
    }
    for (const v of group) {
      if (v.seasonHint != null) {
        const offset = phaseOffset.get(v.rawSeriesSlug || v.seriesSlug) || 0;
        v.season = v.seasonHint + offset;
        v.seasonLabel = offset
          ? `${v.rawSeriesName || v.seriesName} · Temporada ${v.seasonHint}`
          : `Temporada ${v.seasonHint}`;
      } else if (hasExplicit) {
        v.season = 1;
        v.seasonLabel = "Temporada 1";
      } else {
        v.season = phaseOrder.indexOf(v.rawSeriesSlug || v.seriesSlug) + 1;
        v.seasonLabel = v.rawSeriesName || v.seriesName || "";
      }
    }
  }
}

function videoMeta(video) {
  return {
    id: `cinefy_video_${video.id}`,
    type: video.creatorType || (video.creatorName ? `Cinefy - ${video.creatorName}` : "Cinefy"),
    name: video.name,
    poster: video.poster || undefined,
    posterShape: "landscape",
    background: video.background || video.poster || undefined,
    description: video.description,
    releaseInfo: video.releaseInfo || undefined,
    genres: [video.seriesName, video.creatorName, "Cinefy"].filter(Boolean)
  };
}

// Conta com Global? hasGlobal em subsMetadata ou alguma assinatura
// type GLOBAL (contratada por um canal, libera todos os criadores).
function cinefyHasGlobal(user, subs) {
  if (user?.subsMetadata?.hasGlobal === true) return true;
  return asArray(subs).some(sub =>
    String(sub?.type || "").toUpperCase().includes("GLOBAL"));
}
// Resolve um criador pelo slug na lista pública de criadores
// (GET /v1/creators/relevant?perPage=40&page=N — não há endpoint por
// slug; gabepeixe está na 1ª página). Pagina com teto e cacheia o
// acerto. Qualquer falha retorna null: extra some, assinados ficam.
async function resolveExtraCreator(slug, token, fetchImpl) {
  const key = String(slug || "").trim().toLowerCase();
  if (!key) return null;
  if (extraCreatorCache.has(key)) return extraCreatorCache.get(key);
  try {
    for (let page = 1; page <= 10; page += 1) {
      const payload = await fetchCinefyJson(
        `/v1/creators/relevant?perPage=40&page=${page}`, token, fetchImpl);
      const items = asArray(payload);
      const hit = items.find(item =>
        String(item?.slug || "").toLowerCase() === key ||
        String(item?.username || "").toLowerCase() === key);
      if (hit) {
        const creator = normalizeCreator(hit);
        if (!creator) return null;
        // displayName pode vir minúsculo ("gabepeixe"): Tipo fica
        // "Cinefy - Gabepeixe", como pedido.
        creator.name = creator.name.charAt(0).toUpperCase() + creator.name.slice(1);
        extraCreatorCache.set(key, creator);
        return creator;
      }
      const totalPages = Number(payload?.totalPage || payload?.totalPages || 0);
      if (!items.length || (totalPages && page >= totalPages)) break;
    }
  } catch (error) {
    console.warn("Cinefy extra creator failed:", error.message);
  }
  return null;
}

// Criadores seguidos na Cinefy (seleção do Global). Pagina o 1º
// endpoint que responder com itens aproveitáveis (teto 5 páginas);
// item pode ser criador, {creator}, {following} ou vídeo c/ author.
// Retorna [] em qualquer falha — quem chama decide o fallback.
async function getFollowedCreators(token, fetchImpl) {
  for (const basePath of CINEFY_FOLLOWING_PATHS) {
    const found = [];
    const seen = new Set();
    let status = null;
    try {
      for (let page = 1; page <= 5; page += 1) {
        const payload = await fetchCinefyJson(
          `${basePath}&page=${page}`, token, fetchImpl);
        status = 200;
        const items = asArray(payload);
        if (!cinefyCatalogDebug.following_keys && items[0] &&
            typeof items[0] === "object") {
          cinefyCatalogDebug.following_keys =
            Object.keys(items[0]).map(safeKeyName).filter(Boolean).slice(0, 30);
        }
        for (const item of items) {
          const raw = (item?.creator && typeof item.creator === "object") ? item.creator
            : (item?.following && typeof item.following === "object") ? item.following
            : (item?.author && typeof item.author === "object") ? item.author
            : item;
          const creator = normalizeCreator(raw);
          if (!creator) continue;
          const key = (creator.id || creator.slug || creator.name).toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          creator.name = creator.name.charAt(0).toUpperCase() + creator.name.slice(1);
          found.push(creator);
        }
        const totalPages = Number(payload?.totalPage || payload?.totalPages || 0);
        if (!items.length || items.length < 40 ||
            (totalPages && page >= totalPages)) break;
      }
    } catch (error) {
      status = error.status || null;
      console.warn("Cinefy following failed:", basePath, error.message);
    }
    cinefyCatalogDebug.following_endpoint = basePath.split("?")[0];
    cinefyCatalogDebug.following_status = status;
    cinefyCatalogDebug.following_count = found.length;
    if (found.length) return found;
  }
  return [];
}

async function getSubscribedCreators(session, token, fetchImpl) {
  const creators = [];
  const seen = new Set();
  const push = input => {
    const creator = normalizeCreator(input);
    if (!creator) return;
    const key = (creator.id || creator.slug || creator.name).toLowerCase();
    if (!seen.has(key)) { seen.add(key); creators.push(creator); }
  };
  let hasGlobal = false;
  try {
    const me = session.me || await cinefyValidate(token, fetchImpl);
    const user = me?.user || me?.data?.user || me?.data || me;
    const subs = asArray(user?.subsMetadata?.subscriptions || user?.subscriptions);
    hasGlobal = cinefyHasGlobal(user, subs);
    // Sem subscriptions: registra só NOMES de campos p/ achar onde vêm.
    cinefyCatalogDebug.user_keys = user && typeof user === "object"
      ? Object.keys(user).map(safeKeyName).filter(Boolean).slice(0, 40) : null;
    cinefyCatalogDebug.subs_metadata_keys =
      user?.subsMetadata && typeof user.subsMetadata === "object"
        ? Object.keys(user.subsMetadata).map(safeKeyName).filter(Boolean).slice(0, 40)
        : null;
    cinefyCatalogDebug.subscriptions_count = subs.length;
    cinefyCatalogDebug.subscription_keys = subs[0] && typeof subs[0] === "object"
      ? Object.keys(subs[0]).map(safeKeyName).filter(Boolean).slice(0, 30) : null;
    // creator é objeto aninhado: só NOMES dos campos dele.
    const firstCreator = subs.find(s => s?.creator && typeof s.creator === "object")?.creator;
    cinefyCatalogDebug.creator_keys = firstCreator
      ? Object.keys(firstCreator).map(safeKeyName).filter(Boolean).slice(0, 40) : null;
    for (const sub of subs) push(sub);
  } catch (error) {
    cinefyCatalogDebug.last_error_status = error.status || null;
    console.warn("Cinefy subscriptions failed:", error.message);
  }
  // Seguidos (Global): mesmo pipeline dos assinados, dedupe por
  // id/slug/nome no push; sem Global nem entram. Se a leitura de
  // seguidos falhar/vier vazia, EXTRA_CREATORS segura o canal
  // (fallback documentado no topo do arquivo).
  if (hasGlobal) {
    let extras = await getFollowedCreators(token, fetchImpl);
    if (!extras.length) {
      extras = (await Promise.all(
        EXTRA_CREATORS.map(slug => resolveExtraCreator(slug, token, fetchImpl))))
        .filter(Boolean);
    }
    let added = 0;
    for (const extra of extras) {
      const before = creators.length;
      push(extra);
      if (creators.length > before) added += 1;
    }
    cinefyCatalogDebug.extra_creators_count = added;
  } else {
    cinefyCatalogDebug.extra_creators_count = 0;
    cinefyCatalogDebug.following_count = 0;
  }
  if (!creators.length) {
    try {
      const feed = await fetchCinefyJson("/v1/feed/creators?perPage=30", token, fetchImpl);
      const items = asArray(feed);
      cinefyCatalogDebug.feed_creators_count = items.length;
      for (const item of items) push(item);
    } catch (error) {
      cinefyCatalogDebug.last_error_status = error.status || null;
      console.warn("Cinefy creators feed failed:", error.message);
    }
  }
  return creators;
}

async function getCinefyCatalog(env, fetchImpl, search = "", skip = 0, seriesSlugFilter = "", channelSlugFilter = "", catalogKind = "", origin = "", ctx = null, forceRebuild = false, genreFilter = "", catalogMode = "") {
  const skipCount = Math.max(0, Math.floor(Number(skip) || 0));
  // SWR: cache montado (fresco ou vencido) responde na hora; vencido
  // dispara rebuild em background. Só monta síncrono sem cache nenhum
  // (ou no rebuild forçado). Montagem concorrente é compartilhada.
  const cacheKey = "vods:all";
  if (!forceRebuild) {
    const cached = cinefyCacheGet(cacheKey);
    if (cached) {
      if (!cinefyCacheFresh(cacheKey)) refreshCinefyCatalog(env, fetchImpl, ctx);
      return sliceCatalog(cached, search, skipCount, seriesSlugFilter, channelSlugFilter, catalogKind, origin, genreFilter, catalogMode);
    }
    if (cinefyCatalogRebuild) {
      await cinefyCatalogRebuild;
      const built = cinefyCacheGet(cacheKey);
      if (built) return sliceCatalog(built, search, skipCount, seriesSlugFilter, channelSlugFilter, catalogKind, origin, genreFilter, catalogMode);
    }
  }
  const session = await ensureCinefySession(env, fetchImpl);
  if (!cinefyHasAuth(session)) {
    cinefyCatalogDebug = {
      subscriptions_count: null, subscription_keys: null, creator_keys: null,
      feed_creators_count: null,
      videos_by_author_counts: {}, fallback_videos_count: null, metas_count: 0,
      last_error_status: null, reason: "no_session", at: new Date().toISOString(),
      user_keys: null, subs_metadata_keys: null, creator_id_is_uuid: null,
      raw_counts: {}, payload_keys: null, video_keys: null,
      dropped_live_count: 0, dropped_normalize_count: 0, dropped_duplicate_count: 0,
      creator_id_fields: null, extra_creators_count: null,
  following_endpoint: null, following_status: null, following_count: null, following_keys: null,
  listing_truncated: 0
    };
    return { metas: [] };
  }
  const token = cinefyAuth(session);
  // Cache guarda a lista COMPLETA; o skip do Stremio (páginas de 100)
  // fatia na saída, sem remontar o catálogo a cada página.

  cinefyCatalogDebug = {
    subscriptions_count: null, subscription_keys: null, creator_keys: null,
      feed_creators_count: null,
    videos_by_author_counts: {}, fallback_videos_count: null, metas_count: null,
    last_error_status: null, reason: null, at: new Date().toISOString(),
    user_keys: null, subs_metadata_keys: null, creator_id_is_uuid: null,
    raw_counts: {}, payload_keys: null, video_keys: null,
    dropped_live_count: 0, dropped_normalize_count: 0, dropped_duplicate_count: 0,
    creator_id_fields: null, extra_creators_count: null,
  following_endpoint: null, following_status: null, following_count: null, following_keys: null,
  listing_truncated: 0
  };
  const creators = await getSubscribedCreators(session, token, fetchImpl);
  const videos = [];
  const seen = new Set();
  const pushVideo = (input, creator) => {
    const video = normalizeVideo(input, creator);
    if (!video) { cinefyCatalogDebug.dropped_normalize_count += 1; return false; }
    if (video.live) { cinefyCatalogDebug.dropped_live_count += 1; return false; }
    if (seen.has(video.id)) { cinefyCatalogDebug.dropped_duplicate_count += 1; return false; }
    if (creator) {
      video.creatorName = creator.name;
      video.creatorSlug = seriesSlug(creator.slug || creator.username || creator.name) || "canal";
      video.creatorType = `Cinefy - ${creator.name}`;
      if (!video.creatorId) video.creatorId = creator.id;
    }
    seen.add(video.id);
    videos.push(video);
    return true;
  };

  // VODs de cada canal assinado, TODOS os vídeos (sem collapse=true, que
  // agrupava em poucos itens): GET /v1/videos?perPage=30&page=N&author=<id>
  // &sortedOrder=desc, paginando até cobrir o total (ou teto de páginas).
  // Tenta author= com id (UUID), depois slug/username — parando no
  // primeiro identificador que retornar vídeos. Se ainda zero, endpoints
  // de canal (máx. 3), também paginados. 401/403 nas duas vias interrompe.
  let callsLeft = CINEFY_MAX_LISTING_CALLS;
  let authBlocked = false;
  // Semáforo global da montagem: criadores/páginas em paralelo sem
  // passar de CINEFY_LISTING_CONCURRENCY chamadas simultâneas.
  let listingInFlight = 0;
  const listingWaiters = [];
  const acquireListing = () => listingInFlight < CINEFY_LISTING_CONCURRENCY
    ? (listingInFlight++, Promise.resolve())
    : new Promise(resolve => listingWaiters.push(resolve));
  const releaseListing = () => {
    const nextWaiter = listingWaiters.shift();
    if (nextWaiter) nextWaiter(); else listingInFlight--;
  };
  const recordCount = (label, count) => {
    cinefyCatalogDebug.videos_by_author_counts[label] =
      (cinefyCatalogDebug.videos_by_author_counts[label] || 0) + count;
  };
  // Uma página da listagem. Na 1ª página tenta autenticado e, se vier
  // 0/erro, repete SEM autenticação (a listagem /v1/videos é pública e o
  // header pode quebrar a consulta); nas seguintes usa só a via que
  // funcionou. Retorna { items, pushed, total, pages, auth } ou null.
  const fetchListingPage = async (label, path, creator, preferredAuth) => {
    // Página >1: retry 2x na mesma via — a API falha páginas de
    // forma intermitente e uma falha só já truncava a série
    // (Naruto clássico oscilando 44<->4 em 31/12/2026).
    const attempts = preferredAuth === undefined
      ? [["", token], [":public", ""]]
      : [[preferredAuth ? "" : ":public", preferredAuth],
         [preferredAuth ? "" : ":public", preferredAuth],
         [preferredAuth ? "" : ":public", preferredAuth]];
    let lastStatus = null;
    for (const [suffix, auth] of attempts) {
      if (callsLeft <= 0) break;
      callsLeft -= 1;
      await acquireListing();
      try {
        const payload = await fetchCinefyJson(path, auth, fetchImpl);
        const items = asArray(payload);
        // Brutos antes de qualquer filtro + nomes de campos (sem valores):
        // distingue "API retornou 0" de "filtro/normalização descartou".
        cinefyCatalogDebug.raw_counts[label + suffix] =
          (cinefyCatalogDebug.raw_counts[label + suffix] || 0) + items.length;
        if (!cinefyCatalogDebug.payload_keys && payload && typeof payload === "object") {
          cinefyCatalogDebug.payload_keys =
            Object.keys(payload).map(safeKeyName).filter(Boolean).slice(0, 20);
        }
        if (!cinefyCatalogDebug.video_keys && items[0] && typeof items[0] === "object") {
          cinefyCatalogDebug.video_keys =
            Object.keys(items[0]).map(safeKeyName).filter(Boolean).slice(0, 40);
        }
        recordCount(label + suffix, items.length);
        if (items.length) {
          let pushed = 0;
          for (const item of items) if (pushVideo(item, creator)) pushed += 1;
          return { items: items.length, pushed, auth, ...paginationInfo(payload) };
        }
        lastStatus = null;
      } catch (error) {
        recordCount(label + suffix, 0);
        lastStatus = error.status || null;
        cinefyCatalogDebug.last_error_status = lastStatus;
        console.warn("Cinefy author videos failed:", error.message);
      } finally {
        releaseListing();
      }
    }
    if (lastStatus === 401 || lastStatus === 403) authBlocked = true;
    return null;
  };
  // Listagem paginada de um criador: páginas 1..N (perPage=30) até cobrir
  // o total informado, a página vir incompleta/vazia ou bater o teto de
  // páginas/chamadas. Retorna quantos vídeos entraram de fato.
  const tryListing = async (label, basePath, creator) => {
    if (callsLeft <= 0 || authBlocked) return 0;
    const separator = basePath.includes("?") ? "&" : "?";
    const first = await fetchListingPage(
      label, `${basePath}${separator}page=1`, creator, undefined);
    if (!first) return 0;
    let pushedTotal = first.pushed;
    // Só para de tentar outros identificadores se algo entrou de fato;
    // brutos todos descartados na 1ª página não encerram a busca.
    if (!pushedTotal) return 0;
    if (first.items < CINEFY_VIDEOS_PER_PAGE) return pushedTotal;
    // Total/páginas conhecidos: páginas restantes em PARALELO (era o
    // gargalo: 7-10 páginas sequenciais por criador). Sem metadado,
    // segue sequencial até página incompleta/vazia.
    const knownPages = first.pages !== null ? first.pages
      : first.total !== null ? Math.ceil(first.total / CINEFY_VIDEOS_PER_PAGE)
      : null;
    if (knownPages !== null) {
      if (knownPages > CINEFY_MAX_PAGES_PER_CREATOR)
        cinefyCatalogDebug.listing_truncated += 1;
      const lastPage = Math.min(CINEFY_MAX_PAGES_PER_CREATOR, knownPages);
      const rest = [];
      for (let page = 2; page <= lastPage; page += 1) rest.push(page);
      const results = await mapLimit(rest, CINEFY_LISTING_CONCURRENCY, page =>
        (callsLeft <= 0 || authBlocked) ? null
          : fetchListingPage(label, `${basePath}${separator}page=${page}`, creator, first.auth));
      for (const result of results) {
        if (result) pushedTotal += result.pushed;
        // Página conhecida que não veio (falhou após retries):
        // montagem parcial — marca p/ guarda do cache segurar.
        else cinefyCatalogDebug.listing_truncated += 1;
      }
      return pushedTotal;
    }
    let rawTotal = first.items;
    for (let page = 2; page <= CINEFY_MAX_PAGES_PER_CREATOR; page += 1) {
      if (callsLeft <= 0 || authBlocked) break;
      const result = await fetchListingPage(
        label, `${basePath}${separator}page=${page}`, creator, first.auth);
      if (!result) { cinefyCatalogDebug.listing_truncated += 1; break; }
      pushedTotal += result.pushed;
      rawTotal += result.items;
      if (result.items < CINEFY_VIDEOS_PER_PAGE) break;
      if (result.total !== null && rawTotal >= result.total) break;
      if (result.pages !== null && page >= result.pages) break;
      if (page === CINEFY_MAX_PAGES_PER_CREATOR)
        cinefyCatalogDebug.listing_truncated += 1;
    }
    return pushedTotal;
  };
  // author= espera o UUID do criador (slug retorna vazio na API pública):
  // tenta id primeiro, depois slug/username. Debug registra só se o id
  // extraído tem formato UUID, sem expor o valor.
  if (creators.length) {
    cinefyCatalogDebug.creator_id_is_uuid = UUID_RE.test(String(creators[0].id || ""));
    // Quais campos de id existem e se são UUID (nomes só, sem valores):
    // creator.id pode ser UUID do canal, mas author= esperar o do usuário.
    cinefyCatalogDebug.creator_id_fields = (creators[0].altIds || [])
      .map(a => `${a.field}:${UUID_RE.test(a.value) ? "uuid" : "other"}`);
  }
  // Criadores em paralelo (semáforo limita o total de chamadas);
  // identificadores/fallback de cada um seguem sequenciais.
  await Promise.all(creators.map(async creator => {
    if (callsLeft <= 0 || authBlocked) return;
    const identifiers = [
      ...(creator.altIds || []).map(a => [a.field, a.value]),
      ["slug", creator.slug],
      ["username", creator.username]
    ].filter(([, value], index, all) =>
      value && all.findIndex(([, v]) => v === value) === index);
    let found = 0;
    for (const [kind, value] of identifiers) {
      found = await tryListing(
        `author:${kind}`,
        `/v1/videos?perPage=${CINEFY_VIDEOS_PER_PAGE}&author=${encodeURIComponent(value)}&sortedOrder=desc`,
        creator);
      if (found || authBlocked) break;
    }
    if (!found && !authBlocked) {
      const channelKey = creator.slug || creator.username || creator.id;
      if (channelKey) {
        const encoded = encodeURIComponent(channelKey);
        for (const [label, path] of [
          ["channel:v1/creators/videos", `/v1/creators/${encoded}/videos?perPage=${CINEFY_VIDEOS_PER_PAGE}&sortedOrder=desc`],
          ["channel:v2/creators/videos", `/v2/creators/${encoded}/videos?perPage=${CINEFY_VIDEOS_PER_PAGE}&sortedOrder=desc`],
          ["channel:v1/users/videos", `/v1/users/${encoded}/videos?perPage=${CINEFY_VIDEOS_PER_PAGE}&sortedOrder=desc`]
        ]) {
          found = await tryListing(label, path, creator);
          if (found || authBlocked) break;
        }
      }
    }
  }));

  // Fallback: se nenhum VOD veio por autor, filtra vídeos recentes pelos assinados.
  if (!videos.length && creators.length) {
    const keys = new Set(creators.flatMap(c =>
      [c.id, c.slug, c.username, c.name].filter(Boolean).map(v => String(v).toLowerCase())));
    for (const version of ["v1", "v2"]) {
      try {
        const payload = await fetchCinefyJson(
          `/${version}/videos?perPage=${CINEFY_VIDEOS_PER_PAGE}&sortedOrder=desc`, token, fetchImpl);
        const items = asArray(payload);
        cinefyCatalogDebug.fallback_videos_count =
          (cinefyCatalogDebug.fallback_videos_count || 0) + items.length;
        cinefyCatalogDebug.raw_counts[`fallback:${version}`] = items.length;
        for (const item of items) {
          const video = normalizeVideo(item);
          if (!video) { cinefyCatalogDebug.dropped_normalize_count += 1; continue; }
          if (video.live) { cinefyCatalogDebug.dropped_live_count += 1; continue; }
          const match = [video.creatorId, video.creatorName]
            .some(v => v && keys.has(String(v).toLowerCase()));
          if (match && !seen.has(video.id)) { seen.add(video.id); videos.push(video); }
        }
        if (videos.length) break;
      } catch (error) {
        cinefyCatalogDebug.last_error_status = error.status || null;
        console.warn("Cinefy videos fallback failed:", error.message);
      }
    }
  }

  videos.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
  const grouped = groupSeries(videos);
  // Organização dinâmica: só série de verdade (e filler/especial da
  // franquia) vira sublista; filme solto vai p/ "Filmes" e avulso
  // p/ "Outros" — canal tipo gabepeixe não gera dezenas de sublistas
  // de 1 vídeo no manifesto.
  const series = organizeCatalogs(videos, grouped);
  cinefyCatalogDebug.series = series.map(x => `${x.channelSlug}/${x.slug}:${x.count}`);
  const entries = videos.map(v => ({ meta: videoMeta(v), seriesSlug: v.seriesSlug,
    catalogSeriesSlug: v.catalogSeriesSlug, catalogKind: v.catalogKind,
    catalogSlug: v.catalogSlug, seriesName: v.seriesName || "",
    videoId: v.id,
    episode: v.episode ?? extractEpisodeNumber(v.name), season: v.season || 1,
    seasonLabel: v.seasonLabel || "", publishedAt: v.publishedAt || "",
    creatorName: v.creatorName || "",
    creatorPoster: v.creatorPoster || "",
    creatorBio: v.creatorBio || "",
    creatorBackground: v.creatorBackground || "",
    creatorSlug: v.creatorSlug || seriesSlug(v.creatorName || "") || "canal",
    searchText: `${v.name} ${v.creatorName} ${v.seriesName}`.toLowerCase() }));
  const channels = [];
  for (const e of entries) {
    if (!e.creatorName || channels.some(c => c.slug === e.creatorSlug)) continue;
    const channelSeries = series
      .filter(x => x.channelSlug === e.creatorSlug)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, MAX_SERIES_CATALOGS_PER_CHANNEL);
    const channelEntries = entries.filter(x => x.creatorSlug === e.creatorSlug);
    const filmesCount = channelEntries.filter(x => x.catalogKind === "filmes").length;
    const otherCount = channelEntries.filter(x => x.catalogKind === "outros").length;
    channels.push({ slug: e.creatorSlug, name: e.creatorName,
      type: `Cinefy - ${e.creatorName}`,
      poster: e.creatorPoster || "", background: e.creatorBackground || "",
      bio: e.creatorBio || "",
      count: channelEntries.length,
      series: channelSeries, filmesCount, hasFilmes: filmesCount > 0,
      otherCount, hasOther: otherCount > 0 });
  }
  // Montagem parcial (página falhou/truncou no meio) NÃO substitui
  // um cache completo anterior: era isso que fazia série sumir do
  // app por minutos (ex.: Naruto clássico, 31/12/2026). Sem cache
  // anterior, serve o parcial mesmo — melhor que nada.
  const previous = cinefyCacheGet(cacheKey);
  if (cinefyCatalogDebug.listing_truncated > 0 && previous?.entries?.length) {
    cinefyCatalogDebug.reason = "montagem_parcial_mantido_cache_anterior";
    return sliceCatalog(previous, search, skipCount, seriesSlugFilter,
      channelSlugFilter, catalogKind, origin, genreFilter, catalogMode);
  }
  // Primeira montagem do isolate parcial (sem cache completo
  // anterior): NÃO grava como cache oficial — gravar congelava o
  // parcial por 10 min (Naruto T1 com 4 eps, 01/01/2027). Serve o
  // parcial nesta resposta e deixa a próxima consulta remontar.
  if (cinefyCatalogDebug.listing_truncated > 0) {
    cinefyCatalogDebug.reason = "montagem_parcial_sem_cache_nao_gravada";
    return sliceCatalog({ entries, series, channels }, search, skipCount,
      seriesSlugFilter, channelSlugFilter, catalogKind, origin,
      genreFilter, catalogMode);
  }
  const full = cinefyCacheSet(cacheKey, { entries, series, channels });
  cinefyCatalogDebug.metas_count = entries.length;
  cinefyCatalogDebug.at = new Date().toISOString();
  return sliceCatalog(full, search, skipCount, seriesSlugFilter, channelSlugFilter, catalogKind, origin, genreFilter, catalogMode);
}


function sliceCatalog(catalog, search, skipCount, seriesSlugFilter, channelSlugFilter = "", catalogKind = "", origin = "", genreFilter = "", catalogMode = "") {
  const query = String(search || "").trim().toLowerCase();
  // Catálogo "Canais" (tipo único): um card por canal seguido/
  // assinado, montado na hora — canal novo aparece sem reinstalar.
  if (catalogMode === "canais") {
    const manifestUrl = origin ? `${origin}/manifest.json` : "";
    let channels = catalog.channels || [];
    if (query) channels = channels.filter(c =>
      c.name.toLowerCase().includes(query) || c.slug.includes(query));
    return { metas: channels
      .map(c => cinefyChannelMeta(c, manifestUrl, catalog.entries || []))
      .slice(skipCount, skipCount + 100) };
  }
  let entries = catalog.entries || [];
  if (channelSlugFilter) entries = entries.filter(e => e.creatorSlug === channelSlugFilter);
  // Filtro de gênero = canal (tipo único). Aceita qualquer canal,
  // mesmo fora das opções gravadas no manifesto na instalação.
  if (genreFilter) entries = entries.filter(e =>
    cinefyGenreMatch(genreFilter, e.creatorName, e.creatorSlug, e.seriesName));
  if (catalogMode === "series")
    entries = entries.filter(e => e.catalogKind === "serie");
  if (catalogKind === "filmes" || catalogKind === "outros" ||
      seriesSlugFilter === "filmes" || seriesSlugFilter === "outros") {
    const kind = catalogKind === "filmes" || seriesSlugFilter === "filmes"
      ? "filmes" : "outros";
    entries = entries.filter(e => e.catalogKind === kind ||
      // Cache antigo sem catalogKind: slug legado "outros".
      (!e.catalogKind && kind === "outros" && e.catalogSeriesSlug === "outros"));
  } else if (seriesSlugFilter) {
    entries = entries.filter(e => e.catalogKind === "serie" &&
      e.catalogSeriesSlug === seriesSlugFilter);
  }
  if (query) entries = entries.filter(e => e.searchText.includes(query));
  // Sublista por série: episódio 1 primeiro, crescente, para assistir em
  // sequência (bingeGroup nos streams segue para o próximo). "Todos",
  // "Filmes", "Outros" e o catálogo geral mantêm mais recentes primeiro.
  if (catalogKind === "serie" ||
      (seriesSlugFilter && seriesSlugFilter !== "filmes" &&
       seriesSlugFilter !== "outros")) {
    entries = [...entries].sort(compareEpisodeOrder);
  }
  // Card de série com ID ESTÁVEL (não o ID de um episódio): no cliente
  // de TV, card type customizado + meta series com o mesmo ID do
  // episódio fazia o cliente auto-selecionar o 1º vídeo e cair direto
  // na qualidade, sem deixar escolher temporada -> episódio. Série com
  // 2+ vídeos vira UM card type "series" (na sublista, no "Todos" e na
  // busca, na posição do episódio mais recente dela); vídeo único
  // (especial/filler solto) continua card de episódio. A fila completa,
  // com temporadas, vive na meta da série.
  const metas = [];
  const seenSeries = new Set();
  for (const entry of entries) {
    const queue = seriesQueueFor(entry, catalog.entries || []);
    if (queue.length < 2) {
      // No tipo único o card de episódio responde type "Cinefy" (o
      // type do catálogo); nas rotas antigas, "Cinefy - <canal>".
      metas.push(catalogMode ? { ...entry.meta, type: "Cinefy" } : entry.meta);
      continue;
    }
    const id = cinefySeriesId(entry);
    if (seenSeries.has(id)) continue;
    seenSeries.add(id);
    metas.push(seriesPreviewMeta(entry, queue, origin));
  }
  // Catálogos fixos paginam de 100 em 100 (skip do Stremio); rotas
  // antigas mantêm o comportamento anterior.
  return { metas: catalogMode
    ? metas.slice(skipCount, skipCount + 100)
    : metas.slice(skipCount) };
}
function cinefySeriesId(entry) {
  return `cinefy_serie_${entry.creatorSlug}_${entry.catalogSeriesSlug || entry.seriesSlug}`;
}
function seriesQueueFor(entry, entries) {
  // Filme/avulso não tem fila: cada um é item solto, mesmo que vários
  // compartilhem o catálogo "Filmes"/"Outros".
  if (entry.catalogKind && entry.catalogKind !== "serie") return [entry];
  return entries
    .filter(e => e.creatorSlug === entry.creatorSlug &&
      (!e.catalogKind || e.catalogKind === "serie") &&
      (e.catalogSeriesSlug || e.seriesSlug) ===
        (entry.catalogSeriesSlug || entry.seriesSlug))
    .sort(compareEpisodeOrder);
}
function seriesPreviewMeta(entry, queue, origin = "") {
  const first = queue[0];
  const art = seriesArtFor(entry.catalogSeriesSlug || entry.seriesSlug, origin); const seriesArt = art?.url || "";
  const croppedArt = seriesArt ? "" : croppedSeriesArtUrl(first.meta.poster, origin);
  const seasons = new Set(queue.map(e => e.season || 1)).size;
  const years = queue.map(e => String(e.publishedAt || "").slice(0, 4))
    .filter(y => /^\d{4}$/.test(y)).sort();
  return {
    id: cinefySeriesId(entry),
    type: "series",
    name: entry.seriesName || first.meta.name,
    // Capa do card/meta da série, nesta ordem: arte editada
    // mapeada; corte automático da thumbnail do 1º episódio (sem
    // a faixa de info de episódio, automático p/ série nova);
    // arte do CANAL (banner, senão avatar); thumbnail atual.
    // Episódios mantêm a thumbnail original.
    poster: seriesArt || croppedArt || entry.creatorBackground || entry.creatorPoster || first.meta.poster,
    posterShape: seriesArt ? (art.shape || "poster")
      : croppedArt ? "landscape"
      : (entry.creatorBackground || !entry.creatorPoster ? "landscape" : "square"),
    background: seriesArt || croppedArt || entry.creatorBackground || entry.creatorPoster ||
      first.meta.background || first.meta.poster,
    description: [entry.creatorName,
      `${queue.length} vídeos`,
      seasons > 1 ? `${seasons} temporadas` : ""].filter(Boolean).join(" · "),
    releaseInfo: years.length
      ? (years[0] === years[years.length - 1] ? years[0]
        : `${years[0]}-${years[years.length - 1]}`)
      : first.meta.releaseInfo,
    genres: [entry.creatorName, "Cinefy"].filter(Boolean)
    // Sem behaviorHints.defaultVideoId de propósito: é ele que faz o
    // cliente pular direto a um episódio. Sem ele, abre na tela da
    // série, temporadas selecionáveis antes dos episódios.
  };
}
// Séries p/ manifesto dinâmico (SWR): cache montado — fresco OU
// vencido — responde na hora com os canais em cache; vencido dispara
// rebuild em background. Só monta síncrono se NUNCA montou, com cap
// generoso e rebuild seguindo em background se estourar (o próximo
// manifesto já sai completo). Era o bug: cache de 30s + cap de 8s +
// montagem de ~15s = manifesto caía no genérico e escondia os Tipos.
async function cinefySeriesForManifest(env, fetchImpl, ctx = null) {
  const cached = cinefyCacheGet("vods:all");
  if (cached) {
    // Mesmo vazio (conta sem canais): não remontar síncrono a cada
    // manifesto; vencido, rebuild em background.
    if (!cinefyCacheFresh("vods:all")) refreshCinefyCatalog(env, fetchImpl, ctx);
    return { series: cached.series || [], channels: cached.channels || [] };
  }
  if (!cinefyConfigured(env)) return { series: [], channels: [] };
  try {
    await Promise.race([
      refreshCinefyCatalog(env, fetchImpl, ctx, { force: true }),
      new Promise(resolve => setTimeout(resolve, CINEFY_MANIFEST_BUILD_CAP_MS))
    ]);
  } catch { /* manifesto sai só com cinefy_vods desta vez */ }
  const fresh = cinefyCacheGet("vods:all");
  return { series: fresh?.series || [], channels: fresh?.channels || [] };
}

// Fila de episódios p/ o Stremio emendar no próximo: bingeGroup sozinho
// NÃO cria fila — ele só escolhe, no próximo vídeo, o stream equivalente.
// Quem define "próximo" é meta.videos[] (ordenado) + defaultVideoId
// apontando o episódio aberto. Sem videos[], cada VOD é item solto e o
// player volta p/ a seleção de qualidade do mesmo episódio ao terminar.
// bingeGroup é DETERMINÍSTICO por qualidade ("cinefy-1080p"), igual em
// todo episódio: antes incluía canal/série vindos do cache do isolate,
// e com cache frio o grupo mudava ("cinefy-1080p") entre um episódio e
// outro — o cliente não casava a escolha e voltava p/ a seleção.
// Série responde type "series" com ID estável cinefy_serie_<canal>_<
// série>, separado do ID dos episódios (catálogos seguem no Tipo por
// canal): o cliente ignora videos[]/fila em tipo
// customizado, e meta series com o ID do episódio faz o cliente de TV
// auto-selecionar o 1º vídeo. Manifesto declara "series" p/ o cliente
// chamar meta da série e stream dos episódios nesse type.
function cinefyBingeGroup(entry, height = 0) {
  return height ? `cinefy-${height}p` : "cinefy-auto";
}
function cinefyEntryFor(videoId) {
  const cached = cinefyCacheGet("vods:all");
  return cached?.entries?.find(e => e.meta.id === `cinefy_video_${videoId}`) || null;
}
function enrichMetaWithQueue(entry, entries, forceSeries = false, origin = "") {
  const queue = seriesQueueFor(entry, entries);
  if (queue.length < 2) {
    return forceSeries ? { ...entry.meta, type: "series" } : entry.meta;
  }
  return {
    ...seriesPreviewMeta(entry, queue, origin),
    // ID estável da série, DIFERENTE do ID de qualquer episódio, e sem
    // defaultVideoId: meta series com o ID do episódio clicado fazia o
    // cliente de TV auto-selecionar o 1º vídeo e cair na qualidade,
    // com as temporadas só piscando. Assim abre na tela da série,
    // temporadas antes dos episódios (pedido do Luciano, ~500 eps).
    // Vale também p/ a rota legada cinefy_video_*: ela responde a
    // mesma meta de série. Trade-off: card/biblioteca antigos por
    // episódio passam a apontar p/ a série, sem pré-selecionar ep.
    videos: (() => {
      const perSeason = new Map();
      return queue.map(e => {
        const season = e.season || 1;
        // Posição sequencial dentro da temporada garante a ordem da
        // fila mesmo com faixas sobrepostas no título ("Episódios 1 a
        // 9", "2 a 3"...); o número real continua no título.
        const episode = (perSeason.get(season) || 0) + 1;
        perSeason.set(season, episode);
        return {
          id: e.meta.id,
          title: e.meta.name,
          season,
          episode,
          released: e.publishedAt || undefined,
          thumbnail: e.meta.poster || undefined,
          overview: e.meta.description || undefined
        };
      });
    })()
  };
}

async function getCinefyMeta(kind, id, env, fetchImpl, requestedType = "", origin = "") {
  const session = await ensureCinefySession(env, fetchImpl);
  if (!cinefyHasAuth(session)) return null;
  // Card de canal (catálogo "Canais" do tipo único).
  if (kind === "creator" && String(id).startsWith("canal_")) {
    let cached = cinefyCacheGet("vods:all");
    if (!cached?.channels?.length) {
      try { await getCinefyCatalog(env, fetchImpl); } catch { /* sem cache: 404 */ }
      cached = cinefyCacheGet("vods:all");
    }
    const channel = (cached?.channels || [])
      .find(c => c.slug === String(id).slice("canal_".length));
    return channel
      ? cinefyChannelMeta(channel, origin ? `${origin}/manifest.json` : "",
          cached?.entries || [])
      : null;
  }
  const dynamicType = /^Cinefy - .+/.test(requestedType) ? requestedType : "";
  const forceSeries = requestedType === "series";
  if (kind === "series") {
    let cached = cinefyCacheGet("vods:all");
    if (!cached?.entries?.length) {
      try { await getCinefyCatalog(env, fetchImpl); } catch { /* sem cache: 404 */ }
      cached = cinefyCacheGet("vods:all");
    }
    // ID estável cinefy_serie_<canal>_<série>: casa com as entradas em
    // cache (canal/série podem ter hífens, então não dá p/ fatiar).
    const hit = cached?.entries?.find(e => cinefySeriesId(e) === `cinefy_serie_${id}`);
    if (hit) return enrichMetaWithQueue(hit, cached.entries, true, origin);
    return null;
  }
  if (kind === "video") {
    let cached = cinefyCacheGet("vods:all");
    if (!cached?.entries?.length) {
      // Sem cache não há fila da série: monta o catálogo antes de
      // responder a meta, senão o detalhe sai sem videos[].
      try { await getCinefyCatalog(env, fetchImpl); } catch { /* segue p/ detalhe */ }
      cached = cinefyCacheGet("vods:all");
    }
    const hit = cached?.entries?.find(e => e.meta.id === `cinefy_video_${id}`);
    if (hit) {
      const meta = enrichMetaWithQueue(hit, cached.entries, forceSeries, origin);
      // Pedido no tipo único: episódio solto responde "Cinefy";
      // série continua "series"; rota antiga mantém "Cinefy - <canal>".
      if (requestedType === "Cinefy" && /^Cinefy - /.test(meta.type))
        meta.type = "Cinefy";
      return meta;
    }
    for (const path of [`/v1/video/${encodeURIComponent(id)}`, `/v2/videos/${encodeURIComponent(id)}`]) {
      try {
        const payload = await fetchCinefyJson(path, cinefyAuth(session), fetchImpl);
        const video = normalizeVideo(payload?.data || payload);
        if (video && !video.live) {
          if (dynamicType) video.creatorType = dynamicType;
          const meta = videoMeta(video);
          return forceSeries ? { ...meta, type: "series" } : meta;
        }
      } catch (error) {
        console.warn("Cinefy video detail failed:", error.message);
      }
    }
    return { id: `cinefy_video_${id}`,
      type: forceSeries ? "series" : (dynamicType || "Cinefy"),
      name: "Cinefy", genres: ["Cinefy"] };
  }
  return { id: `cinefy_${id}`, type: dynamicType || "Cinefy",
    name: "Cinefy", genres: ["Cinefy"] };
}

const CINEFY_PLAYBACK_FIELDS = new Set([
  "playbackurl", "playback_url", "hlsurl", "hls_url", "hls", "m3u8",
  "streamurl", "stream_url", "sourceurl", "source_url", "manifesturl",
  "manifest_url", "playlisturl", "playlist_url", "signedurl", "signed_url"
]);
// Busca recursiva (até 4 níveis) por URL https de playback: campo com nome
// conhecido ou qualquer string terminando em .m3u8 (com query assinada).
function extractPlaybackUrl(payload, depth = 0) {
  if (!payload || typeof payload !== "object" || depth > 4) return "";
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value === "string") {
      const v = value.trim();
      if (!/^https:\/\//i.test(v)) continue;
      if (CINEFY_PLAYBACK_FIELDS.has(key.toLowerCase())) return v;
      if (/\.m3u8(\?|$)/i.test(v)) return v;
    }
  }
  for (const value of Object.values(payload)) {
    if (value && typeof value === "object") {
      const found = extractPlaybackUrl(value, depth + 1);
      if (found) return found;
    }
  }
  return "";
}
function playbackHost(url) {
  try { return new URL(url).hostname; } catch { return null; }
}

async function extractPlaybackFromWatchPage(videoId, token, fetchImpl) {
  try {
    const response = await fetchImpl(`${CINEFY_WEB_BASE}/watch/${encodeURIComponent(videoId)}`, {
      headers: { ...cinefyHeaders(token), Accept: "text/html" }
    });
    cinefyStreamDebug.watch_status = response.status;
    if (!response.ok) return "";
    const raw = await response.text();
    // HTML/RSC do Next.js escapa URLs: \/ e \u0026.
    const html = raw.replace(/\\\//g, "/").replace(/\\u0026/gi, "&").replace(/&amp;/g, "&");
    const matches = html.match(/https:\/\/[^"'\\\s<>]+\.m3u8[^"'\\\s<>]*/gi) || [];
    const signed = matches.find(u => /bcdn_token=|token=|signature=|expires=/i.test(u));
    return signed || matches[0] || "";
  } catch (error) {
    console.warn("Cinefy watch page failed:", error.message);
    return "";
  }
}

async function resolveCinefyPlayback(videoId, token, fetchImpl) {
  cinefyStreamDebug = { video_id: videoId, detail_status: {}, detail_keys: null,
    watch_status: null, playback_found: false, playback_host: null, source: null,
    at: new Date().toISOString() };
  const paths = [
    `/v1/video/${encodeURIComponent(videoId)}`,
    `/v2/videos/${encodeURIComponent(videoId)}`,
    `/v1/video/${encodeURIComponent(videoId)}/playback`,
    `/v2/videos/${encodeURIComponent(videoId)}/playback`
  ];
  for (const path of paths) {
    try {
      const payload = await fetchCinefyJson(path, token, fetchImpl);
      cinefyStreamDebug.detail_status[path.replace(videoId, "<id>")] = 200;
      if (!cinefyStreamDebug.detail_keys) {
        cinefyStreamDebug.detail_keys = loginResponseKeys(payload?.data || payload);
      }
      const direct = extractPlaybackUrl(payload);
      if (direct) {
        cinefyStreamDebug.playback_found = true;
        cinefyStreamDebug.playback_host = playbackHost(direct);
        cinefyStreamDebug.source = path.replace(videoId, "<id>");
        return direct;
      }
    } catch (error) {
      cinefyStreamDebug.detail_status[path.replace(videoId, "<id>")] = error.status || null;
    }
  }
  const fromWatch = await extractPlaybackFromWatchPage(videoId, token, fetchImpl);
  if (fromWatch) {
    cinefyStreamDebug.playback_found = true;
    cinefyStreamDebug.playback_host = playbackHost(fromWatch);
    cinefyStreamDebug.source = "watch-page";
  }
  return fromWatch;
}


// Variantes da master playlist: [{height, bandwidth, uri, infLine}]
function parseCinefyVariants(body) {
  const lines = String(body || "").split(/\r?\n/);
  const variants = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith("#EXT-X-STREAM-INF")) continue;
    const res = line.match(/RESOLUTION=\d+x(\d+)/i);
    const bw = line.match(/BANDWIDTH=(\d+)/i);
    let uri = "";
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j].trim();
      if (!next) continue;
      if (!next.startsWith("#")) uri = next;
      break;
    }
    if (uri) variants.push({ height: res ? Number(res[1]) : 0,
      bandwidth: bw ? Number(bw[1]) : 0, uri, infLine: lines[i] });
  }
  return variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
}
async function fetchPlaylistText(playbackUrl, token, fetchImpl) {
  const response = await fetchImpl(playbackUrl, { headers: cinefyHeaders(token) });
  if (!response.ok) return null;
  return response.text();
}

async function getCinefyStreams(kind, id, env, fetchImpl, requestUrl = null) {
  const session = await ensureCinefySession(env, fetchImpl);
  if (!cinefyHasAuth(session)) return { streams: [] };
  const token = cinefyAuth(session);

  const videoId = id;
  if (kind === "creator") return { streams: [] };

  const playbackUrl = await resolveCinefyPlayback(videoId, token, fetchImpl);
  if (!playbackUrl) return { streams: [] };
  // Entrega via proxy do próprio Worker: resolve a URL assinada no servidor
  // (token do usuário nunca vai na URL pública) e reescreve a playlist.
  const proxyBase = requestUrl
    ? `${requestUrl.origin}/cinefy-proxy/${encodeURIComponent(videoId)}/playlist.m3u8`
    : null;
  // Opções de qualidade conforme as variantes da master (ex.: 1080/720/480).
  if (proxyBase) {
    try {
      const body = await fetchPlaylistText(playbackUrl, token, fetchImpl);
      const variants = body ? parseCinefyVariants(body) : [];
      const heights = [...new Set(variants.map(v => v.height).filter(Boolean))];
      if (heights.length > 1) {
        const entry = cinefyEntryFor(videoId);
        return { streams: heights.map(height => ({
          url: `${proxyBase}?quality=${height}`,
          name: "Cinefy",
          title: `${height}p`,
          behaviorHints: { bingeGroup: cinefyBingeGroup(entry, height) }
        })) };
      }
    } catch (error) {
      console.warn("Cinefy quality lookup failed:", error.message);
    }
  }
  return {
    streams: [{
      url: proxyBase || playbackUrl,
      name: "Cinefy",
      title: "Cinefy",
      behaviorHints: { bingeGroup: cinefyBingeGroup(cinefyEntryFor(videoId)) }
    }]
  };
}

// Proxy HLS: busca a playlist assinada com a sessão e reescreve URIs
// relativas/absolutas herdando a query assinada; segmentos vão direto ao CDN.
async function cinefyProxyPlaylist(videoId, env, fetchImpl, quality = 0) {
  const session = await ensureCinefySession(env, fetchImpl);
  if (!cinefyHasAuth(session)) return new Response("Not configured", { status: 404 });
  const playbackUrl = await resolveCinefyPlayback(videoId, cinefyAuth(session), fetchImpl);
  if (!playbackUrl) return new Response("Playback not found", { status: 404 });
  const response = await fetchImpl(playbackUrl, { headers: cinefyHeaders(cinefyAuth(session)) });
  if (!response.ok) return new Response("Upstream error", { status: 502 });
  const base = new URL(playbackUrl);
  let playlistText = await response.text();
  // quality=1080: master só com a variante daquela altura.
  if (quality) {
    const variants = parseCinefyVariants(playlistText);
    const chosen = variants.find(v => v.height === quality);
    if (chosen && variants.length > 1) {
      const header = playlistText.split(/\r?\n/)
        .filter(l => l.startsWith("#") && !l.startsWith("#EXT-X-STREAM-INF"));
      playlistText = [...header, chosen.infLine, chosen.uri].join("\n");
    }
  }
  const body = playlistText.split(/\r?\n/).map(line => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    const rewrite = (uri) => {
      try {
        const target = new URL(uri, base);
        if (!target.search && base.search) target.search = base.search;
        return target.toString();
      } catch { return uri; }
    };
    if (trimmed.startsWith("#")) {
      return line.replace(/URI="([^"]+)"/g, (_, uri) => `URI="${rewrite(uri)}"`);
    }
    return rewrite(trimmed);
  }).join("\n");
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.apple.mpegurl",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store"
    }
  });
}

const CINEFY_CATALOG = {
  type: "Cinefy",
  id: "cinefy_vods",
  name: "VODs assinados",
  extra: [
    { name: "search", isRequired: false },
    { name: "skip", isRequired: false }
  ]
};

async function fetchManifestWithCinefy(url, env, fetchImpl, ctx = null) {
  const response = await fetchStaticAsset(url, env, fetchImpl);
  try {
    const manifest = await response.clone().json();
    manifest.version = "1.14.10";
    manifest.idPrefixes = Array.from(
      new Set([...(manifest.idPrefixes || []), "cinefy_", "cinefy_video_",
        "cinefy_serie_", "cinefy_canal_"])
    );
    const { series, channels } = await cinefySeriesForManifest(env, fetchImpl, ctx);
    const extra = [
      { name: "search", isRequired: false },
      { name: "skip", isRequired: false }
    ];
    // Tipo por canal assinado: "Cinefy - <canal>" na lista de Tipo.
    // Dentro de cada type: "Todos" primeiro, sublistas só de série de
    // verdade (teto por canal, maiores primeiro; fillers/especiais da
    // franquia incluídos), depois "Filmes" e "Outros" quando houver.
    // Sem canal em cache, genérico.
    const cinefyCatalogs = [];
    if (!cinefyTipoPorCanal(env)) {
      // Tipo único fixo: estrutura igual com 0, 3 ou 30 canais.
      cinefyCatalogs.push(...cinefyCatalogosFixos(channels.map(c => c.name)));
    }
    for (const channel of cinefyTipoPorCanal(env) ? channels : []) {
      cinefyCatalogs.push({ type: channel.type,
        id: `cinefy_${channel.slug}_todos`, name: "Todos", extra });
      for (const item of (channel.series || [])
          .slice(0, MAX_SERIES_CATALOGS_PER_CHANNEL)) {
        cinefyCatalogs.push({ type: channel.type,
          id: `cinefy_${channel.slug}_serie_${item.slug}`,
          name: item.name, extra });
      }
      if (channel.hasFilmes) {
        cinefyCatalogs.push({ type: channel.type,
          id: `cinefy_${channel.slug}_filmes`, name: "Filmes", extra });
      }
      if (channel.hasOther) {
        cinefyCatalogs.push({ type: channel.type,
          id: `cinefy_${channel.slug}_outros`, name: "Outros", extra });
      }
    }
    const baseTypes = (manifest.types || []).filter(t =>
      t !== "movie" && t !== "Cinefy" && t !== "series" &&
      !String(t).startsWith("Cinefy - "));
    // "series" sempre declarado: card/meta de série (ID estável
    // cinefy_serie_*) e stream de episódio (cinefy_video_*) respondem
    // nesse type e o cliente só chama meta/stream se o manifesto
    // declarar. Catálogos seguem no Tipo por canal, sem catálogo
    // "series" — os cards de série vivem dentro deles.
    manifest.types = Array.from(new Set([
      ...baseTypes, "live", "series",
      ...(cinefyTipoPorCanal(env)
        ? (channels.length ? channels.map(c => c.type) : ["Cinefy"])
        : ["Cinefy"])
    ]));
    manifest.catalogs = [
      ...(manifest.catalogs || []).filter(catalog =>
        !String(catalog.id).startsWith("cinefy_")),
      ...(cinefyCatalogs.length ? cinefyCatalogs : [CINEFY_CATALOG])
    ];
    return jsonResponse(manifest, 200, { "Cache-Control": "no-store, max-age=0" });
  } catch {
    // Se o manifesto estático não vier como JSON, devolve como está.
    return response;
  }
}

async function fetchStaticAsset(requestUrl, env, fetchImpl) {
  const base = new URL(env.GITHUB_PAGES_BASE || DEFAULT_STATIC_BASE);
  const target = new URL(base);
  target.pathname = `${base.pathname.replace(/\/$/, "")}${requestUrl.pathname}`;
  const search = new URLSearchParams(requestUrl.search);
  search.set("_refresh", String(Math.floor(Date.now() / 60_000)));
  target.search = search.toString();

  const response = await fetchImpl(target.toString(), {
    method: "GET",
    headers: {
      Accept: "application/json",
      "Cache-Control": "no-cache"
    }
  });
  const forwarded = withCors(response);
  const headers = new Headers(forwarded.headers);
  headers.set("Cache-Control", "no-store, max-age=0");
  return new Response(forwarded.body, {
    status: forwarded.status,
    statusText: forwarded.statusText,
    headers
  });
}

function decodePathSegment(value) {
  try { return decodeURIComponent(String(value || "")); }
  catch { return String(value || ""); }
}
function isCinefyType(type) {
  return type === "Cinefy" || type === "movie" || type === "live" ||
    /^Cinefy - .+/.test(type);
}
// Rotas novas: /catalog/Cinefy%20-%20Coringa/cinefy_coringa_todos.json,
// .../cinefy_coringa_serie_naruto.json (série de verdade),
// .../cinefy_gabepeixe_filmes.json e ..._outros.json (avulsos).
// Antigas (type Cinefy/movie/live, cinefy_vods/live/canal_/serie_)
// continuam p/ instalações em cache.
function parseCinefyCatalogRoute(pathname) {
  const match = pathname.match(/^\/catalog\/([^/]+)\/([^/]+?)(?:\/([^/]+))?\.json$/i);
  if (!match) return null;
  const type = decodePathSegment(match[1]);
  const id = decodePathSegment(match[2]);
  if (!isCinefyType(type) || !id.startsWith("cinefy_")) return null;
  let m;
  if (id === "cinefy_vods" || id === "cinefy_live") {
    return { extras: match[3] || "", seriesSlug: "", channelSlug: "", kind: "", mode: "todos" };
  }
  // Catálogos fixos do tipo único (filtro de gênero = canal).
  if (id === "cinefy_canais")
    return { extras: match[3] || "", seriesSlug: "", channelSlug: "", kind: "", mode: "canais" };
  if (id === "cinefy_series")
    return { extras: match[3] || "", seriesSlug: "", channelSlug: "", kind: "", mode: "series" };
  if (id === "cinefy_filmes")
    return { extras: match[3] || "", seriesSlug: "filmes", channelSlug: "", kind: "filmes", mode: "filmes" };
  if (id === "cinefy_outros")
    return { extras: match[3] || "", seriesSlug: "outros", channelSlug: "", kind: "outros", mode: "outros" };
  if ((m = id.match(/^cinefy_(.+)_todos$/))) {
    return { extras: match[3] || "", seriesSlug: "", channelSlug: m[1], kind: "todos" };
  }
  if ((m = id.match(/^cinefy_(.+)_filmes$/))) {
    return { extras: match[3] || "", seriesSlug: "filmes", channelSlug: m[1], kind: "filmes" };
  }
  if ((m = id.match(/^cinefy_(.+)_outros$/))) {
    return { extras: match[3] || "", seriesSlug: "outros", channelSlug: m[1], kind: "outros" };
  }
  if ((m = id.match(/^cinefy_(.+)_serie_(.+)$/))) {
    return { extras: match[3] || "", seriesSlug: m[2], channelSlug: m[1], kind: "serie" };
  }
  if ((m = id.match(/^cinefy_serie_(.+)$/))) {
    return { extras: match[3] || "", seriesSlug: m[1], channelSlug: "", kind: "serie" };
  }
  if ((m = id.match(/^cinefy_canal_(.+)$/))) {
    return { extras: match[3] || "", seriesSlug: "", channelSlug: m[1], kind: "todos" };
  }
  return null;
}
function parseCinefyItemRoute(pathname, resource) {
  const match = pathname.match(
    new RegExp(`^/${resource}/([^/]+)/cinefy_(video_|serie_)?([A-Za-z0-9_-]+)\\.json$`, "i"));
  if (!match) return null;
  const type = decodePathSegment(match[1]);
  // "series": card/meta de série (cinefy_serie_*) e stream de episódio
  // (cinefy_video_*). Catálogo continua só nos types por canal
  // (parseCinefyCatalogRoute). Rotas legadas por episódio/canal seguem.
  if (!isCinefyType(type) && type !== "series") return null;
  const kind = match[2] === "video_" ? "video"
    : match[2] === "serie_" ? "series" : "creator";
  return { type, kind, id: match[3] };
}

export async function handleRequest(request, env = {}, fetchImpl = fetch, ctx = null) {
  const url = new URL(request.url);

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Accept"
      }
    });
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonResponse({ error: "Method not allowed" }, 405, { Allow: "GET, HEAD, OPTIONS" });
  }

  if (url.pathname === NARUTO_CORINGA_ART_PATH) {
    return narutoCoringaArtResponse(request);
  }
  if (url.pathname === ATTACK_ON_TITAN_CORINGA_ART_PATH) {
    return attackOnTitanCoringaArtResponse(request);
  }
  if (url.pathname.startsWith(CROPPED_ART_PREFIX)) {
    return croppedArtResponse(request, url, fetchImpl);
  }

  if (url.pathname === "/health") {
    const configured = cinefyConfigured(env);
    let sessionValid = null;
    if (configured) {
      try {
        sessionValid = (await ensureCinefySession(env, fetchImpl)).valid;
        // Monta o catálogo na mesma requisição p/ preencher catalog_debug
        // sem depender de outro isolate ter atendido o catálogo antes.
        if (sessionValid) { cinefyCache.clear(); await getCinefyCatalog(env, fetchImpl); }
      } catch { sessionValid = null; }
    }
    return jsonResponse(
      { status: "ok", addon: "Stremio Kick Add-on",
        cinefy: { configured, session_valid: sessionValid,
          login_attempt: { ...cinefyLoginAttempt },
          me_attempt: { ...cinefyMeAttempt },
          catalog_debug: { ...cinefyCatalogDebug,
            videos_by_author_counts: { ...cinefyCatalogDebug.videos_by_author_counts },
            raw_counts: { ...cinefyCatalogDebug.raw_counts } },
          stream_debug: { ...cinefyStreamDebug,
            detail_status: { ...cinefyStreamDebug.detail_status } } } },
      200, { "Cache-Control": "no-store" }
    );
  }

  if (url.pathname === "/manifest.json") {
    try {
      return await fetchManifestWithCinefy(url, env, fetchImpl, ctx);
    } catch (error) {
      console.error("Static manifest request failed:", error.message);
      return jsonResponse({ error: "Addon catalog is temporarily unavailable" }, 502, {
        "Cache-Control": "no-store"
      });
    }
  }

  const cinefyCatalogRoute = parseCinefyCatalogRoute(url.pathname);
  if (cinefyCatalogRoute) {
    // Extras do Stremio vêm no caminho: /skip=100.json,
    // /search=texto&skip=100.json (query string também aceita).
    const extras = new URLSearchParams(cinefyCatalogRoute.extras || "");
    const search = extras.get("search") || url.searchParams.get("search") || "";
    const genre = extras.get("genre") || url.searchParams.get("genre") || "";
    const skip = Number(extras.get("skip") ?? url.searchParams.get("skip")) || 0;
    try {
      const body = await getCinefyCatalog(env, fetchImpl, search, skip,
        cinefyCatalogRoute.seriesSlug.toLowerCase(),
        cinefyCatalogRoute.channelSlug.toLowerCase(),
        cinefyCatalogRoute.kind, url.origin, ctx, false,
        genre, cinefyCatalogRoute.mode || "");
      // cacheMaxAge curto: o cliente do Stremio guarda a resposta do
      // catálogo por esse tempo; sem ele, o padrão interno segura a
      // lista antiga e canal recém-seguido "não aparece" na aba.
      return jsonResponse({ ...body, cacheMaxAge: 300, staleRevalidate: 600 },
        200, { "Cache-Control": "no-store, max-age=0" });
    } catch (error) {
      console.error("Cinefy catalog failed:", error.message);
      return jsonResponse({ metas: [] }, 200, { "Cache-Control": "no-store, max-age=0" });
    }
  }

  const cinefyMetaRoute = parseCinefyItemRoute(url.pathname, "meta");
  if (cinefyMetaRoute) {
    try {
      const meta = await getCinefyMeta(cinefyMetaRoute.kind, cinefyMetaRoute.id,
        env, fetchImpl, cinefyMetaRoute.type, url.origin);
      if (!meta) {
        return jsonResponse({ error: "Cinefy not configured" }, 404, {
          "Cache-Control": "no-store, max-age=0"
        });
      }
      // cacheMaxAge curto também na meta: sem ele o app guarda a
      // tela da série/canal por muito tempo e episódio novo (ou lista
      // parcial de uma remontagem) fica "congelado" no aparelho.
      return jsonResponse({ meta, cacheMaxAge: 300, staleRevalidate: 600 },
        200, { "Cache-Control": "no-store, max-age=0" });
    } catch (error) {
      console.error("Cinefy meta failed:", error.message);
      return jsonResponse({ error: "Cinefy is temporarily unavailable" }, 502, {
        "Cache-Control": "no-store, max-age=0"
      });
    }
  }

  const cinefyStreamRoute = parseCinefyItemRoute(url.pathname, "stream");
  // Card do canal é só introdução (sem videos[]): o app ainda pede
  // stream dele e, sem resposta, mostra "nenhum add-on forneceu
  // streams". Responder uma "stream" informativa orientando onde
  // assistir (externalUrl p/ a página do add-on).
  if (cinefyStreamRoute && cinefyStreamRoute.kind === "creator" &&
      String(cinefyStreamRoute.id).startsWith("canal_")) {
    const slug = String(cinefyStreamRoute.id).slice("canal_".length);
    const channel = (cinefyCacheGet("vods:all")?.channels || [])
      .find(c => c.slug === slug);
    const nome = channel?.name || slug;
    return jsonResponse({ streams: [{
      name: "Cinefy",
      title: `Para assistir ao ${nome}, use as abas Todos, Séries, Filmes ou Outros com o filtro ${nome}.`,
      description: "Este card é só a introdução do canal seguido no Cinefy.",
      externalUrl: `${url.origin}/`
    }], cacheMaxAge: 300, staleRevalidate: 600 }, 200,
      { "Cache-Control": "no-store, max-age=0" });
  }
  if (cinefyStreamRoute && cinefyStreamRoute.kind === "series") {
    // Stream é por episódio (cinefy_video_*); ID de série não toca.
    return jsonResponse({ streams: [] }, 200,
      { "Cache-Control": "no-store, max-age=0" });
  }
  if (cinefyStreamRoute) {
    try {
      const body = await getCinefyStreams(cinefyStreamRoute.kind,
        cinefyStreamRoute.id, env, fetchImpl, url);
      return jsonResponse(body, 200, { "Cache-Control": "no-store, max-age=0" });
    } catch (error) {
      console.error("Cinefy stream lookup failed:", error.message);
      return jsonResponse({ streams: [] }, 200, { "Cache-Control": "no-store, max-age=0" });
    }
  }

  const cinefyProxyMatch = url.pathname.match(/^\/cinefy-proxy\/([A-Za-z0-9_-]+)\/playlist\.m3u8$/i);
  if (cinefyProxyMatch) {
    try {
      return await cinefyProxyPlaylist(cinefyProxyMatch[1], env, fetchImpl,
        Number(url.searchParams.get("quality")) || 0);
    } catch (error) {
      console.error("Cinefy proxy failed:", error.message);
      return new Response("Proxy error", { status: 502 });
    }
  }

  const streamMatch = url.pathname.match(/^\/stream\/live\/kick_([a-z0-9_-]+)\.json$/i);
  if (streamMatch) {
    const slug = streamMatch[1].toLowerCase();
    try {
      const body = await getKickStreams(slug, fetchImpl);
      return jsonResponse(body, 200, { "Cache-Control": "no-store, max-age=0" });
    } catch (error) {
      console.error("Kick stream lookup failed:", error.message);
      return jsonResponse({ error: "Kick is temporarily unavailable" }, 502, {
        "Cache-Control": "no-store, max-age=0"
      });
    }
  }

  const isAddonAsset = url.pathname === "/manifest.json" ||
    /^\/(catalog|meta|stream)\//.test(url.pathname);
  if (!isAddonAsset) return jsonResponse({ error: "Not found" }, 404);

  try {
    return await fetchStaticAsset(url, env, fetchImpl);
  } catch (error) {
    console.error("Static catalog request failed:", error.message);
    return jsonResponse({ error: "Addon catalog is temporarily unavailable" }, 502, {
      "Cache-Control": "no-store"
    });
  }
}

export default {
  fetch(request, env, ctx) {
    return handleRequest(request, env, fetch, ctx);
  }
};
