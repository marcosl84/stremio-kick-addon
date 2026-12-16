const { test } = require("node:test");
const assert = require("node:assert/strict");
const workerModule = import("../worker/index.mjs");

test("Kick stream requests fetch a fresh signed URL and expose available qualities", async () => {
  const { handleRequest } = await workerModule;
  const calls = [];
  const fetchMock = async (input) => {
    const url = String(input);
    calls.push(url);

    if (url.endsWith("/freshstream/livestream")) {
      return Response.json({
        data: { playback_url: "https://origin.live-video.net/master.m3u8?token=fresh" }
      });
    }
    if (url.endsWith("/freshstream")) {
      return Response.json({
        data: {
          user: { username: "freshstream" },
          livestream: {
            session_title: "Live test",
            viewer_count: 1234,
            categories: [{ name: "Just Chatting" }]
          }
        }
      });
    }
    if (url.includes("master.m3u8")) {
      return new Response([
        "#EXTM3U",
        "#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,FRAME-RATE=60",
        "1080.m3u8",
        "#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,FRAME-RATE=30",
        "720.m3u8"
      ].join("\n"));
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const response = await handleRequest(
    new Request("https://addon.example/stream/live/kick_freshstream.json"),
    {},
    fetchMock
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store, max-age=0");
  assert.equal(body.streams.length, 3);
  assert.equal(body.streams[0].url, "https://origin.live-video.net/master.m3u8?token=fresh");
  assert.equal(body.streams[1].name, "Kick - 1080p 60fps");
  assert.equal(body.streams[2].url, "https://origin.live-video.net/720.m3u8");
  assert.equal(calls.length, 3);
});

test("offline Kick channels return an empty stream list without caching it", async () => {
  const { handleRequest } = await workerModule;
  const fetchMock = async (input) => {
    const url = String(input);
    if (url.endsWith("/offline/livestream")) return Response.json({ data: null });
    if (url.endsWith("/offline")) return Response.json({ data: { livestream: null } });
    throw new Error(`Unexpected request: ${url}`);
  };

  const response = await handleRequest(
    new Request("https://addon.example/stream/live/kick_offline.json"),
    {},
    fetchMock
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store, max-age=0");
  assert.deepEqual(await response.json(), { streams: [] });
});

test("Kick playback URLs outside the approved media host are never returned", async () => {
  const { handleRequest } = await workerModule;
  const fetchMock = async (input) => {
    const url = String(input);
    if (url.endsWith("/unsafe/livestream")) {
      return Response.json({
        data: { playback_url: "https://example.invalid/collect.m3u8" }
      });
    }
    if (url.endsWith("/unsafe")) {
      return Response.json({
        data: { livestream: { session_title: "Live" } }
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const response = await handleRequest(
    new Request("https://addon.example/stream/live/kick_unsafe.json"),
    {},
    fetchMock
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { streams: [] });
});

test("catalog requests are forwarded to GitHub Pages with their search path", async () => {
  const { handleRequest } = await workerModule;
  let requestedUrl = "";
  let upstreamCacheControl = "";
  const fetchMock = async (input, options) => {
    requestedUrl = String(input);
    upstreamCacheControl = options.headers["Cache-Control"];
    return Response.json({ metas: [] }, {
      headers: { "Cache-Control": "max-age=600" }
    });
  };

  const response = await handleRequest(
    new Request("https://addon.example/catalog/live/kick_live/search=brkk.json"),
    { GITHUB_PAGES_BASE: "https://pages.example/addon" },
    fetchMock
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  assert.match(
    requestedUrl,
    /^https:\/\/pages\.example\/addon\/catalog\/live\/kick_live\/search=brkk\.json\?_refresh=\d+$/
  );
  assert.equal(upstreamCacheControl, "no-cache");
  assert.equal(response.headers.get("Cache-Control"), "no-store, max-age=0");
});
