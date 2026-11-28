const test = require("node:test");
const assert = require("node:assert/strict");
const { parseHlsVariants } = require("../tools/generate-static-addon");

test("parses HLS variants and includes 4K, 1080p, and 720p", () => {
  const master = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:BANDWIDTH=30000000,RESOLUTION=3840x2160,FRAME-RATE=60.000",
    "4k.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1920x1080,FRAME-RATE=60.000",
    "1080.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1280x720,FRAME-RATE=60.000",
    "720.m3u8"
  ].join("\n");

  const variants = parseHlsVariants(master, "https://example.com/live/master.m3u8");

  assert.deepEqual(
    variants.map(({ label, height, frameRate }) => ({ label, height, frameRate })),
    [
      { label: "4K", height: 2160, frameRate: 60 },
      { label: "1080p", height: 1080, frameRate: 60 },
      { label: "720p", height: 720, frameRate: 60 }
    ]
  );
  assert.equal(variants[0].url, "https://example.com/live/4k.m3u8");
});
