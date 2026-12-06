import { connectDatabase } from "../src/config/db.js";
import { seedDatabase } from "./seedData.js";

async function run() {
  await connectDatabase();
  await seedDatabase();
  process.exit(0);
}

run().catch((err) => {
  console.error("[seed] Failed:", err);
  process.exit(1);
});
