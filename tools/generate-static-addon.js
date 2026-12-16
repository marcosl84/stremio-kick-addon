const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");

const KICK_SLUGS_BR = [
  "baianotv", "gaules", "casimito", "alanzoka", "nobru", "coringa",
  "fpsn1", "flowgames", "neymarjr", "ronaldinho"
];

const TWITCH_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
const TWITCH_HEADERS = {
  "Client-ID": TWITCH_CLIENT_ID,
  "Content-Type": "application/json"
};

const TWITCH_SLUGS_BR = [
  "alanzoka", "gaules", "cellbit", "loud_coringa", "casimito",
  "calango", "twitch", "patife", "limit", "zerobadass",
  "liminhag0d", "bagi", "baiano", "coringa", "paulinholokobr",
  "felps", "loud_mavi", "loud_voltan", "ttv_loud", "nobru"
];

const KICK_DISCOVERY_PAGES = 30;
const TWITCH_DISCOVERY_TAGS = ["pt", "portuguese", "br", "brasil", "brazil"];
const DISCOVERY_CONCURRENCY = 8;
const HLS_CONCURRENCY = 12;

function cleanSlug(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
}

function normalizeSearch(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function writeJson(relativePath, value) {
  const filePath = path.join(DIST, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2));
}

async function fetchJson(url, options = {}, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    ...options,
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; Stremio-Static/1.0)",
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
      ...options.headers
    },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(limit, items.length);

  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await fn(items[index], index);
    }
  }));

  return results;
}

async function getKickChannel(slug, fetchImpl = fetch) {
  let signedPlaybackUrl = "";
  try {
    const livePayload = await fetchJson(
      `https://kick.com/api/v2/channels/${encodeURIComponent(slug)}/livestream`,
      {},
      fetchImpl
    );
    signedPlaybackUrl = livePayload?.data?.playback_url ||
      livePayload?.playback_url ||
      "";
  } catch (error) {
    console.error(`Kick livestream fallback ${slug}: ${error.message}`);
  }

  const payload = await fetchJson(
    `https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`,
    {},
    fetchImpl
  );
  const channel = payload?.data || payload;
  const livestream = channel?.livestream;
  const playbackUrl = signedPlaybackUrl || channel?.playback_url;
  if (!livestream || !playbackUrl) return null;

  const user = channel.user || {};
  const avatar = user.profile_pic || user.profilepic || "";
  const name = user.username || channel.slug || channel.name || slug;
  const title = livestream.session_title || "Ao vivo";
  const viewers = livestream.viewer_count || 0;
  const category = livestream.categories?.[0]?.name || "";
  const liveThumbnail = livestream.thumbnail;
  const thumbnail = typeof liveThumbnail === "string"
    ? liveThumbnail
    : liveThumbnail?.url || liveThumbnail?.src || "";

  return {
    platform: "kick",
    slug,
    name,
    title,
    viewers,
    category,
    poster: thumbnail || avatar,
    avatar,
    playbackUrl
  };
}

async function resolveKickSignedPlayback(channel, fetchImpl = fetch) {
  try {
    const livePayload = await fetchJson(
      `https://kick.com/api/v2/channels/${encodeURIComponent(channel.slug)}/livestream`,
      {},
      fetchImpl
    );
    const signedPlaybackUrl = livePayload?.data?.playback_url ||
      livePayload?.playback_url ||
      "";
    if (signedPlaybackUrl) return { ...channel, playbackUrl: signedPlaybackUrl };
  } catch (error) {
    console.error(`Kick signed playback ${channel.slug}: ${error.message}`);
  }
  return channel;
}

function isPortuguese(value) {
  const language = String(value || "").toLowerCase();
  return language.includes("portugu") ||
    language.includes("pt-br") ||
    language === "pt";
}

async function getKickLiveChannels(fetchImpl = fetch) {
  const channels = new Map();
  const pages = await mapWithConcurrency(
    Array.from({ length: KICK_DISCOVERY_PAGES }, (_, index) => index + 1),
    DISCOVERY_CONCURRENCY,
    async page => {
      try {
        const payload = await fetchJson(
          `https://kick.com/stream/livestreams/en?page=${page}&limit=24&sort=desc`,
          {},
          fetchImpl
        );
        const items = payload?.data || payload?.livestreams || payload;
        return Array.isArray(items) ? items : [];
      } catch (error) {
        console.error(`Skip Kick page ${page}: ${error.message}`);
        return [];
      }
    }
  );

  for (const items of pages) {
    for (const item of items) {
      if (!isPortuguese(item.language)) continue;
      const channel = item.channel || {};
      const slug = cleanSlug(channel.slug || channel.user?.username || item.slug);
      if (!slug || !channel.playback_url) continue;

      channels.set(slug, {
        platform: "kick",
        slug,
        name: channel.user?.username || channel.name || slug,
        title: item.session_title || "Ao vivo",
        viewers: item.viewer_count || item.viewers || 0,
        category: item.category?.name || item.categories?.[0]?.name || "",
        poster: item.thumbnail?.src || channel.banner || channel.user?.profile_pic || "",
        avatar: channel.user?.profile_pic || channel.user?.profilepic || "",
        playbackUrl: channel.playback_url
      });
    }
  }

  const fixed = await mapWithConcurrency(KICK_SLUGS_BR, DISCOVERY_CONCURRENCY, async slug => {
    try {
      return await getKickChannel(slug, fetchImpl);
    } catch (error) {
      console.error(`Skip Kick ${slug}: ${error.message}`);
      return null;
    }
  });

  for (const channel of fixed) {
    if (channel) channels.set(channel.slug, channel);
  }

  const resolved = await mapWithConcurrency(
    [...channels.values()],
    DISCOVERY_CONCURRENCY,
    channel => resolveKickSignedPlayback(channel, fetchImpl)
  );
  return resolved.sort((a, b) => b.viewers - a.viewers);
}

function normalizeTwitchStream(stream) {
  const channel = stream?.broadcaster;
  const login = cleanSlug(channel?.login);
  if (!login || String(stream?.language || "").toUpperCase() !== "PT") return null;

  return {
    platform: "twitch",
    slug: login,
    name: channel.displayName || login,
    title: stream.title || "Ao vivo",
    viewers: Number(stream.viewersCount || 0),
    category: stream.game?.name || "",
    poster: channel.profileImageURL || "",
    avatar: channel.profileImageURL || ""
  };
}

async function getTwitchPlayback(login, fetchImpl = fetch) {
  const payload = await fetchJson("https://gql.twitch.tv/gql", {
    method: "POST",
    headers: TWITCH_HEADERS,
    body: JSON.stringify({
      query: "query($login:String!){streamPlaybackAccessToken(channelName:$login,params:{platform:\"web\",playerBackend:\"mediaplayer\",playerType:\"site\"}){value signature}}",
      variables: { login }
    })
  }, fetchImpl);
  const token = payload?.data?.streamPlaybackAccessToken;
  if (!token) return null;

  const params = new URLSearchParams({
    allow_source: "true",
    allow_audio_only: "true",
    fast_bread: "true",
    player_backend: "mediaplayer",
    supported_codecs: "avc1",
    sig: token.signature,
    token: token.value
  });
  return `https://usher.ttvnw.net/api/channel/hls/${encodeURIComponent(login)}.m3u8?${params}`;
}

async function getTwitchLiveChannels(fetchImpl = fetch) {
  const candidates = new Map();
  const discovered = await mapWithConcurrency(
    TWITCH_DISCOVERY_TAGS,
    DISCOVERY_CONCURRENCY,
    async tag => {
      const query = `query{streams(first:30,options:{sort:VIEWER_COUNT,freeformTags:["${tag}"]}){edges{node{language title viewersCount broadcaster{login displayName profileImageURL(width:300)} game{name}}}}}`;
      try {
        const payload = await fetchJson("https://gql.twitch.tv/gql", {
          method: "POST",
          headers: TWITCH_HEADERS,
          body: JSON.stringify({ query })
        }, fetchImpl);
        if (payload?.errors?.length) throw new Error(payload.errors[0].message);
        return (payload?.data?.streams?.edges || [])
          .map(edge => normalizeTwitchStream(edge.node))
          .filter(Boolean);
      } catch (error) {
        console.error(`Twitch discovery tag ${tag}: ${error.message}`);
        return [];
      }
    }
  );

  for (const channel of discovered.flat()) {
    candidates.set(channel.slug, channel);
  }

  const missingPinned = TWITCH_SLUGS_BR.filter(login => !candidates.has(login));
  const pinned = await mapWithConcurrency(missingPinned, DISCOVERY_CONCURRENCY, async login => {
    try {
      const payload = await fetchJson("https://gql.twitch.tv/gql", {
        method: "POST",
        headers: TWITCH_HEADERS,
        body: JSON.stringify({
          query: "query($login:String!){user(login:$login){displayName login profileImageURL(width:300) stream{title viewersCount game{name}}}}",
          variables: { login }
        })
      }, fetchImpl);
      const channel = payload?.data?.user;
      const stream = channel?.stream;
      if (!channel || !stream) return null;

      return {
        platform: "twitch",
        slug: login,
        name: channel.displayName || login,
        title: stream.title || "Ao vivo",
        viewers: stream.viewersCount || 0,
        category: stream.game?.name || "",
        poster: channel.profileImageURL || "",
        avatar: channel.profileImageURL || ""
      };
    } catch (error) {
      console.error(`Skip Twitch ${login}: ${error.message}`);
      return null;
    }
  });

  for (const channel of pinned) {
    if (channel) candidates.set(channel.slug, channel);
  }

  const channels = await mapWithConcurrency(
    [...candidates.values()],
    DISCOVERY_CONCURRENCY,
    async channel => {
      try {
        const playbackUrl = await getTwitchPlayback(channel.slug, fetchImpl);
        return playbackUrl ? { ...channel, playbackUrl } : null;
      } catch (error) {
        console.error(`Skip Twitch playback ${channel.slug}: ${error.message}`);
        return null;
      }
    }
  );

  return channels.filter(Boolean).sort((a, b) => b.viewers - a.viewers);
}

function parseHlsVariants(body, playbackUrl) {
    const lines = body.replace(/\r/g, "").split("\n");
    const variants = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line.startsWith("#EXT-X-STREAM-INF")) continue;

      let uriIndex = i + 1;
      while (uriIndex < lines.length && !lines[uriIndex].trim()) uriIndex++;
      const uri = String(lines[uriIndex] || "").trim();
      if (!uri || uri.startsWith("#")) continue;

      const resolutionMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i);
      const frameMatch = line.match(/FRAME-RATE=([0-9.]+)/i);
      const bandwidthMatch = line.match(/BANDWIDTH=(\d+)/i);
      if (!resolutionMatch) continue;

      const width = Number(resolutionMatch[1]);
      const height = Number(resolutionMatch[2]);
      const frameRate = frameMatch ? Math.round(Number(frameMatch[1])) : 0;
      const bandwidth = bandwidthMatch ? Number(bandwidthMatch[1]) : 0;

      let label;
      if (height >= 2160) label = "4K";
      else if (height >= 1440) label = "1440p";
      else if (height >= 1080) label = "1080p";
      else if (height >= 720) label = "720p";
      else if (height >= 480) label = "480p";
      else if (height >= 360) label = "360p";
      else if (height >= 240) label = "240p";
      else label = `${height}p`;

      const variantUrl = new URL(uri, playbackUrl).toString();
      variants.push({
        label,
        height,
        width,
        frameRate,
        bandwidth,
        url: variantUrl
      });
      i = uriIndex;
    }

    return variants
      .filter((variant, index, all) =>
        all.findIndex(item =>
          item.label === variant.label &&
          item.frameRate === variant.frameRate
        ) === index
      )
      .sort((a, b) => b.height - a.height || b.frameRate - a.frameRate);
}

async function resolveHlsVariants(playbackUrl) {
  if (!playbackUrl) return [];

  try {
    const response = await fetch(playbackUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; Stremio-Static/1.0)",
        "Accept": "*/*"
      },
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) return [];
    return parseHlsVariants(await response.text(), playbackUrl);
  } catch (error) {
    console.error(`HLS variants unavailable: ${error.message}`);
    return [];
  }
}

async function writeChannel(channels) {
  const metas = [];
  const variants = await mapWithConcurrency(
    channels,
    HLS_CONCURRENCY,
    channel => resolveHlsVariants(channel.playbackUrl)
  );

  for (const [index, channel] of channels.entries()) {
    const id = `${channel.platform}_${channel.slug}`;
    let description = `${channel.title}\n${channel.viewers.toLocaleString("pt-BR")} espectadores`;
    if (channel.category) description += ` · ${channel.category}`;

    metas.push({
      id,
      type: "live",
      name: channel.name,
      poster: channel.poster,
      posterShape: "landscape",
      logo: channel.avatar,
      background: channel.poster,
      description
    });

    writeJson(`meta/live/${id}.json`, {
      meta: {
        id,
        type: "live",
        name: channel.name,
        poster: channel.poster,
        posterShape: "landscape",
        logo: channel.avatar,
        background: channel.poster,
        description
      }
    });
    const platformName = channel.platform === "twitch" ? "Twitch" : "Kick";
    const title = `${channel.category || "Ao vivo"} · ${channel.viewers.toLocaleString("pt-BR")} espectadores`;
    const streams = [];

    streams.push({
      url: channel.playbackUrl,
      name: `${platformName} - Automático`,
      title,
      behaviorHints: { bingeGroup: `${channel.platform}-live` }
    });

    for (const variant of variants[index]) {
      const frameLabel = variant.frameRate ? ` ${variant.frameRate}fps` : "";
      streams.push({
        url: variant.url,
        name: `${platformName} - ${variant.label}${frameLabel}`,
        title,
        behaviorHints: { bingeGroup: `${channel.platform}-live-${variant.height}` }
      });
    }

    writeJson(`stream/live/${id}.json`, { streams });
  }
  return metas;
}

async function main() {
  fs.rmSync(DIST, { force: true, recursive: true });
  fs.mkdirSync(DIST, { recursive: true });

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  manifest.version = "1.4.0";
  manifest.description = "Canais ao vivo brasileiros da Twitch e Kick, atualizados automaticamente";
  manifest.types = ["live"];
  manifest.idPrefixes = ["kick_", "twitch_"];
  manifest.resources = ["catalog", "meta", "stream"];
  manifest.catalogs = [
    {
      type: "live",
      id: "twitch_live",
      name: "Twitch - BR",
      extra: [{ name: "search", isRequired: false }]
    },
    {
      type: "live",
      id: "kick_live",
      name: "Kick - BR",
      extra: [{ name: "search", isRequired: false }]
    }
  ];
  manifest.behaviorHints = {
    configurable: false,
    configurationRequired: false
  };
  writeJson("manifest.json", manifest);

  const [kickChannels, twitchChannels] = await Promise.all([
    getKickLiveChannels(),
    getTwitchLiveChannels().catch(error => {
      console.error(`Twitch unavailable: ${error.message}`);
      return [];
    })
  ]);

  const kickMetas = await writeChannel(kickChannels);
  const twitchMetas = await writeChannel(twitchChannels);
  writeJson("catalog/live/kick_live.json", { metas: kickMetas });
  writeJson("catalog/live/twitch_live.json", { metas: twitchMetas });

  const allChannels = [...kickChannels, ...twitchChannels];
  const terms = new Set();
  for (const channel of allChannels) {
    terms.add(normalizeSearch(channel.slug));
    terms.add(normalizeSearch(channel.name));
    for (const word of normalizeSearch(channel.name).split(/\s+/)) {
      if (word.length >= 3) terms.add(word);
    }
  }

  for (const platform of ["kick", "twitch"]) {
    const platformChannels = allChannels.filter(channel => channel.platform === platform);
    for (const term of terms) {
      if (!term) continue;
      const matches = platformChannels.filter(channel =>
        normalizeSearch(channel.slug).includes(term) ||
        normalizeSearch(channel.name).includes(term)
      );
      if (matches.length === 0) continue;
      const safeTerm = encodeURIComponent(term).replace(/%/g, "_");
      const catalogMetas = matches.map(channel => ({
        id: `${channel.platform}_${channel.slug}`,
        type: "live",
        name: channel.name,
        poster: channel.poster,
        posterShape: "landscape",
        logo: channel.avatar,
        background: channel.poster,
        description: `${channel.title}\n${channel.viewers.toLocaleString("pt-BR")} espectadores`
      }));
      writeJson(`catalog/live/${platform}_live/search=${safeTerm}.json`, {
        metas: catalogMetas
      });
    }
  }

  writeJson("404.json", { error: "Not found" });
  console.log(`Generated ${kickMetas.length} Kick and ${twitchMetas.length} Twitch BR live channels`);
}

if (require.main === module) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = {
  getKickLiveChannels,
  getTwitchLiveChannels,
  normalizeTwitchStream,
  parseHlsVariants
};
