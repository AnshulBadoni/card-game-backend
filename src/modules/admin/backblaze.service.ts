import { createHash, randomUUID } from "node:crypto";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";
import { buildCdnMediaUrl, extractBackblazeObjectKey } from "./media-url.js";
import { optimizeImageToWebp } from "./imageOptimizer.js";
import { MediaAssetModel } from "./mediaAsset.model.js";

const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MIME_BY_KIND: Record<string, string[]> = {
  image: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"],
  audio: ["audio/mpeg", "audio/mp4", "audio/wav", "audio/x-wav", "audio/ogg", "audio/webm", "audio/aac"],
  video: ["video/mp4", "video/webm", "video/quicktime", "video/ogg"],
};

export type B2Auth = { apiUrl: string; downloadUrl: string; authorizationToken: string };
let authCache: { value: B2Auth; expiresAt: number } | null = null;

function required(value: string, name: string): string {
  if (!value) throw new AppError(`${name} is not configured on the backend`, 503);
  return value;
}

export async function authorizeBackblazeDownload(): Promise<B2Auth> {
  if (authCache && authCache.expiresAt > Date.now() + 60_000) return authCache.value;
  const keyId = required(env.b2ApplicationKeyId, "B2_APPLICATION_KEY_ID");
  const applicationKey = required(env.b2ApplicationKey, "B2_APPLICATION_KEY");
  const response = await fetch("https://api.backblazeb2.com/b2api/v2/b2_authorize_account", {
    headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${applicationKey}`).toString("base64")}` },
  });
  if (!response.ok) throw new Error(`Backblaze authorization failed (${response.status})`);
  const data = await response.json() as B2Auth;
  authCache = { value: data, expiresAt: Date.now() + 23 * 60 * 60 * 1000 };
  return data;
}

function inferMime(contentType: string, originalName: string): string {
  if (contentType && contentType !== "application/octet-stream") return contentType.toLowerCase();
  const ext = originalName.toLowerCase().split(".").pop() ?? "";
  const byExtension: Record<string, string> = {
    jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif",
    mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", aac: "audio/aac",
    mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  };
  return byExtension[ext] ?? contentType.toLowerCase();
}

function safeFileName(original: string): string {
  const base = original.split(/[\\/]/).pop() || "upload";
  const cleaned = base.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(-100);
  return cleaned || "upload";
}

function stripExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

async function uploadBufferToB2(
  auth: B2Auth,
  bucketId: string,
  fileName: string,
  buffer: Buffer,
  contentType: string
): Promise<{ fileId: string; fileName: string; contentLength: number; contentType: string }> {
  const uploadInfoResponse = await fetch(`${auth.apiUrl}/b2api/v2/b2_get_upload_url`, {
    method: "POST",
    headers: { Authorization: auth.authorizationToken, "Content-Type": "application/json" },
    body: JSON.stringify({ bucketId }),
  });
  if (!uploadInfoResponse.ok) {
    throw new Error(`Could not obtain Backblaze upload URL (${uploadInfoResponse.status})`);
  }
  const uploadInfo = (await uploadInfoResponse.json()) as {
    uploadUrl: string;
    authorizationToken: string;
  };
  const sha1 = createHash("sha1").update(buffer).digest("hex");
  const uploaded = await fetch(uploadInfo.uploadUrl, {
    method: "POST",
    headers: {
      Authorization: uploadInfo.authorizationToken,
      "X-Bz-File-Name": encodeURIComponent(fileName),
      "Content-Type": contentType,
      "X-Bz-Content-Sha1": sha1,
    },
    body: new Uint8Array(buffer),
  });
  if (!uploaded.ok) {
    const detail = await uploaded.text().catch(() => "");
    throw new Error(`Backblaze upload failed (${uploaded.status}) ${detail.slice(0, 300)}`);
  }
  return (await uploaded.json()) as {
    fileId: string;
    fileName: string;
    contentLength: number;
    contentType: string;
  };
}

function buildCanonicalB2Url(auth: B2Auth, bucketName: string, objectKey: string): string {
  const encodedPath = objectKey.split("/").map(encodeURIComponent).join("/");
  return `${auth.downloadUrl}/file/${encodeURIComponent(bucketName)}/${encodedPath}`;
}

export async function uploadMediaToBackblaze(input: { buffer: Buffer; originalName: string; contentType: string; kind: string }) {
  const { buffer, kind } = input;
  const contentType = inferMime(input.contentType, input.originalName);
  if (!MIME_BY_KIND[kind]) throw new AppError("Unsupported media category", 400);
  if (!MIME_BY_KIND[kind].includes(contentType)) throw new AppError(`Unsupported ${kind} file type: ${contentType}`, 400);
  if (!buffer.length || buffer.length > MAX_FILE_BYTES) throw new AppError("File must be between 1 byte and 100 MB", 413);

  const auth = await authorizeBackblazeDownload();
  const bucketId = required(env.b2BucketId, "B2_BUCKET_ID");
  const bucketName = required(env.b2BucketName, "B2_BUCKET_NAME");
  const dateFolder = new Date().toISOString().slice(0, 10);
  const idPrefix = randomUUID();
  const cleanedName = safeFileName(input.originalName);

  if (kind === "image") {
    const optimized = await optimizeImageToWebp(buffer, contentType);
    if (optimized) {
      const originalKey = `adult-card-club/image/original/${dateFolder}/${idPrefix}-${cleanedName}`;
      const optimizedKey = `adult-card-club/image/optimized/${dateFolder}/${idPrefix}-${stripExtension(cleanedName)}.webp`;

      let originalRes: { fileId: string; fileName: string; contentLength: number; contentType: string } | null = null;
      let optimizedRes: { fileId: string; fileName: string; contentLength: number; contentType: string } | null = null;

      try {
        originalRes = await uploadBufferToB2(auth, bucketId, originalKey, buffer, contentType);
        optimizedRes = await uploadBufferToB2(
          auth,
          bucketId,
          optimizedKey,
          optimized.buffer,
          optimized.contentType
        );

        await MediaAssetModel.create({
          kind: "image",
          originalKey: originalRes.fileName,
          optimizedKey: optimizedRes.fileName,
          originalFileId: originalRes.fileId,
          optimizedFileId: optimizedRes.fileId,
          originalContentType: originalRes.contentType,
          optimizedContentType: optimizedRes.contentType,
          originalSize: originalRes.contentLength,
          optimizedSize: optimizedRes.contentLength,
          width: optimized.width,
          height: optimized.height,
        });
      } catch (err) {
        if (optimizedRes) {
          await deleteBackblazeFileVersion(optimizedRes.fileName, optimizedRes.fileId).catch(() => false);
        }
        if (originalRes) {
          await deleteBackblazeFileVersion(originalRes.fileName, originalRes.fileId).catch(() => false);
        }
        throw err;
      }

      return {
        url: buildCanonicalB2Url(auth, bucketName, optimizedRes.fileName),
        originalUrl: buildCanonicalB2Url(auth, bucketName, originalRes.fileName),
        key: optimizedRes.fileName,
        originalKey: originalRes.fileName,
        optimizedKey: optimizedRes.fileName,
        fileId: optimizedRes.fileId,
        fileName: optimizedRes.fileName,
        contentType: optimizedRes.contentType,
        size: optimizedRes.contentLength,
        originalSize: originalRes.contentLength,
        width: optimized.width,
        height: optimized.height,
        kind,
      };
    }
  }

  const fileName = `adult-card-club/${kind}/${dateFolder}/${idPrefix}-${cleanedName}`;
  const result = await uploadBufferToB2(auth, bucketId, fileName, buffer, contentType);
  const url = buildCanonicalB2Url(auth, bucketName, result.fileName);
  return {
    url,
    originalUrl: url,
    key: result.fileName,
    originalKey: result.fileName,
    optimizedKey: result.fileName,
    fileId: result.fileId,
    fileName: result.fileName,
    contentType: result.contentType,
    size: result.contentLength,
    kind,
  };
}

async function deleteSingleKeyFromBackblaze(key: string): Promise<boolean> {
  try {
    const auth = await authorizeBackblazeDownload();
    const bucketId = required(env.b2BucketId, "B2_BUCKET_ID");

    const listResp = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_file_names`, {
      method: "POST",
      headers: {
        Authorization: auth.authorizationToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        bucketId,
        startFileName: key,
        maxFileCount: 5,
        prefix: key,
      }),
    });
    if (!listResp.ok) return false;

    const listJson = (await listResp.json()) as {
      files?: Array<{ fileId: string; fileName: string; action?: string }>;
    };
    const matches = (listJson.files ?? []).filter(
      (f) => f.fileName === key && f.fileId && f.action !== "hide"
    );
    if (matches.length === 0) return false;

    let deleted = false;
    for (const file of matches) {
      const delResp = await fetch(`${auth.apiUrl}/b2api/v2/b2_delete_file_version`, {
        method: "POST",
        headers: {
          Authorization: auth.authorizationToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fileName: file.fileName,
          fileId: file.fileId,
        }),
      });
      if (delResp.ok) deleted = true;
    }
    if (deleted) await purgeCdnCache(key);
    return deleted;
  } catch (err) {
    console.warn("[b2] Failed to delete replaced media:", key, err);
    return false;
  }
}

export async function deleteMediaFromBackblazeByUrl(rawUrl: string): Promise<boolean> {
  const key = extractBackblazeObjectKey(rawUrl);
  if (!key) return false;

  const asset = await MediaAssetModel.findOne({
    $or: [{ optimizedKey: key }, { originalKey: key }],
  }).lean();

  if (!asset) {
    return deleteSingleKeyFromBackblaze(key);
  }

  const keysToDelete = Array.from(new Set([asset.optimizedKey, asset.originalKey].filter(Boolean)));
  let anyDeleted = false;
  for (const k of keysToDelete) {
    if (await deleteSingleKeyFromBackblaze(k)) {
      anyDeleted = true;
    }
  }
  await MediaAssetModel.deleteOne({ _id: asset._id }).catch(() => {});
  return anyDeleted;
}

export interface BackblazeFileEntry {
  fileId: string;
  fileName: string;
  contentType: string;
  contentLength: number;
  uploadTimestamp: number;
  mediaKind: "image" | "video" | "audio" | "other";
  url: string;
}

function inferMediaKind(contentType: string, fileName: string): "image" | "video" | "audio" | "other" {
  const mime = inferMime(contentType, fileName);
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "other";
}

export async function listBackblazeMedia(prefix = "adult-card-club/"): Promise<BackblazeFileEntry[]> {
  const auth = await authorizeBackblazeDownload();
  const bucketId = required(env.b2BucketId, "B2_BUCKET_ID");
  const bucketName = required(env.b2BucketName, "B2_BUCKET_NAME");

  const results: BackblazeFileEntry[] = [];
  let startFileName: string | undefined;

  for (let page = 0; page < 5; page += 1) {
    const resp = await fetch(`${auth.apiUrl}/b2api/v2/b2_list_file_names`, {
      method: "POST",
      headers: {
        Authorization: auth.authorizationToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        bucketId,
        maxFileCount: 1000,
        prefix,
        ...(startFileName ? { startFileName } : {}),
      }),
    });

    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      throw new AppError(`Backblaze list failed (${resp.status})${detail ? `: ${detail}` : ""}`, 502);
    }

    const data = (await resp.json()) as {
      files?: Array<{
        fileId?: string;
        fileName?: string;
        contentType?: string;
        contentLength?: number;
        uploadTimestamp?: number;
        action?: string;
      }>;
      nextFileName?: string | null;
    };

    for (const file of data.files ?? []) {
      if (!file.fileId || !file.fileName || file.action === "hide") continue;
      const encodedPath = file.fileName.split("/").map(encodeURIComponent).join("/");
      const url = `${auth.downloadUrl}/file/${encodeURIComponent(bucketName)}/${encodedPath}`;
      results.push({
        fileId: file.fileId,
        fileName: file.fileName,
        contentType: file.contentType || "application/octet-stream",
        contentLength: Number(file.contentLength ?? 0),
        uploadTimestamp: Number(file.uploadTimestamp ?? 0),
        mediaKind: inferMediaKind(file.contentType || "", file.fileName),
        url,
      });
    }

    if (!data.nextFileName) break;
    startFileName = data.nextFileName;
  }

  return results.sort((a, b) => b.uploadTimestamp - a.uploadTimestamp);
}

export async function deleteBackblazeFileVersion(fileName: string, fileId: string): Promise<boolean> {
  const auth = await authorizeBackblazeDownload();
  const resp = await fetch(`${auth.apiUrl}/b2api/v2/b2_delete_file_version`, {
    method: "POST",
    headers: {
      Authorization: auth.authorizationToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ fileName, fileId }),
  });
  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new AppError(`Backblaze delete failed (${resp.status})${detail ? `: ${detail}` : ""}`, 502);
  }
  await purgeCdnCache(fileName);
  return true;
}

export async function purgeCdnCache(key: string): Promise<void> {
  if (!env.mediaCdnUrl || !env.mediaPurgeSecret) return;
  try {
    const mediaUrl = buildCdnMediaUrl(key);
    await fetch(`${env.mediaCdnUrl}/purge`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.mediaPurgeSecret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ key, url: mediaUrl }),
    });
  } catch (err) {
    console.warn("[cdn] Failed to purge Worker cache for", key, err);
  }
}
