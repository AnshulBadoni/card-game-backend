import dns from "node:dns";
import mongoose from "mongoose";
import { env } from "../src/config/env.js";

const LOCAL_URI = "mongodb://127.0.0.1:27017/card_club";

async function main() {
  const atlasUri = env.mongoUri;
  if (!atlasUri.startsWith("mongodb+srv://")) {
    throw new Error(`Expected Atlas mongodb+srv URI in MONGODB_URI, got: ${atlasUri}`);
  }
  dns.setServers(["8.8.8.8", "1.1.1.1"]);

  console.log("[migrate] Connecting to local MongoDB...");
  const localConn = await mongoose.createConnection(LOCAL_URI).asPromise();
  console.log("[migrate] Connecting to MongoDB Atlas...");
  const atlasConn = await mongoose.createConnection(atlasUri).asPromise();

  const localDb = localConn.db!;
  const atlasDb = atlasConn.db!;

  const collections = await localDb.listCollections().toArray();
  console.log(`[migrate] Found ${collections.length} collections in local DB.`);

  for (const col of collections) {
    const name = col.name;
    if (name.startsWith("system.")) continue;
    const docs = await localDb.collection(name).find({}).toArray();
    if (docs.length === 0) {
      console.log(`  - ${name}: 0 docs (skipped)`);
      continue;
    }

    const ops = docs.map((doc) => ({
      replaceOne: {
        filter: { _id: doc._id },
        replacement: doc,
        upsert: true,
      },
    }));

    const res = await atlasDb.collection(name).bulkWrite(ops, { ordered: false });
    console.log(
      `  - ${name}: ${docs.length} docs (upserted: ${res.upsertedCount}, modified: ${res.modifiedCount}, matched: ${res.matchedCount})`
    );
  }

  await localConn.close();
  await atlasConn.close();
  console.log("[migrate] Migration to Atlas complete.");
  process.exit(0);
}

main().catch((err) => {
  console.error("[migrate] Migration failed:", err);
  process.exit(1);
});
