import cors from "cors";
import express from "express";
import mongoose from "mongoose";
import { connectDatabase } from "./config/db.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { createRateLimiter, securityHeaders } from "./middleware/rateLimit.js";
import { adminRouter } from "./modules/admin/admin.routes.js";
import { authRouter } from "./modules/auth/auth.routes.js";
import { battlesRouter } from "./modules/battles/battles.routes.js";
import { pvpRouter } from "./modules/pvp/pvp.routes.js";
import { rankedRouter } from "./modules/ranked/ranked.routes.js";
import { tournamentsRouter } from "./modules/tournaments/tournaments.routes.js";
import { clubsRouter } from "./modules/clubs/clubs.routes.js";
import { draftEventsRouter } from "./modules/draft-events/draftEvents.routes.js";
import { collectionGoalsRouter } from "./modules/collection-goals/collectionGoals.routes.js";
import { analyticsRouter } from "./modules/analytics/analytics.routes.js";
import { botsRouter } from "./modules/bots/bots.routes.js";
import { cardsRouter } from "./modules/cards/cards.routes.js";
import { decksRouter } from "./modules/decks/decks.routes.js";
import { dailyContractsRouter } from "./modules/daily-contracts/dailyContracts.routes.js";
import { dialogueRouter } from "./modules/dialogue/dialogue.routes.js";
import { economyRouter } from "./modules/economy/economy.routes.js";
import { inventoryRouter } from "./modules/inventory/inventory.routes.js";
import { inboxRouter } from "./modules/inbox/inbox.routes.js";
import { marketplaceRouter } from "./modules/marketplace/marketplace.routes.js";
import { exchangeRouter } from "./modules/exchange/exchange.routes.js";
import { storiesRouter } from "./modules/stories/stories.routes.js";
import { streetSiegeRouter } from "./modules/street-siege/streetSiege.routes.js";
import { gangRouter } from "./modules/gang/gang.routes.js";
import { progressionRouter } from "./modules/progression/progression.routes.js";
import { seasonsRouter } from "./modules/seasons/seasons.routes.js";
import { usersRouter } from "./modules/users/users.routes.js";
import { mediaRouter } from "./modules/admin/media.routes.js";
import { rewriteBackblazeMedia } from "./modules/admin/media-url.js";

export function createApp() {
  const app = express();

  const corsOptions = {
    origin: true,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "x-media-kind",
      "x-file-name",
      "x-content-type",
      "x-file-content-type",
      "x-tpdb-token",
    ],
  };

  app.use(securityHeaders);
  app.use(cors(corsOptions));
  app.use((req, res, next) => {
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });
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

  app.get("/", (_req, res) => {
    res.json({ ok: true, service: "card-club-backend" });
  });

  app.get("/api/health", (_req, res) => {
    const dbConnected = mongoose.connection.readyState === 1;
    res.status(dbConnected ? 200 : 503).json({
      ok: dbConnected,
      service: "card-club-backend",
      dbConnected,
    });
  });

  const authLimiter = createRateLimiter({
    windowMs: 10 * 60_000,
    max: 40,
    message: "Too many authentication attempts. Please wait a few minutes.",
  });
  const apiLimiter = createRateLimiter({
    windowMs: 60_000,
    max: 240,
    message: "Rate limit exceeded. Slow down slightly.",
  });
  app.use("/api", apiLimiter);

  // Ensure MongoDB is connected in serverless environments (e.g. Vercel)
  app.use(async (_req, _res, next) => {
    try {
      await connectDatabase();
      next();
    } catch (err) {
      next(err);
    }
  });

  app.use("/api/media", mediaRouter);
  app.use("/api/auth", authLimiter, authRouter);
  app.use("/api/users", usersRouter);
  app.use("/api/economy", economyRouter);
  app.use("/api/inbox", inboxRouter);
  app.use("/api/cards", cardsRouter);
  app.use("/api/decks", decksRouter);
  app.use("/api/inventory", inventoryRouter);
  app.use("/api/marketplace", marketplaceRouter);
  app.use("/api/exchange", exchangeRouter);
  app.use("/api/bots", botsRouter);
  app.use("/api/battles", battlesRouter);
  app.use("/api/pvp", pvpRouter);
  app.use("/api/ranked", rankedRouter);
  app.use("/api/tournaments", tournamentsRouter);
  app.use("/api/clubs", clubsRouter);
  app.use("/api/draft-events", draftEventsRouter);
  app.use("/api/collection-goals", collectionGoalsRouter);
  app.use("/api/analytics", analyticsRouter);
  app.use("/api/stories", storiesRouter);
  app.use("/api/street-siege", streetSiegeRouter);
  app.use("/api/gang", gangRouter);
  app.use("/api/progression", progressionRouter);
  app.use("/api/seasons", seasonsRouter);
  app.use("/api/dialogue", dialogueRouter);
  app.use("/api/daily-contracts", dailyContractsRouter);
  app.use("/api/admin", adminRouter);

  app.use(errorHandler);
  return app;
}

const app = createApp();
export default app;
