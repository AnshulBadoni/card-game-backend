import cors from "cors";
import express from "express";
import { env } from "./config/env.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { adminRouter } from "./modules/admin/admin.routes.js";
import { authRouter } from "./modules/auth/auth.routes.js";
import { battlesRouter } from "./modules/battles/battles.routes.js";
import { botsRouter } from "./modules/bots/bots.routes.js";
import { cardsRouter } from "./modules/cards/cards.routes.js";
import { dailyContractsRouter } from "./modules/daily-contracts/dailyContracts.routes.js";
import { dialogueRouter } from "./modules/dialogue/dialogue.routes.js";
import { economyRouter } from "./modules/economy/economy.routes.js";
import { inventoryRouter } from "./modules/inventory/inventory.routes.js";
import { inboxRouter } from "./modules/inbox/inbox.routes.js";
import { marketplaceRouter } from "./modules/marketplace/marketplace.routes.js";
import { storiesRouter } from "./modules/stories/stories.routes.js";
import { seasonsRouter } from "./modules/seasons/seasons.routes.js";
import { usersRouter } from "./modules/users/users.routes.js";
import { mediaRouter } from "./modules/admin/media.routes.js";
import { rewriteBackblazeMedia } from "./modules/admin/media-url.js";

export function createApp() {
  const app = express();

  app.use(
    cors({
      origin: true,
      credentials: true,
    })
  );
  app.use(express.json({ limit: "2mb" }));

  // Rewrite stored private B2 download URLs into short-lived, signed game-media proxy URLs.
  app.use((req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      const forwardedProto = req.header("x-forwarded-proto")?.split(",")[0]?.trim();
      const forwardedHost = req.header("x-forwarded-host")?.split(",")[0]?.trim();
      const protocol = forwardedProto || req.protocol;
      const host = forwardedHost || req.get("host") || "localhost";
      return originalJson(rewriteBackblazeMedia(body, `${protocol}://${host}`));
    }) as typeof res.json;
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, service: "card-club-backend" });
  });

  app.use("/api/media", mediaRouter);
  app.use("/api/auth", authRouter);
  app.use("/api/users", usersRouter);
  app.use("/api/economy", economyRouter);
  app.use("/api/inbox", inboxRouter);
  app.use("/api/cards", cardsRouter);
  app.use("/api/inventory", inventoryRouter);
  app.use("/api/marketplace", marketplaceRouter);
  app.use("/api/bots", botsRouter);
  app.use("/api/battles", battlesRouter);
  app.use("/api/stories", storiesRouter);
  app.use("/api/seasons", seasonsRouter);
  app.use("/api/dialogue", dialogueRouter);
  app.use("/api/daily-contracts", dailyContractsRouter);
  app.use("/api/admin", adminRouter);

  app.use(errorHandler);
  return app;
}
