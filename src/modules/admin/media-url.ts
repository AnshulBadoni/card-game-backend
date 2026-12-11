import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.js";

const MEDIA_PREFIX = "adult-card-club/";
const ALLOWED_OBJECT_PREFIXES = [
  "adult-card-club/",
  "cards/",
  "avatars/",
  "stories/",
  "seasons/",
  "bots/",
  "packs/",
  "gang/",
  "scenes/",
];
const MEDIA_URL_TTL_SECONDS = 6 * 60 * 60;

function sign(key: string, expires: number): string {
  return createHmac("sha256", env.jwtSecret).update(`${key}:${expires}`).digest("hex");
}

export function normalizeObjectKey(raw: string): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^\/+/, "");
  if (!trimmed || trimmed.includes("\\") || trimmed.includes("\0")) return null;

  const segments = trimmed.split("/");
  const decoded: string[] = [];
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return null;
    let part = seg;
    try {
      part = decodeURIComponent(seg);
    } catch {
      return null;
    }
    if (!part || part === "." || part === ".." || part.includes("/") || part.includes("\\") || part.includes("\0")) {
      return null;
    }
    decoded.push(part);
  }
  return decoded.join("/");
}

export function encodeObjectKey(key: string): string {
  return key
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

function isAllowedBareKey(key: string): boolean {
  return ALLOWED_OBJECT_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function createMediaProxyUrl(key: string, origin: string, now = Math.floor(Date.now() / 1000)): string {
  const expires = now + MEDIA_URL_TTL_SECONDS;
  const encodedKey = encodeObjectKey(key);
  return `${origin.replace(/\/$/, "")}/api/media/${encodedKey}?expires=${expires}&sig=${sign(key, expires)}`;
}

export function verifyMediaSignature(key: string, expiresValue: unknown, signatureValue: unknown): boolean {
  const expires = Number(expiresValue);
  const signature = String(signatureValue ?? "");
  if (
    !Number.isSafeInteger(expires) ||
    expires < Math.floor(Date.now() / 1000) ||
    expires > Math.floor(Date.now() / 1000) + MEDIA_URL_TTL_SECONDS + 60
  ) {
    return false;
  }
  const normalized = normalizeObjectKey(key);
  if (!normalized || !isAllowedBareKey(normalized) || signature.length !== 64) return false;
  const expected = Buffer.from(sign(normalized, expires), "hex");
  const supplied = Buffer.from(signature, "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function extractBackblazeObjectKey(value: string): string | null {
  if (!value || typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  // Bare object key (no scheme, not root-relative)
  if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) && !trimmed.startsWith("/")) {
    const normalized = normalizeObjectKey(trimmed.split("?")[0]);
    return normalized && isAllowedBareKey(normalized) ? normalized : null;
  }

  try {
    const parsed = new URL(trimmed);

    // 1. Backblaze native download URL: https://f003.backblazeb2.com/file/<bucket>/<key>
    if (parsed.hostname.endsWith("backblazeb2.com")) {
      const marker = "/file/";
      const markerIndex = parsed.pathname.indexOf(marker);
      if (markerIndex >= 0) {
        const rest = parsed.pathname.slice(markerIndex + marker.length);
        const firstSlash = rest.indexOf("/");
        if (firstSlash < 0) return null;
        return normalizeObjectKey(rest.slice(firstSlash + 1));
      }
      // S3-style: https://<bucket>.s3.<region>.backblazeb2.com/<key> or /<bucket>/<key>
      if (parsed.hostname.startsWith("s3.") || parsed.hostname.includes(".s3.")) {
        const pathNoSlash = parsed.pathname.replace(/^\/+/, "");
        if (env.b2BucketName && pathNoSlash.startsWith(`${env.b2BucketName}/`)) {
          return normalizeObjectKey(pathNoSlash.slice(env.b2BucketName.length + 1));
        }
        return normalizeObjectKey(pathNoSlash);
      }
      return null;
    }

    // 2. Cloudflare Worker CDN URL: https://<worker>/media/<key>
    const cdnHost = env.mediaCdnUrl ? new URL(env.mediaCdnUrl).hostname : "";
    if (
      (cdnHost && parsed.hostname === cdnHost) ||
      parsed.hostname.endsWith(".workers.dev")
    ) {
      if (parsed.pathname.startsWith("/media/")) {
        return normalizeObjectKey(parsed.pathname.slice("/media/".length));
      }
    }

    // 3. Legacy Express proxy URL: /api/media/<key>
    const proxyMarker = "/api/media/";
    const proxyIdx = parsed.pathname.indexOf(proxyMarker);
    if (proxyIdx >= 0) {
      const candidate = normalizeObjectKey(parsed.pathname.slice(proxyIdx + proxyMarker.length));
      return candidate && candidate.startsWith(MEDIA_PREFIX) ? candidate : candidate;
    }

    return null;
  } catch {
    return null;
  }
}

export function buildCdnMediaUrl(
  value: string | null | undefined,
  origin = "",
  cdnBase = env.mediaCdnUrl
): string {
  if (!value || typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";

  const key = extractBackblazeObjectKey(trimmed);
  if (!key) return trimmed;

  const cleanCdn = cdnBase.replace(/\/+$/, "");
  if (cleanCdn) {
    return `${cleanCdn}/media/${encodeObjectKey(key)}`;
  }
  return origin ? createMediaProxyUrl(key, origin) : trimmed;
}

export function rewriteBackblazeMedia<T>(value: T, origin: string): T {
  if (typeof value === "string") {
    return buildCdnMediaUrl(value, origin) as T;
  }
  if (Array.isArray(value)) return value.map((item) => rewriteBackblazeMedia(item, origin)) as T;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = rewriteBackblazeMedia(item, origin);
    }
    return output as T;
  }
  return value;
}
