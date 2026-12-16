const DEFAULT_STATIC_BASE = "https://marcosl84.github.io/stremio-kick-addon";
const KICK_API_BASE = "https://kick.com/api/v2/channels";
const KICK_HEADERS = {
  Accept: "application/json, text/plain, */*",
  "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
  Origin: "https://kick.com",
  Referer: "https://kick.com/",
  "User-Agent": "Mozilla/5.0 (compatible; Stremio-Kick-Addon/1.4)"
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
    return jsonResponse({ status: "ok", addon: "Stremio Kick Add-on" }, 200, {
      "Cache-Control": "no-store"
    });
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
