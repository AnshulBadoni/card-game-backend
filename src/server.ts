import { createApp } from "./app.js";
import { connectDatabase } from "./config/db.js";
import { env } from "./config/env.js";
import { seedDatabase } from "../seed/seedData.js";
import { processSeasonStartNotifications } from "./modules/inbox/inbox.service.js";
import { ensureDefaultPacks } from "./modules/marketplace/pack.model.js";
import {
  migrateExistingInventories,
  processExpiredExchangeItems,
} from "./modules/exchange/exchange.service.js";

async function bootstrap() {
  await connectDatabase();
  await seedDatabase();
  await ensureDefaultPacks();
  await migrateExistingInventories().catch((err) =>
    console.error("[exchange] migration error:", err)
  );

  const app = createApp();
  // Promote scheduled seasons and fan out their launch gifts to all players.
  void processSeasonStartNotifications().catch((err) => console.error("[season] start notification error:", err));
  void processExpiredExchangeItems().catch((err) => console.error("[exchange] processor error:", err));
  setInterval(() => {
    void processSeasonStartNotifications().catch((err) => console.error("[season] start notification error:", err));
    void processExpiredExchangeItems().catch((err) => console.error("[exchange] processor error:", err));
  }, 30_000).unref();
  app.listen(env.port, "0.0.0.0", () => {
    console.log(`[server] Card Club API running on http://0.0.0.0:${env.port}`);
  });
}

bootstrap().catch((err) => {
  console.error("[server] Fatal startup error:", err);
  process.exit(1);
});
