import dns from "node:dns";
import mongoose from "mongoose";
import { env } from "./env.js";

let connectPromise: Promise<void> | null = null;

export async function connectDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 1) return;
  if (connectPromise) return connectPromise;

  if (env.mongoUri.startsWith("mongodb+srv://")) {
    dns.setServers(["8.8.8.8", "1.1.1.1"]);
  }
  connectPromise = mongoose
    .connect(env.mongoUri)
    .then(() => {
      console.log(`[db] Connected to MongoDB at ${env.mongoUri}`);
    })
    .catch((err) => {
      connectPromise = null;
      throw err;
    });
  return connectPromise;
}
