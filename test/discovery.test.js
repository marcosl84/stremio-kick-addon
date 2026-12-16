const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  getKickLiveChannels,
  getTwitchLiveChannels,
  normalizeTwitchStream
} = require("../tools/generate-static-addon");
const { isPortugueseLanguage } = require("../src/kickApi");

test("Kick discovery keeps Portuguese channels found beyond the first five pages", async () => {
  const requestedPages = new Set();
  const fetchMock = async input => {
    const url = new URL(String(input));
    if (url.pathname === "/stream/livestreams/en") {
      const page = Number(url.searchParams.get("page"));
      requestedPages.add(page);
      const data = page === 12 ? [{
        language: "Portuguese",
        slug: "kick12",
        session_title: "Live",
        viewer_count: 25,
        channel: {
          slug: "kick12",
          playback_url: "https://cdn.example/kick12.m3u8",
          user: { username: "kick12" }
        }
      }] : [];
      return Response.json({ data });
    }

    if (url.pathname.endsWith("/livestream")) {
      return Response.json({ data: null });
    }
    return Response.json({ data: { livestream: null } });
  };

  const channels = await getKickLiveChannels(fetchMock);

  assert.equal(requestedPages.size, 30);
  assert.ok(channels.some(channel => channel.slug === "kick12"));
});

test("Twitch discovery deduplicates tag results and excludes non-Portuguese streams", async () => {
  let playbackLookups = 0;
  const fetchMock = async (input, options) => {
    const query = JSON.parse(options.body).query;
    if (query.includes("streams(first:30")) {
      return Response.json({
        data: {
          streams: {
            edges: [
              { node: {
                language: "PT",
                title: "Live brasileira",
                viewersCount: 123,
                broadcaster: {
                  login: "canalbr",
                  displayName: "Canal BR",
                  profileImageURL: "https://img.example/canalbr.jpg"
                },
                game: { name: "Just Chatting" }
              } },
              { node: {
                language: "EN",
                broadcaster: { login: "englishchannel" }
              } }
            ]
          }
        }
      });
    }
    if (query.includes("user(login:$login)")) {
      return Response.json({ data: { user: null } });
    }
    if (query.includes("streamPlaybackAccessToken")) {
      playbackLookups += 1;
      return Response.json({
        data: {
          streamPlaybackAccessToken: {
            value: "token",
            signature: "signature"
          }
        }
      });
    }
    throw new Error(`Unexpected Twitch query: ${query}`);
  };

  const channels = await getTwitchLiveChannels(fetchMock);

  assert.equal(channels.length, 1);
  assert.equal(channels[0].slug, "canalbr");
  assert.equal(playbackLookups, 1);
});

test("Portuguese channel detection accepts Kick language labels", () => {
  assert.equal(isPortugueseLanguage("Portuguese"), true);
  assert.equal(isPortugueseLanguage("pt-BR"), true);
  assert.equal(isPortugueseLanguage("English"), false);
  assert.equal(isPortugueseLanguage(""), false);
});

test("Twitch stream normalization rejects other languages", () => {
  assert.equal(normalizeTwitchStream({
    language: "EN",
    broadcaster: { login: "englishchannel" }
  }), null);
});
