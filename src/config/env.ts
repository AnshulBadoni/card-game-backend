import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

dotenv.config();
if (!process.env.TPDB_API_KEY && !process.env.MONGODB_URI) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  dotenv.config({ path: path.resolve(__dirname, "../../.env") });
}

export const env = {
  port: Number(process.env.PORT ?? 4000),
  mongoUri: process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017/card_club",
  jwtSecret: process.env.JWT_SECRET ?? "card_club_dev_secret",
  corsOrigin: process.env.CORS_ORIGIN ?? "http://127.0.0.1:5174",
  dailyResetTimezone: process.env.DAILY_RESET_TIMEZONE ?? "Asia/Kolkata",
  dailyBonusGold: Number(process.env.DAILY_BONUS_GOLD ?? 100),
  dailyBonusExp: Number(process.env.DAILY_BONUS_EXP ?? 50),
  b2ApplicationKeyId: process.env.B2_APPLICATION_KEY_ID ?? "",
  b2ApplicationKey: process.env.B2_APPLICATION_KEY ?? "",
  b2BucketId: process.env.B2_BUCKET_ID ?? "",
  b2BucketName: process.env.B2_BUCKET_NAME ?? "",
  b2PublicBaseUrl: process.env.B2_PUBLIC_BASE_URL ?? "",
  mediaCdnUrl: (process.env.MEDIA_CDN_URL ?? "https://adult-card-media.anshulbadoni359.workers.dev").replace(/\/+$/, ""),
  mediaPurgeSecret: process.env.MEDIA_PURGE_SECRET ?? "",
  tpdbApiKey: process.env.TPDB_API_KEY ?? process.env.TPDB_TOKEN ?? "",
};
