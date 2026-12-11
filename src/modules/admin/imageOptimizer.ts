import sharp from "sharp";

export const OPTIMIZED_MAX_DIMENSION = 1600;
export const OPTIMIZED_WEBP_QUALITY = 84;

export interface OptimizedImageResult {
  buffer: Buffer;
  contentType: "image/webp";
  width?: number;
  height?: number;
}

/**
 * Optimizes static raster images (JPEG/PNG/WebP/AVIF) to WebP:
 * - Max 1600x1600 preserving aspect ratio, never upscaling
 * - Auto-rotates based on EXIF orientation
 * - Preserves alpha transparency for PNG/WebP
 * - Skips animated GIFs so sprite animations remain intact
 */
export async function optimizeImageToWebp(
  inputBuffer: Buffer,
  contentType: string
): Promise<OptimizedImageResult | null> {
  const mime = contentType.toLowerCase().split(";")[0].trim();
  if (mime === "image/gif") {
    return null;
  }

  const pipeline = sharp(inputBuffer, { failOn: "none" })
    .rotate()
    .resize(OPTIMIZED_MAX_DIMENSION, OPTIMIZED_MAX_DIMENSION, {
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({
      quality: OPTIMIZED_WEBP_QUALITY,
      alphaQuality: 90,
      effort: 4,
    });

  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
  return {
    buffer: data,
    contentType: "image/webp",
    width: info.width,
    height: info.height,
  };
}
