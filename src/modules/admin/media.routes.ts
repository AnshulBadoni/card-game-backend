import { Router } from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";
import { authorizeBackblazeDownload } from "./backblaze.service.js";
import { verifyMediaSignature } from "./media-url.js";

const router = Router();

interface CachedMediaEntry {
  body: Buffer;
  contentType: string;
  etag?: string;
  lastModified?: string;
}

const MAX_CACHE_BYTES = 80 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 5 * 1024 * 1024;
const mediaCache = new Map<string, CachedMediaEntry>();
let mediaCacheBytes = 0;

function getCachedMedia(key: string): CachedMediaEntry | undefined {
  const hit = mediaCache.get(key);
  if (!hit) return undefined;
  mediaCache.delete(key);
  mediaCache.set(key, hit);
  return hit;
}

function setCachedMedia(key: string, entry: CachedMediaEntry): void {
  if (entry.body.byteLength > MAX_SINGLE_FILE_BYTES) return;
  const existing = mediaCache.get(key);
  if (existing) {
    mediaCacheBytes -= existing.body.byteLength;
    mediaCache.delete(key);
  }
  while (mediaCacheBytes + entry.body.byteLength > MAX_CACHE_BYTES && mediaCache.size > 0) {
    const oldestKey = mediaCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = mediaCache.get(oldestKey);
    if (oldest) mediaCacheBytes -= oldest.body.byteLength;
    mediaCache.delete(oldestKey);
  }
  mediaCache.set(key, entry);
  mediaCacheBytes += entry.body.byteLength;
}

router.get("/*", async (req, res, next) => {
  try {
    const rawParam = (req.params as Record<string, unknown>)[0];
    const encodedPath = String(rawParam ?? req.path.replace(/^\/+/, ""));
    const key = encodedPath.split("/").map((part) => decodeURIComponent(part)).join("/");
    if (!verifyMediaSignature(key, req.query.expires, req.query.sig)) throw new AppError("Media link is invalid or expired", 403);

    const range = req.header("range");
    if (!range) {
      const cached = getCachedMedia(key);
      if (cached) {
        res.status(200);
        res.setHeader("Content-Type", cached.contentType);
        res.setHeader("Content-Length", String(cached.body.byteLength));
        if (cached.etag) res.setHeader("ETag", cached.etag);
        if (cached.lastModified) res.setHeader("Last-Modified", cached.lastModified);
        res.setHeader("Cache-Control", "private, max-age=21600, immutable");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Disposition", "inline");
        return res.send(cached.body);
      }
    }

    const auth = await authorizeBackblazeDownload();
    const bucketName = env.b2BucketName;
    if (!bucketName) throw new AppError("B2_BUCKET_NAME is not configured", 503);
    const encodedKey = key.split("/").map(encodeURIComponent).join("/");
    const downloadUrl = `${auth.downloadUrl}/file/${encodeURIComponent(bucketName)}/${encodedKey}`;
    const headers: Record<string, string> = { Authorization: auth.authorizationToken };
    if (range) headers.Range = range;

    const upstream = await fetch(downloadUrl, { headers });
    if (!upstream.ok && upstream.status !== 206) {
      const detail = await upstream.text().catch(() => "");
      throw new AppError(`Backblaze media download failed (${upstream.status}) ${detail.slice(0, 160)}`, upstream.status === 404 ? 404 : 502);
    }

    const contentType = upstream.headers.get("content-type") ?? "application/octet-stream";
    const contentLength = Number(upstream.headers.get("content-length") ?? "0");
    const etag = upstream.headers.get("etag") ?? undefined;
    const lastModified = upstream.headers.get("last-modified") ?? undefined;

    if (!range && upstream.status === 200 && contentLength > 0 && contentLength <= MAX_SINGLE_FILE_BYTES) {
      const buf = Buffer.from(await upstream.arrayBuffer());
      setCachedMedia(key, { body: buf, contentType, etag, lastModified });
      res.status(200);
      res.setHeader("Content-Type", contentType);
      res.setHeader("Content-Length", String(buf.byteLength));
      if (etag) res.setHeader("ETag", etag);
      if (lastModified) res.setHeader("Last-Modified", lastModified);
      res.setHeader("Cache-Control", "private, max-age=21600, immutable");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Disposition", "inline");
      return res.send(buf);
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
