const DEFAULT_STATIC_BASE = "https://marcosl84.github.io/stremio-kick-addon";
const KICK_API_BASE = "https://kick.com/api/v2/channels";
const CINEFY_API_BASE = "https://api.cinefy.gg";
const CINEFY_WEB_BASE = "https://cinefy.gg";
const CINEFY_VALIDATE_PATH =
  "/v2/auth/@me?platform=web&platformLang=pt-BR&platformTimeZone=America%2FSao_Paulo&screenWidth=1440&screenHeight=1200";
const CINEFY_CACHE_MS = 30_000;
// VODs por autor SEM collapse (collapse=true agrupa: 4 itens; sem ele são
// todos, ex.: total 193 em 7 páginas de 30). Pagina até cobrir o total,
// com teto de 10 páginas (300 vídeos) por criador.
const CINEFY_VIDEOS_PER_PAGE = 30;
const CINEFY_MAX_PAGES_PER_CREATOR = 10;
// Teto global de chamadas de listagem por montagem do catálogo: acomoda a
// paginação de alguns criadores sem explodir (cache de 30s ajuda no resto).
const CINEFY_MAX_LISTING_CALLS = 80;
const CINEFY_SESSION_VALID_MS = 5 * 60_000;
const CINEFY_LOGIN_COOLDOWN_MS = 5 * 60_000;
const CINEFY_LOGIN_PATH = "/v2/auth/login";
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
  creator_id_fields: null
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

function cinefyCacheGet(key) {
  const hit = cinefyCache.get(key);
  if (!hit || Date.now() - hit.at > CINEFY_CACHE_MS) return null;
  return hit.value;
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
      const value = Number(source.totalPages ?? source.pages ?? source.lastPage ?? source.pageCount);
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
const SERIES_ART = {
  "naruto": "https://i.pinimg.com/originals/82/6d/90/826d9043a4e3723e64bb6cd4e9c1e27c.jpg",
  "naruto-shippuden": "https://i.pinimg.com/originals/82/6d/90/826d9043a4e3723e64bb6cd4e9c1e27c.jpg",
  "attack-on-titan": "https://animalwindfest.co.uk/images/series/attack-on-titan/poster.jpg"
};
function seriesArtUrl(slug) { return SERIES_ART[slug] || ""; }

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
      creator.logo || input.avatar),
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
    creatorBackground: creator?.background || fallbackCreator?.background || "",
    creatorSlug: creator ? (seriesSlug(creator.slug || creator.username || creator.name) || "canal") : "",
    creatorType: creator?.name ? `Cinefy - ${creator.name}` : "Cinefy",
    creatorId: creator?.id || text(video.authorId || video.creatorId),
    publishedAt: validDate ? validDate.toISOString() : "",
    releaseInfo: validDate ? String(validDate.getUTCFullYear()) : text(video.releaseInfo || media.releaseYear),
    viewers: Number(video.viewers || video.viewerCount || video.views || 0) || 0,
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


// --- Divisão por série a partir do título ---
// Padrões: "Attack on Titan │ Episódios 29 a 31",
// "ADEUS NARUTO! │ Naruto Shippuden │ Episódios 499 a 500",
// "O ÚLTIMO EPISÓDIO │ Naruto │ Episódio 220".
function seriesSlug(name) {
  return String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
function extractSeriesName(title) {
  const segments = String(title || "").split(/[│|]/).map(x => x.trim()).filter(Boolean);
  if (!segments.length) return "Outros";
  const isEpisode = seg => /^(epis[oó]dios?|eps?\.?|cap[ií]tulos?|parte|temporada|season|arco|fase)\b/i.test(seg) ||
    /\bepis[oó]dios?\s*\d/i.test(seg);
  const candidates = segments.filter(seg => !isEpisode(seg));
  if (!candidates.length) return "Outros";
  if (candidates.length === 1) return cleanSeriesName(candidates[0]);
  // Chamada costuma vir em caixa alta e/ou com "!": prefere o segmento
  // em caixa mista (nome da série), o mais à direita entre eles.
  const mixed = candidates.filter(seg => /[a-zà-ÿ]/.test(seg) && !seg.includes("!"));
  const chosen = mixed.length ? mixed[mixed.length - 1] : candidates[candidates.length - 1];
  return cleanSeriesName(chosen);
}
function cleanSeriesName(name) {
  return String(name || "").replace(/\s+/g, " ")
    .replace(/[\s\-–—:]+(temporada|season|parte)\s*\d{1,2}\s*$/i, "")
    .replace(/[!¡]+$/g, "").trim() || "Outros";
}
// Temporada explícita no título: "Temporada 2", "Season 2", "Parte 2",
// "T2", "S02E05". Sem marcador, null (a fase decide — ver assignSeasons).
function extractSeasonNumber(title) {
  const text = String(title || "");
  const patterns = [
    /(?:temporada|season|parte|fase)\s*[:#]?\s*(\d{1,2})\b/i,
    /\bs(\d{1,2})e\d{1,3}\b/i,
    /\bt(\d{1,2})\b/i
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return Number(match[1]);
  }
  return null;
}
// Número do episódio a partir do título: "Episódios 29 a 31" -> 29,
// "Episódio 220" -> 220, "Episódios 499 a 500" -> 499 (primeiro número).
// Sem número reconhecível, retorna null.
function extractEpisodeNumber(title) {
  const text = String(title || "");
  const patterns = [
    /\bs\d{1,2}e(\d{1,3})\b/i,
    /epis[oó]dios?\s*[:#]?\s*(\d{1,4})\b/i,
    /\beps?\.?\s*[:#]?\s*(\d{1,4})\b/i,
    /cap[ií]tulos?\s*[:#]?\s*(\d{1,4})\b/i,
    /fillers?\s*[:#]?\s*(\d{1,4})\b/i
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return Number(match[1]);
  }
  return null;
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
  const byKey = new Map();
  for (const v of videos) {
    const name = extractSeriesName(v.name);
    const slug = seriesSlug(name) || "outros";
    const channelSlug = v.creatorSlug || seriesSlug(v.creatorName || "") || "canal";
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
    for (const v of group) {
      if (v.seasonHint != null) {
        v.season = v.seasonHint;
        v.seasonLabel = `Temporada ${v.seasonHint}`;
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

async function getSubscribedCreators(session, token, fetchImpl) {
  const creators = [];
  const seen = new Set();
  const push = input => {
    const creator = normalizeCreator(input);
    if (!creator) return;
    const key = (creator.id || creator.slug || creator.name).toLowerCase();
    if (!seen.has(key)) { seen.add(key); creators.push(creator); }
  };
  try {
    const me = session.me || await cinefyValidate(token, fetchImpl);
    const user = me?.user || me?.data?.user || me?.data || me;
    const subs = asArray(user?.subsMetadata?.subscriptions || user?.subscriptions);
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

async function getCinefyCatalog(env, fetchImpl, search = "", skip = 0, seriesSlugFilter = "", channelSlugFilter = "", catalogKind = "") {
  const skipCount = Math.max(0, Math.floor(Number(skip) || 0));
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
      creator_id_fields: null
    };
    return { metas: [] };
  }
  const token = cinefyAuth(session);
  // Cache guarda a lista COMPLETA; o skip do Stremio (páginas de 100)
  // fatia na saída, sem remontar o catálogo a cada página.
  const cacheKey = "vods:all";
  const cached = cinefyCacheGet(cacheKey);
  if (cached) return sliceCatalog(cached, search, skipCount, seriesSlugFilter, channelSlugFilter, catalogKind);

  cinefyCatalogDebug = {
    subscriptions_count: null, subscription_keys: null, creator_keys: null,
      feed_creators_count: null,
    videos_by_author_counts: {}, fallback_videos_count: null, metas_count: null,
    last_error_status: null, reason: null, at: new Date().toISOString(),
    user_keys: null, subs_metadata_keys: null, creator_id_is_uuid: null,
    raw_counts: {}, payload_keys: null, video_keys: null,
    dropped_live_count: 0, dropped_normalize_count: 0, dropped_duplicate_count: 0,
    creator_id_fields: null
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
  const recordCount = (label, count) => {
    cinefyCatalogDebug.videos_by_author_counts[label] =
      (cinefyCatalogDebug.videos_by_author_counts[label] || 0) + count;
  };
  // Uma página da listagem. Na 1ª página tenta autenticado e, se vier
  // 0/erro, repete SEM autenticação (a listagem /v1/videos é pública e o
  // header pode quebrar a consulta); nas seguintes usa só a via que
  // funcionou. Retorna { items, pushed, total, pages, auth } ou null.
  const fetchListingPage = async (label, path, creator, preferredAuth) => {
    const attempts = preferredAuth === undefined
      ? [["", token], [":public", ""]]
      : [[preferredAuth ? "" : ":public", preferredAuth]];
    let lastStatus = null;
    for (const [suffix, auth] of attempts) {
      if (callsLeft <= 0) break;
      callsLeft -= 1;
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
    let pushedTotal = 0;
    let rawTotal = 0;
    let workingAuth;
    for (let page = 1; page <= CINEFY_MAX_PAGES_PER_CREATOR; page += 1) {
      if (callsLeft <= 0 || authBlocked) break;
      const result = await fetchListingPage(
        label, `${basePath}${separator}page=${page}`, creator, workingAuth);
      if (!result) break;
      workingAuth = result.auth;
      pushedTotal += result.pushed;
      rawTotal += result.items;
      // Só para de tentar outros identificadores se algo entrou de fato;
      // brutos todos descartados na 1ª página não encerram a busca.
      if (page === 1 && !pushedTotal) break;
      if (result.items < CINEFY_VIDEOS_PER_PAGE) break;
      if (result.total !== null && rawTotal >= result.total) break;
      if (result.pages !== null && page >= result.pages) break;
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
  for (const creator of creators) {
    if (callsLeft <= 0 || authBlocked) break;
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
  }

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
  const series = groupSeries(videos);
  cinefyCatalogDebug.series = series.map(x => `${x.channelSlug}/${x.slug}:${x.count}`);
  // Toda série detectada ganha catálogo próprio, sem mínimo de vídeos:
  // fillers e especiais (ex.: "Fillers 101 a 106", "Rock Lee vs Gaara")
  // ficam visíveis como sublistas, sem agrupar em "Outros".
  for (const v of videos) {
    v.catalogSeriesSlug = v.seriesSlug;
    v.catalogSeriesName = v.seriesName;
  }
  const entries = videos.map(v => ({ meta: videoMeta(v), seriesSlug: v.seriesSlug,
    catalogSeriesSlug: v.catalogSeriesSlug, seriesName: v.seriesName || "",
    videoId: v.id,
    episode: extractEpisodeNumber(v.name), season: v.season || 1,
    seasonLabel: v.seasonLabel || "", publishedAt: v.publishedAt || "",
    creatorName: v.creatorName || "",
    creatorPoster: v.creatorPoster || "",
    creatorBackground: v.creatorBackground || "",
    creatorSlug: v.creatorSlug || seriesSlug(v.creatorName || "") || "canal",
    searchText: `${v.name} ${v.creatorName} ${v.seriesName}`.toLowerCase() }));
  const channels = [];
  for (const e of entries) {
    if (!e.creatorName || channels.some(c => c.slug === e.creatorSlug)) continue;
    const channelSeries = series
      .filter(x => x.channelSlug === e.creatorSlug)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const otherCount = 0;
    channels.push({ slug: e.creatorSlug, name: e.creatorName,
      type: `Cinefy - ${e.creatorName}`,
      count: entries.filter(x => x.creatorSlug === e.creatorSlug).length,
      series: channelSeries, otherCount, hasOther: otherCount > 0 });
  }
  const full = cinefyCacheSet(cacheKey, { entries, series, channels });
  cinefyCatalogDebug.metas_count = entries.length;
  cinefyCatalogDebug.at = new Date().toISOString();
  return sliceCatalog(full, search, skipCount, seriesSlugFilter, channelSlugFilter, catalogKind);
}


function sliceCatalog(catalog, search, skipCount, seriesSlugFilter, channelSlugFilter = "", catalogKind = "") {
  const query = String(search || "").trim().toLowerCase();
  let entries = catalog.entries || [];
  if (channelSlugFilter) entries = entries.filter(e => e.creatorSlug === channelSlugFilter);
  if (catalogKind === "outros" || seriesSlugFilter === "outros") {
    entries = entries.filter(e => e.catalogSeriesSlug === "outros");
  } else if (seriesSlugFilter) {
    entries = entries.filter(e => e.catalogSeriesSlug === seriesSlugFilter);
  }
  if (query) entries = entries.filter(e => e.searchText.includes(query));
  // Sublista por série: episódio 1 primeiro, crescente, para assistir em
  // sequência (bingeGroup nos streams segue para o próximo). "Todos" e o
  // catálogo geral mantêm mais recentes primeiro.
  if (seriesSlugFilter || catalogKind === "serie" || catalogKind === "outros") {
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
    if (queue.length < 2) { metas.push(entry.meta); continue; }
    const id = cinefySeriesId(entry);
    if (seenSeries.has(id)) continue;
    seenSeries.add(id);
    metas.push(seriesPreviewMeta(entry, queue));
  }
  return { metas: metas.slice(skipCount) };
}
function cinefySeriesId(entry) {
  return `cinefy_serie_${entry.creatorSlug}_${entry.catalogSeriesSlug || entry.seriesSlug}`;
}
function seriesQueueFor(entry, entries) {
  return entries
    .filter(e => e.creatorSlug === entry.creatorSlug &&
      (e.catalogSeriesSlug || e.seriesSlug) ===
        (entry.catalogSeriesSlug || entry.seriesSlug))
    .sort(compareEpisodeOrder);
}
function seriesPreviewMeta(entry, queue) {
  const first = queue[0];
  const seriesArt = seriesArtUrl(entry.catalogSeriesSlug || entry.seriesSlug);
  const seasons = new Set(queue.map(e => e.season || 1)).size;
  const years = queue.map(e => String(e.publishedAt || "").slice(0, 4))
    .filter(y => /^\d{4}$/.test(y)).sort();
  return {
    id: cinefySeriesId(entry),
    type: "series",
    name: entry.seriesName || first.meta.name,
    // Capa do card/meta da série: arte temática da série quando
    // mapeada (identifica a série), senão arte do CANAL (banner,
    // senão avatar), sem info de episódio — thumbnail do 1º
    // episódio diz "Episódios 1 a 9" e confunde. Sem nenhuma arte,
    // fallback p/ thumbnail atual. Episódios mantêm thumbnail.
    poster: seriesArt || entry.creatorBackground || entry.creatorPoster || first.meta.poster,
    posterShape: seriesArt ? "poster"
      : (entry.creatorBackground || !entry.creatorPoster ? "landscape" : "square"),
    background: seriesArt || entry.creatorBackground || entry.creatorPoster ||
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
// Séries p/ manifesto dinâmico: usa cache; se vazio, monta o catálogo
// com teto de tempo p/ não travar a instalação do add-on.
async function cinefySeriesForManifest(env, fetchImpl) {
  const cached = cinefyCacheGet("vods:all");
  if (cached?.series?.length || cached?.channels?.length) {
    return { series: cached.series || [], channels: cached.channels || [] };
  }
  if (!cinefyConfigured(env)) return { series: [], channels: [] };
  try {
    await Promise.race([
      getCinefyCatalog(env, fetchImpl),
      new Promise(resolve => setTimeout(resolve, 8000))
    ]);
  } catch { /* manifesto sai só com cinefy_vods */ }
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
// canal "Cinefy - <canal>"): o cliente ignora videos[]/fila em tipo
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
function enrichMetaWithQueue(entry, entries, forceSeries = false) {
  const queue = seriesQueueFor(entry, entries);
  if (queue.length < 2) {
    return forceSeries ? { ...entry.meta, type: "series" } : entry.meta;
  }
  return {
    ...seriesPreviewMeta(entry, queue),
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

async function getCinefyMeta(kind, id, env, fetchImpl, requestedType = "") {
  const session = await ensureCinefySession(env, fetchImpl);
  if (!cinefyHasAuth(session)) return null;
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
    if (hit) return enrichMetaWithQueue(hit, cached.entries, true);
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
    if (hit) return enrichMetaWithQueue(hit, cached.entries, forceSeries);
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

async function fetchManifestWithCinefy(url, env, fetchImpl) {
  const response = await fetchStaticAsset(url, env, fetchImpl);
  try {
    const manifest = await response.clone().json();
    manifest.version = "1.10.0";
    manifest.idPrefixes = Array.from(
      new Set([...(manifest.idPrefixes || []), "cinefy_", "cinefy_video_",
        "cinefy_serie_"])
    );
    const { series, channels } = await cinefySeriesForManifest(env, fetchImpl);
    const extra = [
      { name: "search", isRequired: false },
      { name: "skip", isRequired: false }
    ];
    // Tipo por canal assinado: "Cinefy - <canal>" na lista de Tipo.
    // Dentro de cada type: "Todos" primeiro e todas as séries
    // detectadas (sem mínimo; fillers/especiais incluídos).
    // Sem canal em cache, genérico.
    const cinefyCatalogs = [];
    for (const channel of channels) {
      cinefyCatalogs.push({ type: channel.type,
        id: `cinefy_${channel.slug}_todos`, name: "Todos", extra });
      for (const item of (channel.series || [])) { // todas, sem teto
        cinefyCatalogs.push({ type: channel.type,
          id: `cinefy_${channel.slug}_serie_${item.slug}`,
          name: item.name, extra });
      }
      // Sem catálogo "Outros" de agrupamento: cada série detectada,
      // inclusive de 1 vídeo, já entrou acima como catálogo próprio.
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
      ...(channels.length ? channels.map(c => c.type) : ["Cinefy"])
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
// .../cinefy_coringa_serie_naruto.json (toda série, sem mínimo).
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
    return { extras: match[3] || "", seriesSlug: "", channelSlug: "", kind: "" };
  }
  if ((m = id.match(/^cinefy_(.+)_todos$/))) {
    return { extras: match[3] || "", seriesSlug: "", channelSlug: m[1], kind: "todos" };
  }
  if ((m = id.match(/^cinefy_(.+)_serie_(.+)$/))) {
    return { extras: match[3] || "", seriesSlug: m[2], channelSlug: m[1], kind: "serie" };
  }
  if ((m = id.match(/^cinefy_(.+)_outros$/))) {
    return { extras: match[3] || "", seriesSlug: "outros", channelSlug: m[1], kind: "outros" };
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

export async function handleRequest(request, env = {}, fetchImpl = fetch) {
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
      return await fetchManifestWithCinefy(url, env, fetchImpl);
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
    const skip = Number(extras.get("skip") ?? url.searchParams.get("skip")) || 0;
    try {
      const body = await getCinefyCatalog(env, fetchImpl, search, skip,
        cinefyCatalogRoute.seriesSlug.toLowerCase(),
        cinefyCatalogRoute.channelSlug.toLowerCase(),
        cinefyCatalogRoute.kind);
      return jsonResponse(body, 200, { "Cache-Control": "no-store, max-age=0" });
    } catch (error) {
      console.error("Cinefy catalog failed:", error.message);
      return jsonResponse({ metas: [] }, 200, { "Cache-Control": "no-store, max-age=0" });
    }
  }

  const cinefyMetaRoute = parseCinefyItemRoute(url.pathname, "meta");
  if (cinefyMetaRoute) {
    try {
      const meta = await getCinefyMeta(cinefyMetaRoute.kind, cinefyMetaRoute.id,
        env, fetchImpl, cinefyMetaRoute.type);
      if (!meta) {
        return jsonResponse({ error: "Cinefy not configured" }, 404, {
          "Cache-Control": "no-store, max-age=0"
        });
      }
      return jsonResponse({ meta }, 200, { "Cache-Control": "no-store, max-age=0" });
    } catch (error) {
      console.error("Cinefy meta failed:", error.message);
      return jsonResponse({ error: "Cinefy is temporarily unavailable" }, 502, {
        "Cache-Control": "no-store, max-age=0"
      });
    }
  }

  const cinefyStreamRoute = parseCinefyItemRoute(url.pathname, "stream");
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
  fetch(request, env) {
    return handleRequest(request, env);
  }
};
