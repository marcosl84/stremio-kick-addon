const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");

const SLUGS = [
  "baianotv", "gaules", "casimito", "alanzoka", "nobru", "coringa",
  "fpsn1", "flowgames", "neymarjr", "ronaldinho", "xqc", "adinross",
  "amouranth", "trainwreckstv", "westcol", "elmariana", "rivers_gg",
  "ibai", "rubius", "auronplay"
];

function writeJson(relativePath, value) {
  const filePath = path.join(DIST, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2));
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; Stremio-Kick-Static/1.0)",
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
      Referer: "https://kick.com/",
      Origin: "https://kick.com"
    },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function getChannel(slug) {
  const payload = await fetchJson(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`);
  const channel = payload?.data || payload;
  const livestream = channel?.livestream;
  if (!livestream || !channel?.playback_url) return null;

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
    slug,
    name,
    title,
    viewers,
    category,
    poster: thumbnail || avatar,
    avatar,
    playbackUrl: channel.playback_url
  };
}

async function getChannels(slugs) {
  return Promise.all(slugs.map(async slug => {
    try {
      return await getChannel(slug);
    } catch (error) {
      console.error(`Skip ${slug}: ${error.message}`);
      return null;
    }
  }));
}

async function main() {
  fs.rmSync(DIST, { force: true, recursive: true });
  fs.mkdirSync(DIST, { recursive: true });

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  manifest.version = "1.3.0";
  manifest.description = "Canais ao vivo da Kick.com, atualizado automaticamente";
  manifest.types = ["live"];
  manifest.idPrefixes = ["kick_"];
  manifest.resources = ["catalog", "meta", "stream"];
  manifest.catalogs = [{
    type: "live",
    id: "kick_live",
    name: "Kick - Ao Vivo",
    extra: [{ name: "search", isRequired: false }]
  }];
  manifest.behaviorHints = {
    configurable: false,
    configurationRequired: false
  };
  writeJson("manifest.json", manifest);

  const metas = [];
  const channels = await getChannels(SLUGS);
  for (const channel of channels) {
    if (!channel) continue;

      const id = `kick_${channel.slug}`;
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
      writeJson(`stream/live/${id}.json`, {
        streams: [{
          url: channel.playbackUrl,
          name: "Kick",
          title: `${channel.category || "Ao vivo"} · ${channel.viewers.toLocaleString("pt-BR")} espectadores`,
          behaviorHints: { bingeGroup: "kick-live" }
        }]
      });
  }

  writeJson("catalog/live/kick_live.json", { metas });
  writeJson("404.json", { error: "Not found" });
  console.log(`Generated ${metas.length} live channels in dist/`);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
