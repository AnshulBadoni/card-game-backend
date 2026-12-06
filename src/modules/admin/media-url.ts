import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.js";

const MEDIA_PREFIX = "adult-card-club/";
const MEDIA_URL_TTL_SECONDS = 6 * 60 * 60;

function sign(key: string, expires: number): string {
  return createHmac("sha256", env.jwtSecret).update(`${key}:${expires}`).digest("hex");
}

export function createMediaProxyUrl(key: string, origin: string, now = Math.floor(Date.now() / 1000)): string {
  const expires = now + MEDIA_URL_TTL_SECONDS;
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  return `${origin.replace(/\/$/, "")}/api/media/${encodedKey}?expires=${expires}&sig=${sign(key, expires)}`;
}

export function verifyMediaSignature(key: string, expiresValue: unknown, signatureValue: unknown): boolean {
  const expires = Number(expiresValue);
  const signature = String(signatureValue ?? "");
  if (!Number.isSafeInteger(expires) || expires < Math.floor(Date.now() / 1000) || expires > Math.floor(Date.now() / 1000) + MEDIA_URL_TTL_SECONDS + 60) return false;
  if (!key.startsWith(MEDIA_PREFIX) || signature.length !== 64) return false;
  const expected = Buffer.from(sign(key, expires), "hex");
  const supplied = Buffer.from(signature, "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function extractBackblazeObjectKey(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (!parsed.hostname.endsWith("backblazeb2.com")) return null;
    const marker = "/file/";
    const markerIndex = parsed.pathname.indexOf(marker);
    if (markerIndex < 0) return null;
    const rest = parsed.pathname.slice(markerIndex + marker.length);
    const firstSlash = rest.indexOf("/");
    if (firstSlash < 0) return null;
    const encodedKey = rest.slice(firstSlash + 1);
    const key = encodedKey.split("/").map((part) => decodeURIComponent(part)).join("/");
    return key.startsWith(MEDIA_PREFIX) ? key : null;
  } catch {
    return null;
  }
}

function extractExistingProxyKey(value: string): string | null {
  try {
    const parsed = new URL(value);
    const marker = "/api/media/";
    const index = parsed.pathname.indexOf(marker);
    if (index < 0) return null;
    const encoded = parsed.pathname.slice(index + marker.length);
    const key = encoded.split("/").map((part) => decodeURIComponent(part)).join("/");
    return key.startsWith(MEDIA_PREFIX) ? key : null;
  } catch {
    return null;
  }
}

export function rewriteBackblazeMedia<T>(value: T, origin: string): T {
  if (typeof value === "string") {
    const key = extractBackblazeObjectKey(value) ?? extractExistingProxyKey(value);
    return (key ? createMediaProxyUrl(key, origin) : value) as T;
  }
  if (Array.isArray(value)) return value.map((item) => rewriteBackblazeMedia(item, origin)) as T;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) output[key] = rewriteBackblazeMedia(item, origin);
    return output as T;
  }
  return value;
}
