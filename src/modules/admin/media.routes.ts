import { Router } from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";
import { authorizeBackblazeDownload } from "./backblaze.service.js";
import { verifyMediaSignature } from "./media-url.js";

const router = Router();

router.get("/*", async (req, res, next) => {
  try {
    const rawParam = (req.params as Record<string, unknown>)[0];
    const encodedPath = String(rawParam ?? req.path.replace(/^\/+/, ""));
    const key = encodedPath.split("/").map((part) => decodeURIComponent(part)).join("/");
    if (!verifyMediaSignature(key, req.query.expires, req.query.sig)) throw new AppError("Media link is invalid or expired", 403);

    const auth = await authorizeBackblazeDownload();
    const bucketName = env.b2BucketName;
    if (!bucketName) throw new AppError("B2_BUCKET_NAME is not configured", 503);
    const encodedKey = key.split("/").map(encodeURIComponent).join("/");
    const downloadUrl = `${auth.downloadUrl}/file/${encodeURIComponent(bucketName)}/${encodedKey}`;
    const headers: Record<string, string> = { Authorization: auth.authorizationToken };
    const range = req.header("range");
    if (range) headers.Range = range;

    const upstream = await fetch(downloadUrl, { headers });
    if (!upstream.ok && upstream.status !== 206) {
      const detail = await upstream.text().catch(() => "");
      throw new AppError(`Backblaze media download failed (${upstream.status}) ${detail.slice(0, 160)}`, upstream.status === 404 ? 404 : 502);
    }
    res.status(upstream.status);
    for (const header of ["content-type", "content-length", "content-range", "accept-ranges", "last-modified", "etag"]) {
      const value = upstream.headers.get(header);
      if (value) res.setHeader(header, value);
    }
    res.setHeader("Cache-Control", "private, max-age=21600, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (!res.hasHeader("Content-Disposition")) res.setHeader("Content-Disposition", "inline");
    if (!upstream.body) return res.end();
    await pipeline(Readable.fromWeb(upstream.body as never), res);
  } catch (error) {
    if (res.headersSent) return res.destroy(error as Error);
    next(error);
  }
});

export const mediaRouter = router;
