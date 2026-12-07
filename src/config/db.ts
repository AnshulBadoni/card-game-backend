import dns from "node:dns";
import mongoose from "mongoose";
import { env } from "./env.js";

export async function connectDatabase(): Promise<void> {
  if (env.mongoUri.startsWith("mongodb+srv://")) {
    dns.setServers(["8.8.8.8", "1.1.1.1"]);
  }
  await mongoose.connect(env.mongoUri);
  console.log(`[db] Connected to MongoDB at ${env.mongoUri}`);
}
