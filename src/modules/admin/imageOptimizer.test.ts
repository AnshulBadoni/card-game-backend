import { describe, it } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { optimizeImageToWebp } from "./imageOptimizer.js";

describe("Sharp image optimization pipeline", () => {
  it("resizes oversized images to max 1600x1600 preserving aspect ratio and outputs WebP with alpha", async () => {
    const bigPng = await sharp({
      create: {
        width: 2400,
        height: 1200,
        channels: 4,
        background: { r: 255, g: 0, b: 128, alpha: 0.5 },
      },
    })
      .png()
      .toBuffer();

    const result = await optimizeImageToWebp(bigPng, "image/png");
    assert.ok(result);
    assert.equal(result.contentType, "image/webp");
    assert.equal(result.width, 1600);
    assert.equal(result.height, 800);

    const meta = await sharp(result.buffer).metadata();
    assert.equal(meta.format, "webp");
    assert.equal(meta.hasAlpha, true);
  });

  it("never upscales images smaller than 1600x1600", async () => {
    const smallPng = await sharp({
      create: {
        width: 400,
        height: 600,
        channels: 3,
        background: { r: 10, g: 20, b: 30 },
      },
    })
      .png()
      .toBuffer();

    const result = await optimizeImageToWebp(smallPng, "image/png");
    assert.ok(result);
    assert.equal(result.width, 400);
    assert.equal(result.height, 600);
  });

  it("skips animated GIFs so sprite animations remain intact", async () => {
    const res = await optimizeImageToWebp(Buffer.from("GIF89a"), "image/gif");
    assert.equal(res, null);
  });
});
