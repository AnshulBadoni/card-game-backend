import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { AuthedRequest, requireAdmin, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { CardModel, formatCard } from "../cards/card.model.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { NotificationModel } from "../inbox/notification.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { IdempotencyRecordModel } from "../progression/progression.model.js";
import { sanitizeUser, UserModel } from "../users/user.model.js";
import { AuctionBidModel, CardAuctionModel } from "./cardAuction.model.js";
import { CardInstanceModel } from "./cardInstance.model.js";
import { CardMarketSnapshotModel, CardTransactionModel } from "./cardTransaction.model.js";
import { getEconomyConfig } from "./economyConfig.model.js";
import {
  assertInstanceEligible,
  assertUserCanTrade,
  computeCardMarketProfile,
  makeTxId,
  mintCardInstance,
  transferCardInstanceAtomically,
} from "./exchange.service.js";
import { LimitedCardReleaseModel } from "./limitedRelease.model.js";
import { MarketplaceListingModel } from "./marketplaceListing.model.js";

const router = Router();

/* ═══════════════════════════════════════════════════════════════
   1. PLAYER INSTANCES, PORTFOLIO & PLAYER SEARCH
   ═══════════════════════════════════════════════════════════════ */

router.get("/my-instances", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const instances = await CardInstanceModel.find({ ownerId: userId })
      .populate("cardId")
      .sort({ acquiredAt: -1 })
      .lean();

    const uniqueCardIds = Array.from(
      new Set(
        instances
          .map((i: any) => i.cardId?._id?.toString())
          .filter((id): id is string => Boolean(id))
      )
    );

    const profiles = await Promise.all(
      uniqueCardIds.map(async (cid) => [cid, await computeCardMarketProfile(cid)] as const)
    );
    const profileMap = new Map(profiles);

    let totalEstimatedValue = 0;
    let totalAcquisitionCost = 0;
    let limitedEditionsCount = 0;
    let listedCount = 0;
    let inAuctionCount = 0;

    const formatted = instances
      .filter((inst: any) => inst.cardId)
      .map((inst: any) => {
        const card = formatCard(inst.cardId);
        const market = profileMap.get(card.id);
        const estValue = market?.estimatedMarketValue ?? null;
        if (estValue != null) totalEstimatedValue += estValue;
        totalAcquisitionCost += inst.acquisitionCost ?? 0;
        if (inst.edition !== "Standard" || inst.releaseId) limitedEditionsCount++;
        if (inst.status === "listed") listedCount++;
        if (inst.status === "in_auction") inAuctionCount++;

        return {
          id: inst._id.toString(),
          instanceId: inst.instanceId,
          cardId: card.id,
          card: {
            ...card,
            portraitUrl: inst.editionArtworkUrl || card.portraitUrl,
          },
          rarity: inst.rarity,
          edition: inst.edition,
          serialNumber: inst.serialNumber ?? null,
          maxSupply: inst.maxSupply ?? null,
          cardLevel: inst.cardLevel ?? 1,
          stars: inst.stars ?? 1,
          acquisitionSource: inst.acquisitionSource,
          acquisitionCost: inst.acquisitionCost ?? 0,
          acquiredAt: inst.acquiredAt,
          tradable: inst.tradable,
          tradableInMarketplace: inst.tradableInMarketplace,
          tradableInAuction: inst.tradableInAuction,
          giftable: inst.giftable,
          status: inst.status,
          listingId: inst.listingId?.toString() ?? null,
          auctionId: inst.auctionId?.toString() ?? null,
          estimatedMarketValue: estValue,
          lastSalePrice: market?.lastSalePrice ?? null,
        };
      });

    res.json({
      instances: formatted,
      portfolio: {
        totalInstances: formatted.length,
        totalEstimatedValue,
        totalAcquisitionCost,
        limitedEditionsCount,
        listedCount,
        inAuctionCount,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get("/players/search", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const q = String(req.query.q ?? "").trim();
    if (q.length < 2) {
      res.json({ players: [] });
      return;
    }
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const users = await UserModel.find({
      _id: { $ne: req.auth!.userId },
      $or: [
        { username: { $regex: escaped, $options: "i" } },
        ...(mongoose.isValidObjectId(q) ? [{ _id: q }] : []),
      ],
    })
      .select("_id username level rating")
      .limit(15)
      .lean();

    res.json({
      players: users.map((u) => ({
        id: u._id.toString(),
        username: u.username,
        level: u.level ?? 1,
        rating: u.rating ?? 1000,
      })),
    });
  } catch (err) {
    next(err);
  }
});

/* ═══════════════════════════════════════════════════════════════
   2. PLAYER MARKETPLACE (FIXED-PRICE LISTINGS)
   ═══════════════════════════════════════════════════════════════ */

router.get("/listings", async (req, res, next) => {
  try {
    const q = String(req.query.q ?? "").trim().toLowerCase();
    const rarity = String(req.query.rarity ?? "").trim();
    const edition = String(req.query.edition ?? "").trim();
    const cardType = String(req.query.cardType ?? "").trim();
    const minPrice = Number(req.query.minPrice ?? 0) || 0;
    const maxPrice = Number(req.query.maxPrice ?? 0) || 0;
    const minLevel = Number(req.query.minLevel ?? 0) || 0;
    const sort = String(req.query.sort ?? "newest");
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const limit = Math.min(48, Math.max(1, Number(req.query.limit ?? 24) || 24));

    const filter: Record<string, unknown> = {
      status: "active",
      expiresAt: { $gt: new Date() },
    };
    if (rarity) filter.rarity = rarity;
    if (edition) filter.edition = edition;
    if (cardType) filter.cardType = cardType;
    if (minLevel > 0) filter.cardLevel = { $gte: minLevel };
    if (minPrice > 0 || maxPrice > 0) {
      filter.price = {
        ...(minPrice > 0 ? { $gte: minPrice } : {}),
        ...(maxPrice > 0 ? { $lte: maxPrice } : {}),
      };
    }

    const sortObj: Record<string, 1 | -1> =
      sort === "lowest_price"
        ? { price: 1 }
        : sort === "highest_price"
        ? { price: -1 }
        : { createdAt: -1 };

    const raw = await MarketplaceListingModel.find(filter)
      .populate("cardId")
      .populate("cardInstanceId")
      .sort(sortObj)
      .lean();

    const filtered = raw.filter((l: any) => {
      if (!l.cardId) return false;
      if (q && !String(l.cardId.name ?? "").toLowerCase().includes(q)) return false;
      return true;
    });

    const total = filtered.length;
    const sliced = filtered.slice((page - 1) * limit, page * limit);

    res.json({
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      listings: sliced.map((l: any) => {
        const card = formatCard(l.cardId);
        return {
          id: l._id.toString(),
          instanceId: l.instanceId,
          cardId: card.id,
          card: {
            ...card,
            portraitUrl: l.cardInstanceId?.editionArtworkUrl || card.portraitUrl,
          },
          sellerId: l.sellerId.toString(),
          sellerUsername: l.sellerUsername,
          price: l.price,
          rarity: l.rarity,
          edition: l.edition,
          serialNumber: l.cardInstanceId?.serialNumber ?? null,
          maxSupply: l.cardInstanceId?.maxSupply ?? null,
          cardLevel: l.cardLevel,
          stars: l.stars,
          expiresAt: l.expiresAt,
          createdAt: l.createdAt,
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

const createListingSchema = z.object({
  cardInstanceId: z.string().min(1),
  price: z.coerce.number().int().min(1),
  durationHours: z.coerce.number().int().min(1).max(336).default(48),
});

router.post(
  "/listings",
  requireAuth,
  validateBody(createListingSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const userId = req.auth!.userId;
      const { cardInstanceId, price, durationHours } = req.body as z.infer<
        typeof createListingSchema
      >;
      const cfg = await getEconomyConfig();
      if (!cfg.marketplaceEnabled) {
        throw new AppError("Player Marketplace is currently paused by administrators.", 403);
      }
      const { user } = await assertUserCanTrade(userId, cfg);
      if (price < cfg.minListingPrice || price > cfg.maxListingPrice) {
        throw new AppError(
          `Listing price must be between ${cfg.minListingPrice}G and ${cfg.maxListingPrice}G.`,
          400
        );
      }
      if (
        durationHours < cfg.minListingDurationHours ||
        durationHours > cfg.maxListingDurationHours
      ) {
        throw new AppError(
          `Listing duration must be between ${cfg.minListingDurationHours}h and ${cfg.maxListingDurationHours}h.`,
          400
        );
      }

      const activeCount = await MarketplaceListingModel.countDocuments({
        sellerId: userId,
        status: "active",
      });
      if (activeCount >= cfg.maxActiveListingsPerUser) {
        throw new AppError(
          `Maximum of ${cfg.maxActiveListingsPerUser} active listings reached.`,
          400
        );
      }

      const listing = await withOptionalTransaction(async (session) => {
        const inst = await CardInstanceModel.findOne({
          _id: cardInstanceId,
          ownerId: userId,
        }).session(session ?? null);
        if (!inst) throw new AppError("Card instance not found in your collection.", 404);
        assertInstanceEligible(inst, cfg, "marketplace");

        const card = await CardModel.findById(inst.cardId).session(session ?? null);
        if (!card) throw new AppError("Card definition not found.", 404);

        const expiresAt = new Date(Date.now() + durationHours * 3_600_000);
        const [created] = await MarketplaceListingModel.create(
          [
            {
              cardInstanceId: inst._id,
              instanceId: inst.instanceId,
              cardId: inst.cardId,
              sellerId: user._id,
              sellerUsername: user.username,
              price,
              rarity: inst.rarity,
              edition: inst.edition,
              cardLevel: inst.cardLevel,
              stars: inst.stars,
              cardType: card.cardType ?? "UNCLASSIFIED",
              status: "active",
              expiresAt,
            },
          ],
          session ? { session } : undefined
        );

        const locked = await CardInstanceModel.findOneAndUpdate(
          { _id: inst._id, ownerId: userId, status: "owned" },
          { $set: { status: "listed", listingId: created._id } },
          { new: true, session: session ?? undefined }
        );
        if (!locked) {
          throw new AppError("Card instance is no longer available to list.", 409);
        }
        return created;
      });

      res.status(201).json({ listingId: listing._id.toString() });
    } catch (err) {
      next(err);
    }
  }
);

const idempotencySchema = z.object({
  idempotencyKey: z.string().max(80).optional(),
});

router.post(
  "/listings/:id/buy",
  requireAuth,
  validateBody(idempotencySchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const buyerId = req.auth!.userId;
      const listingId = req.params.id;
      const { idempotencyKey } = req.body as z.infer<typeof idempotencySchema>;

      if (idempotencyKey) {
        const existing = await IdempotencyRecordModel.findOne({
          userId: buyerId,
          actionType: "exchange_buy",
          idempotencyKey,
        });
        if (existing?.responseJson) {
          res.json(existing.responseJson);
          return;
        }
      }

      const cfg = await getEconomyConfig();
      if (!cfg.marketplaceEnabled) {
        throw new AppError("Player Marketplace is currently paused.", 403);
      }
      await assertUserCanTrade(buyerId, cfg);

      const result = await withOptionalTransaction(async (session) => {
        const listing = await MarketplaceListingModel.findOneAndUpdate(
          {
            _id: listingId,
            status: "active",
            expiresAt: { $gt: new Date() },
            sellerId: { $ne: buyerId },
          },
          {
            $set: {
              status: "sold",
              buyerId: new mongoose.Types.ObjectId(buyerId),
              soldAt: new Date(),
            },
            $inc: { version: 1 },
          },
          { new: true, session: session ?? undefined }
        );
        if (!listing) {
          throw new AppError("Listing is unavailable, expired, or belongs to you.", 409);
        }

        const buyer = await UserModel.findOneAndUpdate(
          {
            _id: buyerId,
            $expr: {
              $gte: [
                { $subtract: ["$coins", { $ifNull: ["$reservedCoins", 0] }] },
                listing.price,
              ],
            },
          },
          { $inc: { coins: -listing.price } },
          { new: true, session: session ?? undefined }
        );
        if (!buyer) {
          throw new AppError("Insufficient available Gold (excluding auction reserves).", 400);
        }

        const fee = Math.round((listing.price * (cfg.marketplaceFeePct ?? 5)) / 100);
        const netSeller = Math.max(0, listing.price - fee);

        const seller = await UserModel.findByIdAndUpdate(
          listing.sellerId,
          { $inc: { coins: netSeller } },
          { new: true, session: session ?? undefined }
        );

        const transfer = await transferCardInstanceAtomically({
          cardInstanceId: listing.cardInstanceId,
          expectedStatus: "listed",
          fromUserId: listing.sellerId,
          toUserId: buyer._id,
          txType: "market_sale",
          goldAmount: listing.price,
          marketplaceFee: fee,
          netSellerAmount: netSeller,
          countsTowardMarketPrice: true,
          referenceId: listing._id.toString(),
          session,
        });

        const card = await CardModel.findById(listing.cardId).select("name").session(session ?? null);
        const cardName = card?.name ?? "Card";

        await EconomyTransactionModel.create(
          [
            {
              userId: buyer._id,
              type: "exchange_buy",
              amount: -listing.price,
              balanceAfter: buyer.coins,
              cardName,
              description: `Bought ${cardName} (${listing.instanceId}) from ${listing.sellerUsername}`,
              referenceId: transfer.txId,
            },
            ...(seller
              ? [
                  {
                    userId: seller._id,
                    type: "exchange_sell" as const,
                    amount: netSeller,
                    balanceAfter: seller.coins,
                    cardName,
                    description: `Sold ${cardName} (${listing.instanceId}) to ${buyer.username} (fee ${fee}G)`,
                    referenceId: transfer.txId,
                  },
                ]
              : []),
          ],
          session ? { session } : undefined
        );

        await NotificationModel.create(
          [
            {
              userId: listing.sellerId,
              kind: "system",
              title: "Card Sold on Marketplace!",
              message: `${buyer.username} purchased your ${cardName} (${listing.instanceId}) for ${listing.price}G. You received +${netSeller}G (${fee}G fee).`,
            },
          ],
          session ? { session } : undefined
        );

        const payload = {
          user: sanitizeUser(buyer),
          txId: transfer.txId,
          instanceId: listing.instanceId,
          pricePaid: listing.price,
          fee,
        };

        if (idempotencyKey) {
          await IdempotencyRecordModel.create(
            [
              {
                userId: buyer._id,
                actionType: "exchange_buy",
                idempotencyKey,
                responseJson: payload,
              },
            ],
            session ? { session } : undefined
          );
        }

        return payload;
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

router.post("/listings/:id/cancel", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    await withOptionalTransaction(async (session) => {
      const listing = await MarketplaceListingModel.findOneAndUpdate(
        { _id: req.params.id, sellerId: userId, status: "active" },
        { $set: { status: "cancelled", cancelledAt: new Date() }, $inc: { version: 1 } },
        { new: true, session: session ?? undefined }
      );
      if (!listing) throw new AppError("Active listing not found.", 404);

      await CardInstanceModel.updateOne(
        { _id: listing.cardInstanceId, ownerId: userId, status: "listed" },
        { $set: { status: "owned", listingId: null } },
        session ? { session } : undefined
      );
    });
    res.json({ cancelled: true });
  } catch (err) {
    next(err);
  }
});

/* ═══════════════════════════════════════════════════════════════
   3. CARD AUCTIONS
   ═══════════════════════════════════════════════════════════════ */

router.get("/auctions", async (req, res, next) => {
  try {
    const rarity = String(req.query.rarity ?? "").trim();
    const edition = String(req.query.edition ?? "").trim();
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const limit = Math.min(48, Math.max(1, Number(req.query.limit ?? 24) || 24));

    const filter: Record<string, unknown> = {
      status: "active",
      endsAt: { $gt: new Date() },
    };
    if (rarity) filter.rarity = rarity;
    if (edition) filter.edition = edition;

    const [total, rows] = await Promise.all([
      CardAuctionModel.countDocuments(filter),
      CardAuctionModel.find(filter)
        .populate("cardId")
        .populate("cardInstanceId")
        .sort({ endsAt: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);

    res.json({
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      auctions: rows
        .filter((a: any) => a.cardId)
        .map((a: any) => {
          const card = formatCard(a.cardId);
          return {
            id: a._id.toString(),
            instanceId: a.instanceId,
            cardId: card.id,
            card: {
              ...card,
              portraitUrl: a.cardInstanceId?.editionArtworkUrl || card.portraitUrl,
            },
            sellerId: a.sellerId.toString(),
            sellerUsername: a.sellerUsername,
            startingBid: a.startingBid,
            hasReserve: a.reservePrice != null,
            buyNowPrice: a.buyNowPrice ?? null,
            minBidIncrement: a.minBidIncrement,
            currentBid: a.currentBid,
            highestBidderId: a.highestBidderId?.toString() ?? null,
            highestBidderUsername: a.highestBidderUsername || null,
            bidCount: a.bidCount,
            uniqueBiddersCount: (a.uniqueBidderIds ?? []).length,
            rarity: a.rarity,
            edition: a.edition,
            serialNumber: a.cardInstanceId?.serialNumber ?? null,
            maxSupply: a.cardInstanceId?.maxSupply ?? null,
            cardLevel: a.cardLevel,
            stars: a.stars,
            endsAt: a.endsAt,
            createdAt: a.createdAt,
          };
        }),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/auctions/:id", async (req, res, next) => {
  try {
    const auction = await CardAuctionModel.findById(req.params.id)
      .populate("cardId")
      .populate("cardInstanceId")
      .lean();
    if (!auction || !(auction as any).cardId) {
      throw new AppError("Auction not found.", 404);
    }
    const bids = await AuctionBidModel.find({ auctionId: auction._id })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();
    const card = formatCard((auction as any).cardId);
    res.json({
      auction: {
        id: auction._id.toString(),
        instanceId: auction.instanceId,
        cardId: card.id,
        card: {
          ...card,
          portraitUrl: (auction as any).cardInstanceId?.editionArtworkUrl || card.portraitUrl,
        },
        sellerId: auction.sellerId.toString(),
        sellerUsername: auction.sellerUsername,
        startingBid: auction.startingBid,
        hasReserve: auction.reservePrice != null,
        reserveMet:
          auction.reservePrice == null || auction.currentBid >= auction.reservePrice,
        buyNowPrice: auction.buyNowPrice ?? null,
        minBidIncrement: auction.minBidIncrement,
        currentBid: auction.currentBid,
        highestBidderId: auction.highestBidderId?.toString() ?? null,
        highestBidderUsername: auction.highestBidderUsername || null,
        bidCount: auction.bidCount,
        uniqueBiddersCount: (auction.uniqueBidderIds ?? []).length,
        rarity: auction.rarity,
        edition: auction.edition,
        cardLevel: auction.cardLevel,
        stars: auction.stars,
        status: auction.status,
        endsAt: auction.endsAt,
      },
      bids: bids.map((b) => ({
        id: b._id.toString(),
        bidderUsername: b.bidderUsername,
        amount: b.amount,
        isBuyNow: b.isBuyNow,
        createdAt: b.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

const createAuctionSchema = z.object({
  cardInstanceId: z.string().min(1),
  startingBid: z.coerce.number().int().min(1),
  reservePrice: z.coerce.number().int().min(1).nullable().optional(),
  buyNowPrice: z.coerce.number().int().min(1).nullable().optional(),
  durationHours: z.coerce.number().int().min(1).max(336).default(24),
  minBidIncrement: z.coerce.number().int().min(1).optional(),
});

router.post(
  "/auctions",
  requireAuth,
  validateBody(createAuctionSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const userId = req.auth!.userId;
      const {
        cardInstanceId,
        startingBid,
        reservePrice = null,
        buyNowPrice = null,
        durationHours,
        minBidIncrement,
      } = req.body as z.infer<typeof createAuctionSchema>;

      const cfg = await getEconomyConfig();
      if (!cfg.auctionsEnabled) {
        throw new AppError("Card Auctions are currently paused by administrators.", 403);
      }
      await assertUserCanTrade(userId, cfg);

      if (durationHours > cfg.maxAuctionDurationHours) {
        throw new AppError(
          `Auction duration cannot exceed ${cfg.maxAuctionDurationHours}h.`,
          400
        );
      }
      if (reservePrice != null && reservePrice < startingBid) {
        throw new AppError("Reserve price cannot be lower than starting bid.", 400);
      }
      if (buyNowPrice != null && buyNowPrice <= (reservePrice ?? startingBid)) {
        throw new AppError("Buy-Now price must exceed starting/reserve price.", 400);
      }

      const increment = Math.max(cfg.minBidIncrement ?? 10, minBidIncrement ?? cfg.minBidIncrement ?? 10);
      const listingFee = cfg.auctionListingFee ?? 0;

      const result = await withOptionalTransaction(async (session) => {
        const inst = await CardInstanceModel.findOne({
          _id: cardInstanceId,
          ownerId: userId,
        }).session(session ?? null);
        if (!inst) throw new AppError("Card instance not found.", 404);
        assertInstanceEligible(inst, cfg, "auction");

        const seller = await UserModel.findOneAndUpdate(
          {
            _id: userId,
            $expr: {
              $gte: [
                { $subtract: ["$coins", { $ifNull: ["$reservedCoins", 0] }] },
                listingFee,
              ],
            },
          },
          ...(listingFee > 0 ? [{ $inc: { coins: -listingFee } }] : [{}]),
          { new: true, session: session ?? undefined }
        );
        if (!seller) {
          throw new AppError(`Insufficient Gold for ${listingFee}G auction listing fee.`, 400);
        }

        const endsAt = new Date(Date.now() + durationHours * 3_600_000);
        const [auction] = await CardAuctionModel.create(
          [
            {
              cardInstanceId: inst._id,
              instanceId: inst.instanceId,
              cardId: inst.cardId,
              sellerId: seller._id,
              sellerUsername: seller.username,
              startingBid,
              reservePrice,
              buyNowPrice,
              minBidIncrement: increment,
              currentBid: 0,
              listingFeePaid: listingFee,
              rarity: inst.rarity,
              edition: inst.edition,
              cardLevel: inst.cardLevel,
              stars: inst.stars,
              status: "active",
              endsAt,
            },
          ],
          session ? { session } : undefined
        );

        const locked = await CardInstanceModel.findOneAndUpdate(
          { _id: inst._id, ownerId: userId, status: "owned" },
          { $set: { status: "in_auction", auctionId: auction._id } },
          { new: true, session: session ?? undefined }
        );
        if (!locked) {
          throw new AppError("Card instance is no longer available to auction.", 409);
        }

        return { auctionId: auction._id.toString(), user: sanitizeUser(seller) };
      });

      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  }
);

const placeBidSchema = z.object({
  amount: z.coerce.number().int().min(1),
  idempotencyKey: z.string().max(80).optional(),
});

router.post(
  "/auctions/:id/bid",
  requireAuth,
  validateBody(placeBidSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const bidderId = req.auth!.userId;
      const auctionId = req.params.id;
      const { amount, idempotencyKey } = req.body as z.infer<typeof placeBidSchema>;

      if (idempotencyKey) {
        const existing = await IdempotencyRecordModel.findOne({
          userId: bidderId,
          actionType: "auction_bid",
          idempotencyKey,
        });
        if (existing?.responseJson) {
          res.json(existing.responseJson);
          return;
        }
      }

      const cfg = await getEconomyConfig();
      if (!cfg.auctionsEnabled) {
        throw new AppError("Card Auctions are currently paused.", 403);
      }
      await assertUserCanTrade(bidderId, cfg);

      const result = await withOptionalTransaction(async (session) => {
        const now = new Date();
        const auction = await CardAuctionModel.findOne({
          _id: auctionId,
          status: "active",
          endsAt: { $gt: now },
        }).session(session ?? null);
        if (!auction) throw new AppError("Active auction not found or already ended.", 404);
        if (auction.sellerId.toString() === bidderId) {
          throw new AppError("You cannot bid on your own auction.", 400);
        }

        const minRequired =
          auction.currentBid > 0
            ? auction.currentBid + auction.minBidIncrement
            : auction.startingBid;
        if (amount < minRequired) {
          throw new AppError(`Minimum bid is ${minRequired}G.`, 400);
        }

        const prevBidderId = auction.highestBidderId;
        const prevBid = auction.currentBid;

        // Release previous bidder's reservedCoins if outbid
        if (prevBidderId && prevBid > 0) {
          await UserModel.updateOne(
            { _id: prevBidderId, reservedCoins: { $gte: prevBid } },
            { $inc: { reservedCoins: -prevBid } },
            session ? { session } : undefined
          );
        }

        // Reserve new bidder's coins
        const bidder = await UserModel.findOneAndUpdate(
          {
            _id: bidderId,
            $expr: {
              $gte: [
                { $subtract: ["$coins", { $ifNull: ["$reservedCoins", 0] }] },
                amount,
              ],
            },
          },
          { $inc: { reservedCoins: amount } },
          { new: true, session: session ?? undefined }
        );
        if (!bidder) {
          throw new AppError("Insufficient available Gold to place this bid.", 400);
        }

        // Anti-sniping check
        let nextEndsAt = auction.endsAt;
        const remainingSec = (auction.endsAt.getTime() - now.getTime()) / 1000;
        if (
          (cfg.antiSnipingWindowSeconds ?? 0) > 0 &&
          (cfg.antiSnipingExtendSeconds ?? 0) > 0 &&
          remainingSec <= cfg.antiSnipingWindowSeconds
        ) {
          nextEndsAt = new Date(now.getTime() + cfg.antiSnipingExtendSeconds * 1000);
        }

        const updatedAuction = await CardAuctionModel.findOneAndUpdate(
          { _id: auction._id, status: "active", version: auction.version },
          {
            $set: {
              currentBid: amount,
              highestBidderId: bidder._id,
              highestBidderUsername: bidder.username,
              endsAt: nextEndsAt,
            },
            $inc: { bidCount: 1, version: 1 },
            $addToSet: { uniqueBidderIds: bidder._id },
          },
          { new: true, session: session ?? undefined }
        );
        if (!updatedAuction) {
          throw new AppError("Concurrent bid detected, please retry.", 409);
        }

        await AuctionBidModel.create(
          [
            {
              auctionId: auction._id,
              bidderId: bidder._id,
              bidderUsername: bidder.username,
              amount,
              isBuyNow: false,
            },
          ],
          session ? { session } : undefined
        );

        const card = await CardModel.findById(auction.cardId).select("name").session(session ?? null);
        const cardName = card?.name ?? "Card";

        if (prevBidderId && prevBidderId.toString() !== bidderId) {
          await NotificationModel.create(
            [
              {
                userId: prevBidderId,
                kind: "system",
                title: "You Were Outbid!",
                message: `${bidder.username} placed a ${amount}G bid on ${cardName} (${auction.instanceId}). Your ${prevBid}G reserve has been released.`,
              },
            ],
            session ? { session } : undefined
          );
        }

        await NotificationModel.create(
          [
            {
              userId: auction.sellerId,
              kind: "system",
              title: "New Auction Bid",
              message: `${bidder.username} bid ${amount}G on your ${cardName} (${auction.instanceId}).`,
            },
          ],
          session ? { session } : undefined
        );

        const payload = {
          user: sanitizeUser(bidder),
          currentBid: updatedAuction.currentBid,
          endsAt: updatedAuction.endsAt,
        };

        if (idempotencyKey) {
          await IdempotencyRecordModel.create(
            [
              {
                userId: bidder._id,
                actionType: "auction_bid",
                idempotencyKey,
                responseJson: payload,
              },
            ],
            session ? { session } : undefined
          );
        }

        return payload;
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/auctions/:id/buy-now",
  requireAuth,
  validateBody(idempotencySchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const buyerId = req.auth!.userId;
      const cfg = await getEconomyConfig();
      if (!cfg.auctionsEnabled) {
        throw new AppError("Card Auctions are currently paused.", 403);
      }
      await assertUserCanTrade(buyerId, cfg);

      const result = await withOptionalTransaction(async (session) => {
        const now = new Date();
        const auction = await CardAuctionModel.findOne({
          _id: req.params.id,
          status: "active",
          endsAt: { $gt: now },
          buyNowPrice: { $ne: null },
        }).session(session ?? null);
        if (!auction || !auction.buyNowPrice) {
          throw new AppError("Buy-Now is not available for this auction.", 404);
        }
        if (auction.sellerId.toString() === buyerId) {
          throw new AppError("You cannot buy your own auction.", 400);
        }

        const price = auction.buyNowPrice;
        if (auction.highestBidderId && auction.currentBid > 0) {
          await UserModel.updateOne(
            { _id: auction.highestBidderId, reservedCoins: { $gte: auction.currentBid } },
            { $inc: { reservedCoins: -auction.currentBid } },
            session ? { session } : undefined
          );
        }

        const buyer = await UserModel.findOneAndUpdate(
          {
            _id: buyerId,
            $expr: {
              $gte: [
                { $subtract: ["$coins", { $ifNull: ["$reservedCoins", 0] }] },
                price,
              ],
            },
          },
          { $inc: { coins: -price } },
          { new: true, session: session ?? undefined }
        );
        if (!buyer) {
          throw new AppError("Insufficient available Gold for Buy-Now.", 400);
        }

        const settled = await CardAuctionModel.findOneAndUpdate(
          { _id: auction._id, status: "active", version: auction.version },
          {
            $set: {
              status: "completed",
              endedAt: now,
              winnerId: buyer._id,
              finalPrice: price,
              currentBid: price,
              highestBidderId: buyer._id,
              highestBidderUsername: buyer.username,
            },
            $inc: { bidCount: 1, version: 1 },
          },
          { new: true, session: session ?? undefined }
        );
        if (!settled) throw new AppError("Auction state conflict.", 409);

        const fee = Math.round((price * (cfg.auctionFeePct ?? 5)) / 100);
        const netSeller = Math.max(0, price - fee);
        const seller = await UserModel.findByIdAndUpdate(
          auction.sellerId,
          { $inc: { coins: netSeller } },
          { new: true, session: session ?? undefined }
        );

        const transfer = await transferCardInstanceAtomically({
          cardInstanceId: auction.cardInstanceId,
          expectedStatus: "in_auction",
          fromUserId: auction.sellerId,
          toUserId: buyer._id,
          txType: "auction_sale",
          goldAmount: price,
          marketplaceFee: fee,
          netSellerAmount: netSeller,
          countsTowardMarketPrice: true,
          referenceId: auction._id.toString(),
          session,
        });

        await AuctionBidModel.create(
          [
            {
              auctionId: auction._id,
              bidderId: buyer._id,
              bidderUsername: buyer.username,
              amount: price,
              isBuyNow: true,
            },
          ],
          session ? { session } : undefined
        );

        const card = await CardModel.findById(auction.cardId).select("name").session(session ?? null);
        const cardName = card?.name ?? "Card";

        await EconomyTransactionModel.create(
          [
            {
              userId: buyer._id,
              type: "auction_sale",
              amount: -price,
              balanceAfter: buyer.coins,
              cardName,
              description: `Buy-Now auction ${cardName} (${auction.instanceId})`,
              referenceId: transfer.txId,
            },
            ...(seller
              ? [
                  {
                    userId: seller._id,
                    type: "auction_sale" as const,
                    amount: netSeller,
                    balanceAfter: seller.coins,
                    cardName,
                    description: `Auction Buy-Now sold ${cardName} (${auction.instanceId}, fee ${fee}G)`,
                    referenceId: transfer.txId,
                  },
                ]
              : []),
          ],
          session ? { session } : undefined
        );

        await NotificationModel.create(
          [
            {
              userId: auction.sellerId,
              kind: "system",
              title: "Auction Sold via Buy-Now!",
              message: `${buyer.username} bought ${cardName} (${auction.instanceId}) for ${price}G (+${netSeller}G after ${fee}G fee).`,
            },
          ],
          session ? { session } : undefined
        );

        return { user: sanitizeUser(buyer), txId: transfer.txId };
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

router.post("/auctions/:id/cancel", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    await withOptionalTransaction(async (session) => {
      const auction = await CardAuctionModel.findOneAndUpdate(
        { _id: req.params.id, sellerId: userId, status: "active", bidCount: 0 },
        { $set: { status: "cancelled", endedAt: new Date() }, $inc: { version: 1 } },
        { new: true, session: session ?? undefined }
      );
      if (!auction) {
        throw new AppError("Cannot cancel auction (either not found or already has bids).", 400);
      }
      await CardInstanceModel.updateOne(
        { _id: auction.cardInstanceId, ownerId: userId, status: "in_auction" },
        { $set: { status: "owned", auctionId: null } },
        session ? { session } : undefined
      );
    });
    res.json({ cancelled: true });
  } catch (err) {
    next(err);
  }
});

/* ═══════════════════════════════════════════════════════════════
   4. CARD GIFTING
   ═══════════════════════════════════════════════════════════════ */

const sendGiftSchema = z.object({
  cardInstanceId: z.string().min(1),
  recipientId: z.string().min(1),
  message: z.string().max(240).optional().default(""),
  idempotencyKey: z.string().max(80).optional(),
});

router.post(
  "/gifts",
  requireAuth,
  validateBody(sendGiftSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const senderId = req.auth!.userId;
      const { cardInstanceId, recipientId, message, idempotencyKey } = req.body as z.infer<
        typeof sendGiftSchema
      >;

      if (senderId === recipientId) {
        throw new AppError("You cannot gift a card to yourself.", 400);
      }

      if (idempotencyKey) {
        const existing = await IdempotencyRecordModel.findOne({
          userId: senderId,
          actionType: "card_gift",
          idempotencyKey,
        });
        if (existing?.responseJson) {
          res.json(existing.responseJson);
          return;
        }
      }

      const cfg = await getEconomyConfig();
      if (!cfg.giftingEnabled) {
        throw new AppError("Card Gifting is currently paused by administrators.", 403);
      }
      const { user: sender } = await assertUserCanTrade(senderId, cfg);

      const dayStart = new Date();
      dayStart.setUTCHours(0, 0, 0, 0);
      const sentToday = await CardTransactionModel.countDocuments({
        sellerId: senderId,
        txType: "gift",
        createdAt: { $gte: dayStart },
      });
      if (sentToday >= (cfg.maxGiftsPerDay ?? 10)) {
        throw new AppError(`Daily gift limit (${cfg.maxGiftsPerDay}/day) reached.`, 400);
      }

      const giftFee = cfg.giftFeeCoins ?? 0;

      const result = await withOptionalTransaction(async (session) => {
        const recipient = await UserModel.findById(recipientId).session(session ?? null);
        if (!recipient) throw new AppError("Recipient player not found.", 404);

        const inst = await CardInstanceModel.findOne({
          _id: cardInstanceId,
          ownerId: senderId,
        }).session(session ?? null);
        if (!inst) throw new AppError("Card instance not found in your collection.", 404);
        assertInstanceEligible(inst, cfg, "gift");

        let updatedSender = sender;
        if (giftFee > 0) {
          const charged = await UserModel.findOneAndUpdate(
            {
              _id: senderId,
              $expr: {
                $gte: [
                  { $subtract: ["$coins", { $ifNull: ["$reservedCoins", 0] }] },
                  giftFee,
                ],
              },
            },
            { $inc: { coins: -giftFee } },
            { new: true, session: session ?? undefined }
          );
          if (!charged) {
            throw new AppError(`Insufficient Gold for ${giftFee}G gifting fee.`, 400);
          }
          updatedSender = charged;
        }

        const transfer = await transferCardInstanceAtomically({
          cardInstanceId: inst._id,
          expectedStatus: "owned",
          fromUserId: sender._id,
          toUserId: recipient._id,
          txType: "gift",
          goldAmount: 0,
          marketplaceFee: giftFee,
          netSellerAmount: 0,
          countsTowardMarketPrice: false,
          giftMessage: message,
          session,
        });

        const card = await CardModel.findById(inst.cardId).select("name").session(session ?? null);
        const cardName = card?.name ?? "Card";

        if (giftFee > 0) {
          await EconomyTransactionModel.create(
            [
              {
                userId: sender._id,
                type: "gift_fee",
                amount: -giftFee,
                balanceAfter: updatedSender.coins,
                cardName,
                description: `Gifted ${cardName} (${inst.instanceId}) to ${recipient.username}`,
                referenceId: transfer.txId,
              },
            ],
            session ? { session } : undefined
          );
        }

        await NotificationModel.create(
          [
            {
              userId: recipient._id,
              kind: "system",
              title: `Card Gift from ${sender.username}!`,
              message: `${sender.username} gifted you ${cardName} (${inst.instanceId})${
                message ? `: "${message}"` : "."
              }`,
            },
          ],
          session ? { session } : undefined
        );

        const payload = {
          user: sanitizeUser(updatedSender),
          txId: transfer.txId,
          recipientUsername: recipient.username,
          instanceId: inst.instanceId,
        };

        if (idempotencyKey) {
          await IdempotencyRecordModel.create(
            [
              {
                userId: sender._id,
                actionType: "card_gift",
                idempotencyKey,
                responseJson: payload,
              },
            ],
            session ? { session } : undefined
          );
        }

        return payload;
      });

      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

/* ═══════════════════════════════════════════════════════════════
   5. MARKET VALUATION, FINANCIAL TERMINAL & PRICE HISTORY
   ═══════════════════════════════════════════════════════════════ */

router.get("/market-overview", async (_req, res, next) => {
  try {
    const cards = await CardModel.find({ active: true }).select("_id").lean();
    const summaries = await Promise.all(
      cards.map((c) => computeCardMarketProfile(c._id.toString()))
    );
    res.json({ summaries });
  } catch (err) {
    next(err);
  }
});

router.get("/cards/:cardId/market", async (req, res, next) => {
  try {
    const { cardId } = req.params;
    const range = String(req.query.range ?? "30d");
    const card = await CardModel.findById(cardId);
    if (!card) throw new AppError("Card not found.", 404);

    const daysBack =
      range === "24h"
        ? 1
        : range === "7d"
        ? 7
        : range === "30d"
        ? 30
        : range === "90d"
        ? 90
        : range === "1y"
        ? 365
        : 3650;
    const cutoffDateStr = new Date(Date.now() - daysBack * 86_400_000)
      .toISOString()
      .slice(0, 10);

    const [profile, snapshots, recentTxs, activeListings, activeAuctions, editionSupply] =
      await Promise.all([
        computeCardMarketProfile(cardId),
        CardMarketSnapshotModel.find({
          cardId: card._id,
          bucketDate: { $gte: cutoffDateStr },
        })
          .sort({ bucketDate: 1 })
          .lean(),
        CardTransactionModel.find({
          cardId: card._id,
          reversedAt: null,
        })
          .sort({ createdAt: -1 })
          .limit(30)
          .lean(),
        MarketplaceListingModel.find({
          cardId: card._id,
          status: "active",
          expiresAt: { $gt: new Date() },
        })
          .sort({ price: 1 })
          .limit(20)
          .lean(),
        CardAuctionModel.find({
          cardId: card._id,
          status: "active",
          endsAt: { $gt: new Date() },
        })
          .sort({ endsAt: 1 })
          .limit(20)
          .lean(),
        CardInstanceModel.aggregate([
          { $match: { cardId: card._id } },
          {
            $group: {
              _id: "$edition",
              totalCopies: { $sum: 1 },
              listedCount: {
                $sum: { $cond: [{ $eq: ["$status", "listed"] }, 1, 0] },
              },
              auctionCount: {
                $sum: { $cond: [{ $eq: ["$status", "in_auction"] }, 1, 0] },
              },
            },
          },
        ]),
      ]);

    res.json({
      card: formatCard(card),
      profile,
      chart: snapshots.map((s) => ({
        date: s.bucketDate,
        avgPrice: s.avgPrice,
        minPrice: s.minPrice,
        maxPrice: s.maxPrice,
        lastPrice: s.lastPrice,
        salesCount: s.salesCount,
        volume: s.volume,
      })),
      recentTransactions: recentTxs.map((t) => ({
        txId: t.txId,
        instanceId: t.instanceId,
        edition: t.edition,
        txType: t.txType,
        sellerUsername: t.sellerUsername || "System",
        buyerUsername: t.buyerUsername || "Player",
        goldAmount: t.goldAmount,
        marketplaceFee: t.marketplaceFee,
        countsTowardMarketPrice: t.countsTowardMarketPrice,
        createdAt: t.createdAt,
      })),
      activeListings: activeListings.map((l) => ({
        id: l._id.toString(),
        instanceId: l.instanceId,
        sellerUsername: l.sellerUsername,
        price: l.price,
        edition: l.edition,
        cardLevel: l.cardLevel,
        stars: l.stars,
        expiresAt: l.expiresAt,
      })),
      activeAuctions: activeAuctions.map((a) => ({
        id: a._id.toString(),
        instanceId: a.instanceId,
        sellerUsername: a.sellerUsername,
        currentBid: a.currentBid,
        startingBid: a.startingBid,
        buyNowPrice: a.buyNowPrice ?? null,
        bidCount: a.bidCount,
        endsAt: a.endsAt,
      })),
      editionSupply: editionSupply.map((e: any) => ({
        edition: e._id,
        totalCopies: e.totalCopies,
        listedCount: e.listedCount,
        auctionCount: e.auctionCount,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/instances/:instanceId/history", async (req, res, next) => {
  try {
    const txs = await CardTransactionModel.find({
      instanceId: req.params.instanceId,
    })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    res.json({
      instanceId: req.params.instanceId,
      history: txs.map((t) => ({
        txId: t.txId,
        txType: t.txType,
        edition: t.edition,
        sellerUsername: t.sellerUsername || "System",
        buyerUsername: t.buyerUsername || "Player",
        goldAmount: t.goldAmount,
        marketplaceFee: t.marketplaceFee,
        createdAt: t.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

/* ═══════════════════════════════════════════════════════════════
   6. LIMITED EDITION RELEASES
   ═══════════════════════════════════════════════════════════════ */

router.get("/releases", async (_req, res, next) => {
  try {
    const releases = await LimitedCardReleaseModel.find({
      status: { $in: ["active", "scheduled", "paused"] },
    })
      .populate("cardId")
      .sort({ releaseAt: -1 })
      .lean();

    res.json({
      releases: releases
        .filter((r: any) => r.cardId)
        .map((r: any) => {
          const card = formatCard(r.cardId);
          return {
            id: r._id.toString(),
            title: r.title,
            cardId: card.id,
            card: {
              ...card,
              portraitUrl: r.editionArtworkUrl || card.portraitUrl,
            },
            editionName: r.editionName,
            rarity: r.rarity,
            editionArtworkUrl: r.editionArtworkUrl,
            totalSupply: r.totalSupply,
            claimedCount: r.claimedCount,
            remainingSupply: Math.max(0, r.totalSupply - r.claimedCount),
            serialNumbering: r.serialNumbering,
            releaseAt: r.releaseAt,
            endAt: r.endAt ?? null,
            earlyAccessEnabled: r.earlyAccessEnabled,
            releasePrice: r.releasePrice,
            maxPerPlayer: r.maxPerPlayer,
            tradableInMarketplace: r.tradableInMarketplace,
            giftable: r.giftable,
            tradableInAuction: r.tradableInAuction,
            acquisitionMethod: r.acquisitionMethod,
            status: r.status,
          };
        }),
    });
  } catch (err) {
    next(err);
  }
});

router.post("/releases/:id/claim", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const now = new Date();
    const result = await withOptionalTransaction(async (session) => {
      const release = await LimitedCardReleaseModel.findById(req.params.id).session(
        session ?? null
      );
      if (!release) throw new AppError("Limited release not found.", 404);
      if (release.status !== "active") {
        throw new AppError(`Release is currently ${release.status}.`, 400);
      }
      if (!release.earlyAccessEnabled && new Date(release.releaseAt) > now) {
        throw new AppError("Release has not started yet.", 400);
      }
      if (release.endAt && new Date(release.endAt) <= now) {
        throw new AppError("Release window has ended.", 400);
      }
      if (release.acquisitionMethod === "admin_promo") {
        throw new AppError("This promotional edition is issued by administrators only.", 403);
      }

      const ownedFromRelease = await CardInstanceModel.countDocuments({
        ownerId: userId,
        releaseId: release._id,
      }).session(session ?? null);
      if (ownedFromRelease >= release.maxPerPlayer) {
        throw new AppError(
          `Maximum ${release.maxPerPlayer} copy(ies) per player reached for this release.`,
          400
        );
      }

      // Atomic supply increment bounded by totalSupply
      const updatedRelease = await LimitedCardReleaseModel.findOneAndUpdate(
        {
          _id: release._id,
          status: "active",
          $expr: { $lt: ["$claimedCount", "$totalSupply"] },
        },
        { $inc: { claimedCount: 1 } },
        { new: true, session: session ?? undefined }
      );
      if (!updatedRelease) {
        throw new AppError("This limited edition is sold out!", 409);
      }

      let updatedUser = await UserModel.findById(userId).session(session ?? null);
      if (!updatedUser) throw new AppError("User not found.", 404);

      if (release.releasePrice > 0) {
        const charged = await UserModel.findOneAndUpdate(
          {
            _id: userId,
            $expr: {
              $gte: [
                { $subtract: ["$coins", { $ifNull: ["$reservedCoins", 0] }] },
                release.releasePrice,
              ],
            },
          },
          { $inc: { coins: -release.releasePrice } },
          { new: true, session: session ?? undefined }
        );
        if (!charged) {
          throw new AppError(`Insufficient Gold (${release.releasePrice}G required).`, 400);
        }
        updatedUser = charged;
      }

      const serialNumber = release.serialNumbering ? updatedRelease.claimedCount : null;
      const inst = await mintCardInstance({
        cardId: release.cardId,
        ownerId: userId,
        rarity: release.rarity,
        edition: release.editionName,
        releaseId: release._id,
        serialNumber,
        maxSupply: release.totalSupply,
        editionArtworkUrl: release.editionArtworkUrl,
        acquisitionSource: "limited_release",
        acquisitionCost: release.releasePrice,
        tradableInMarketplace: release.tradableInMarketplace,
        tradableInAuction: release.tradableInAuction,
        giftable: release.giftable,
        session,
      });

      await InventoryModel.findOneAndUpdate(
        { userId, cardId: release.cardId },
        { $inc: { quantity: 1 }, $setOnInsert: { stars: 1, cardLevel: 1 } },
        { upsert: true, new: true, session: session ?? undefined }
      );

      const txId = makeTxId("REL");
      await CardTransactionModel.create(
        [
          {
            txId,
            cardInstanceId: inst._id,
            instanceId: inst.instanceId,
            cardId: release.cardId,
            edition: release.editionName,
            txType: "limited_release_claim",
            buyerId: updatedUser._id,
            buyerUsername: updatedUser.username,
            newOwnerId: updatedUser._id,
            goldAmount: release.releasePrice,
            marketplaceFee: 0,
            netSellerAmount: 0,
            countsTowardMarketPrice: false,
            referenceId: release._id.toString(),
          },
        ],
        session ? { session } : undefined
      );

      return {
        user: sanitizeUser(updatedUser),
        instanceId: inst.instanceId,
        serialNumber,
        totalSupply: release.totalSupply,
      };
    });

    res.json(result);
  } catch (err) {
    next(err);
  }
});

/* ═══════════════════════════════════════════════════════════════
   7. ADMIN — CARD ECONOMY MANAGEMENT
   ═══════════════════════════════════════════════════════════════ */

router.get("/admin/overview", requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const [
      totalInstances,
      uniqueOwners,
      activeListings,
      activeAuctions,
      completedTrades,
      completedGifts,
      volumeAgg,
      suspiciousTxs,
      topTradedAgg,
    ] = await Promise.all([
      CardInstanceModel.countDocuments(),
      CardInstanceModel.distinct("ownerId"),
      MarketplaceListingModel.countDocuments({ status: "active" }),
      CardAuctionModel.countDocuments({ status: "active" }),
      CardTransactionModel.countDocuments({
        txType: { $in: ["market_sale", "auction_sale"] },
        reversedAt: null,
      }),
      CardTransactionModel.countDocuments({ txType: "gift", reversedAt: null }),
      CardTransactionModel.aggregate([
        {
          $match: {
            txType: { $in: ["market_sale", "auction_sale"] },
            reversedAt: null,
          },
        },
        {
          $group: {
            _id: null,
            totalVolume: { $sum: "$goldAmount" },
            totalFees: { $sum: "$marketplaceFee" },
          },
        },
      ]),
      CardTransactionModel.find({ flaggedSuspicious: true, reversedAt: null })
        .sort({ createdAt: -1 })
        .limit(20)
        .lean(),
      CardTransactionModel.aggregate([
        { $match: { countsTowardMarketPrice: true, reversedAt: null } },
        {
          $group: {
            _id: "$cardId",
            salesCount: { $sum: 1 },
            volume: { $sum: "$goldAmount" },
            avgPrice: { $avg: "$goldAmount" },
          },
        },
        { $sort: { volume: -1 } },
        { $limit: 10 },
      ]),
    ]);

    const cardDocs = await CardModel.find({
      _id: { $in: topTradedAgg.map((t: any) => t._id) },
    })
      .select("name rarity")
      .lean();
    const cardMap = new Map(cardDocs.map((c: any) => [c._id.toString(), c]));

    res.json({
      overview: {
        totalInstances,
        uniqueOwners: uniqueOwners.length,
        activeListings,
        activeAuctions,
        completedTrades,
        completedGifts,
        totalVolume: volumeAgg[0]?.totalVolume ?? 0,
        totalFeesBurned: volumeAgg[0]?.totalFees ?? 0,
        topTradedCards: topTradedAgg.map((t: any) => ({
          cardId: t._id.toString(),
          name: cardMap.get(t._id.toString())?.name ?? "Card",
          rarity: cardMap.get(t._id.toString())?.rarity ?? "Common",
          salesCount: t.salesCount,
          volume: t.volume,
          avgPrice: Math.round(t.avgPrice ?? 0),
        })),
        suspiciousAlerts: suspiciousTxs.map((t) => ({
          txId: t.txId,
          instanceId: t.instanceId,
          sellerUsername: t.sellerUsername,
          buyerUsername: t.buyerUsername,
          goldAmount: t.goldAmount,
          reason: t.suspiciousReason,
          createdAt: t.createdAt,
        })),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get("/admin/config", requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const cfg = await getEconomyConfig();
    res.json({ config: cfg });
  } catch (err) {
    next(err);
  }
});

const economyConfigSchema = z.object({
  marketplaceEnabled: z.boolean().optional(),
  minListingPrice: z.coerce.number().int().min(1).optional(),
  maxListingPrice: z.coerce.number().int().min(1).optional(),
  marketplaceFeePct: z.coerce.number().min(0).max(50).optional(),
  minListingDurationHours: z.coerce.number().int().min(1).optional(),
  maxListingDurationHours: z.coerce.number().int().min(1).optional(),
  maxActiveListingsPerUser: z.coerce.number().int().min(1).max(200).optional(),
  auctionsEnabled: z.boolean().optional(),
  auctionFeePct: z.coerce.number().min(0).max(50).optional(),
  auctionListingFee: z.coerce.number().int().min(0).optional(),
  minBidIncrement: z.coerce.number().int().min(1).optional(),
  maxAuctionDurationHours: z.coerce.number().int().min(1).optional(),
  antiSnipingWindowSeconds: z.coerce.number().int().min(0).max(600).optional(),
  antiSnipingExtendSeconds: z.coerce.number().int().min(0).max(600).optional(),
  giftingEnabled: z.boolean().optional(),
  giftFeeCoins: z.coerce.number().int().min(0).optional(),
  maxGiftsPerDay: z.coerce.number().int().min(1).max(100).optional(),
  tradingCooldownMinutes: z.coerce.number().int().min(0).optional(),
  minAccountLevelToTrade: z.coerce.number().int().min(1).optional(),
  minAccountAgeHoursToTrade: z.coerce.number().int().min(0).optional(),
  marketPriceWindowDays: z.coerce.number().int().min(1).max(365).optional(),
  disabledCardIds: z.array(z.string()).optional(),
  disabledEditions: z.array(z.string()).optional(),
  suspendedUserIds: z.array(z.string()).optional(),
});

router.put(
  "/admin/config",
  requireAuth,
  requireAdmin,
  validateBody(economyConfigSchema),
  async (req, res, next) => {
    try {
      const updated = await getEconomyConfig();
      Object.assign(updated, req.body);
      await updated.save();
      res.json({ config: updated });
    } catch (err) {
      next(err);
    }
  }
);

router.get("/admin/releases", requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const releases = await LimitedCardReleaseModel.find()
      .populate("cardId", "name rarity portraitUrl")
      .sort({ createdAt: -1 })
      .lean();
    res.json({
      releases: releases.map((r: any) => ({
        id: r._id.toString(),
        title: r.title,
        cardId: r.cardId?._id?.toString() ?? "",
        cardName: r.cardId?.name ?? "Unknown",
        editionName: r.editionName,
        rarity: r.rarity,
        editionArtworkUrl: r.editionArtworkUrl,
        totalSupply: r.totalSupply,
        claimedCount: r.claimedCount,
        remainingSupply: Math.max(0, r.totalSupply - r.claimedCount),
        serialNumbering: r.serialNumbering,
        releaseAt: r.releaseAt,
        endAt: r.endAt,
        earlyAccessEnabled: r.earlyAccessEnabled,
        releasePrice: r.releasePrice,
        maxPerPlayer: r.maxPerPlayer,
        tradableInMarketplace: r.tradableInMarketplace,
        giftable: r.giftable,
        tradableInAuction: r.tradableInAuction,
        acquisitionMethod: r.acquisitionMethod,
        status: r.status,
      })),
    });
  } catch (err) {
    next(err);
  }
});

const createReleaseSchema = z.object({
  title: z.string().min(1).max(100),
  cardId: z.string().min(1),
  editionName: z.string().min(1).max(60),
  rarity: z.enum(["Common", "Rare", "Epic", "Legendary"]),
  editionArtworkUrl: z.string().optional().default(""),
  totalSupply: z.coerce.number().int().min(1).max(100000),
  serialNumbering: z.boolean().default(true),
  releaseAt: z.string().optional(),
  endAt: z.string().nullable().optional(),
  earlyAccessEnabled: z.boolean().default(false),
  releasePrice: z.coerce.number().int().min(0).default(0),
  maxPerPlayer: z.coerce.number().int().min(1).max(100).default(1),
  tradableInMarketplace: z.boolean().default(true),
  giftable: z.boolean().default(true),
  tradableInAuction: z.boolean().default(true),
  acquisitionMethod: z.enum(["direct_claim", "gold_purchase", "admin_promo"]).default("gold_purchase"),
});

router.post(
  "/admin/releases",
  requireAuth,
  requireAdmin,
  validateBody(createReleaseSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const body = req.body as z.infer<typeof createReleaseSchema>;
      const card = await CardModel.findById(body.cardId);
      if (!card) throw new AppError("Card definition not found.", 404);
      const releaseAt = body.releaseAt ? new Date(body.releaseAt) : new Date();
      const endAt = body.endAt ? new Date(body.endAt) : null;
      const created = await LimitedCardReleaseModel.create({
        ...body,
        releaseAt,
        endAt,
        status: releaseAt > new Date() && !body.earlyAccessEnabled ? "scheduled" : "active",
        createdBy: new mongoose.Types.ObjectId(req.auth!.userId),
      });
      await CardModel.updateOne({ _id: card._id }, { $set: { limitedOnly: true } });
      res.status(201).json({ release: created });
    } catch (err) {
      next(err);
    }
  }
);

router.patch("/admin/releases/:id", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const status = String(req.body?.status ?? "");
    if (!["active", "paused", "cancelled"].includes(status)) {
      throw new AppError("Invalid release status.", 400);
    }
    const updated = await LimitedCardReleaseModel.findByIdAndUpdate(
      req.params.id,
      { $set: { status } },
      { new: true }
    );
    if (!updated) throw new AppError("Release not found.", 404);
    res.json({ release: updated });
  } catch (err) {
    next(err);
  }
});

const adminGrantSchema = z.object({
  userId: z.string().min(1),
  cardId: z.string().min(1),
  edition: z.string().default("Promotional"),
  tradable: z.boolean().default(true),
});

router.post(
  "/admin/grant",
  requireAuth,
  requireAdmin,
  validateBody(adminGrantSchema),
  async (req, res, next) => {
    try {
      const { userId, cardId, edition, tradable } = req.body as z.infer<typeof adminGrantSchema>;
      const [user, card] = await Promise.all([
        UserModel.findById(userId),
        CardModel.findById(cardId),
      ]);
      if (!user || !card) throw new AppError("User or Card not found.", 404);

      const inst = await withOptionalTransaction(async (session) => {
        const created = await mintCardInstance({
          cardId: card._id,
          ownerId: user._id,
          rarity: card.rarity,
          edition,
          acquisitionSource: "admin_grant",
          tradableInMarketplace: tradable,
          tradableInAuction: tradable,
          giftable: tradable,
          session,
        });
        await InventoryModel.findOneAndUpdate(
          { userId: user._id, cardId: card._id },
          { $inc: { quantity: 1 }, $setOnInsert: { stars: 1, cardLevel: 1 } },
          { upsert: true, new: true, session: session ?? undefined }
        );
        await CardTransactionModel.create(
          [
            {
              txId: makeTxId("ADM"),
              cardInstanceId: created._id,
              instanceId: created.instanceId,
              cardId: card._id,
              edition,
              txType: "admin_grant",
              buyerId: user._id,
              buyerUsername: user.username,
              newOwnerId: user._id,
              goldAmount: 0,
              marketplaceFee: 0,
              netSellerAmount: 0,
              countsTowardMarketPrice: false,
            },
          ],
          session ? { session } : undefined
        );
        return created;
      });
      res.status(201).json({ instanceId: inst.instanceId });
    } catch (err) {
      next(err);
    }
  }
);

router.post("/admin/instances/:instanceId/freeze", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const freeze = Boolean(req.body?.freeze ?? true);
    const reason = String(req.body?.reason ?? "Frozen by admin moderation");
    const updated = await CardInstanceModel.findOneAndUpdate(
      { instanceId: req.params.instanceId },
      { $set: { status: freeze ? "frozen" : "owned", frozenReason: freeze ? reason : "" } },
      { new: true }
    );
    if (!updated) throw new AppError("Card instance not found.", 404);
    res.json({ instanceId: updated.instanceId, status: updated.status });
  } catch (err) {
    next(err);
  }
});

router.get("/admin/transactions", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const txType = String(req.query.txType ?? "").trim();
    const q = String(req.query.q ?? "").trim();
    const filter: Record<string, unknown> = {};
    if (txType) filter.txType = txType;
    if (q) {
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.$or = [
        { txId: { $regex: escaped, $options: "i" } },
        { instanceId: { $regex: escaped, $options: "i" } },
        { sellerUsername: { $regex: escaped, $options: "i" } },
        { buyerUsername: { $regex: escaped, $options: "i" } },
      ];
    }
    const rows = await CardTransactionModel.find(filter)
      .populate("cardId", "name")
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    res.json({
      transactions: rows.map((t: any) => ({
        txId: t.txId,
        instanceId: t.instanceId,
        cardName: t.cardId?.name ?? "Card",
        edition: t.edition,
        txType: t.txType,
        sellerUsername: t.sellerUsername || "System",
        buyerUsername: t.buyerUsername || "Player",
        goldAmount: t.goldAmount,
        marketplaceFee: t.marketplaceFee,
        flaggedSuspicious: t.flaggedSuspicious,
        suspiciousReason: t.suspiciousReason,
        reversedAt: t.reversedAt,
        createdAt: t.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

export const exchangeRouter = router;
