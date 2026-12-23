import crypto from "node:crypto";
import mongoose from "mongoose";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { CardModel, Rarity } from "../cards/card.model.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { NotificationModel } from "../inbox/notification.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { computeLevelWithConfig, getProgressionConfig } from "../progression/progression.service.js";
import { IUser, UserModel } from "../users/user.model.js";
import { AuctionBidModel, CardAuctionModel } from "./cardAuction.model.js";
import {
  allocateNextInstanceId,
  CardAcquisitionSource,
  CardInstanceModel,
  ICardInstance,
} from "./cardInstance.model.js";
import {
  CardMarketSnapshotModel,
  CardTransactionModel,
  CardTxType,
} from "./cardTransaction.model.js";
import { getEconomyConfig, IEconomyConfig } from "./economyConfig.model.js";
import { MarketplaceListingModel } from "./marketplaceListing.model.js";

export function makeTxId(prefix = "CTX"): string {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

/**
 * Safely mints a single CardInstance with a unique sequential CARD-xxxxx ID.
 * Does NOT alter existing InventoryItem counts unless caller handles InventoryModel.
 */
export async function mintCardInstance(params: {
  cardId: string | mongoose.Types.ObjectId;
  ownerId: string | mongoose.Types.ObjectId;
  rarity: Rarity;
  edition?: string;
  releaseId?: string | mongoose.Types.ObjectId | null;
  serialNumber?: number | null;
  maxSupply?: number | null;
  editionArtworkUrl?: string;
  cardLevel?: number;
  stars?: number;
  acquisitionSource: CardAcquisitionSource;
  acquisitionCost?: number;
  acquiredAt?: Date;
  tradableInMarketplace?: boolean;
  tradableInAuction?: boolean;
  giftable?: boolean;
  session?: mongoose.ClientSession | null;
}): Promise<ICardInstance> {
  const instanceId = await allocateNextInstanceId(params.session);
  const [doc] = await CardInstanceModel.create(
    [
      {
        instanceId,
        cardId: params.cardId,
        ownerId: params.ownerId,
        rarity: params.rarity,
        edition: params.edition ?? "Standard",
        releaseId: params.releaseId ?? null,
        serialNumber: params.serialNumber ?? null,
        maxSupply: params.maxSupply ?? null,
        editionArtworkUrl: params.editionArtworkUrl ?? "",
        cardLevel: params.cardLevel ?? 1,
        stars: params.stars ?? 1,
        acquisitionSource: params.acquisitionSource,
        acquisitionCost: params.acquisitionCost ?? 0,
        acquiredAt: params.acquiredAt ?? new Date(),
        tradable: true,
        tradableInMarketplace: params.tradableInMarketplace ?? true,
        tradableInAuction: params.tradableInAuction ?? true,
        giftable: params.giftable ?? true,
        status: "owned",
      },
    ],
    params.session ? { session: params.session } : undefined
  );
  return doc;
}

/**
 * Idempotent migration: ensures every existing InventoryItem with quantity > 0
 * has matching CardInstance records without altering existing levels/upgrades.
 */
export async function migrateExistingInventories(): Promise<{ created: number }> {
  const items = await InventoryModel.find({ quantity: { $gt: 0 } })
    .populate<{ cardId: { _id: mongoose.Types.ObjectId; rarity: Rarity } | null }>("cardId", "rarity")
    .lean();

  let created = 0;
  for (const item of items) {
    if (!item.cardId) continue;
    const cardId = item.cardId._id;
    const existingCount = await CardInstanceModel.countDocuments({
      ownerId: item.userId,
      cardId,
    });
    const missing = Math.max(0, (item.quantity ?? 1) - existingCount);
    for (let i = 0; i < missing; i++) {
      await mintCardInstance({
        cardId,
        ownerId: item.userId,
        rarity: item.cardId.rarity ?? "Common",
        cardLevel: item.cardLevel ?? 1,
        stars: item.stars ?? 1,
        acquisitionSource: "migration",
        acquiredAt: item.acquiredAt ?? new Date(),
      });
      created++;
    }
  }
  if (created > 0) {
    console.log(`[exchange] Migrated ${created} inventory cards to individual CardInstances.`);
  }
  return { created };
}

/**
 * Validates whether a user is allowed to participate in player-to-player trading/gifting.
 */
export async function assertUserCanTrade(
  userId: string,
  cfg: IEconomyConfig
): Promise<{ user: IUser; level: number }> {
  if (cfg.suspendedUserIds.includes(userId)) {
    throw new AppError("Your marketplace and trading access is currently suspended.", 403);
  }
  const [user, progCfg] = await Promise.all([
    UserModel.findById(userId),
    getProgressionConfig(),
  ]);
  if (!user) throw new AppError("User not found", 404);
  const level = computeLevelWithConfig(user.exp, progCfg.expPerLevel).level;
  if (level < (cfg.minAccountLevelToTrade ?? 1)) {
    throw new AppError(
      `Account Level ${cfg.minAccountLevelToTrade} is required to trade (you are Level ${level}).`,
      403
    );
  }
  const minAgeHours = cfg.minAccountAgeHoursToTrade ?? 0;
  if (minAgeHours > 0) {
    const ageHours = (Date.now() - new Date(user.createdAt).getTime()) / 3_600_000;
    if (ageHours < minAgeHours) {
      throw new AppError(
        `Account must be at least ${minAgeHours}h old to trade.`,
        403
      );
    }
  }
  return { user, level };
}

/**
 * Checks whether a card instance can be traded/auctioned/gifted under admin rules.
 */
export function assertInstanceEligible(
  inst: ICardInstance,
  cfg: IEconomyConfig,
  channel: "marketplace" | "auction" | "gift"
) {
  if (inst.status === "frozen") {
    throw new AppError(inst.frozenReason || "This card instance is frozen by moderation.", 403);
  }
  if (inst.status !== "owned") {
    throw new AppError(`Card ${inst.instanceId} is currently ${inst.status}.`, 400);
  }
  if (!inst.tradable) {
    throw new AppError("This card instance is marked non-tradable.", 403);
  }
  if (cfg.disabledCardIds.includes(inst.cardId.toString())) {
    throw new AppError("Trading is currently disabled for this card.", 403);
  }
  if (cfg.disabledEditions.includes(inst.edition)) {
    throw new AppError(`Trading is currently disabled for ${inst.edition} edition.`, 403);
  }
  if (channel === "marketplace" && !inst.tradableInMarketplace) {
    throw new AppError("This edition cannot be listed on the marketplace.", 403);
  }
  if (channel === "auction" && !inst.tradableInAuction) {
    throw new AppError("This edition cannot be auctioned.", 403);
  }
  if (channel === "gift" && !inst.giftable) {
    throw new AppError("This edition cannot be gifted.", 403);
  }
  if ((cfg.tradingCooldownMinutes ?? 0) > 0 && inst.lastTradedAt) {
    const mins = (Date.now() - new Date(inst.lastTradedAt).getTime()) / 60_000;
    if (mins < cfg.tradingCooldownMinutes) {
      throw new AppError(
        `Card is on trading cooldown (${Math.ceil(cfg.tradingCooldownMinutes - mins)}m left).`,
        400
      );
    }
  }
}

/**
 * Detects potential wash trading / circular self-trading on completed sales.
 */
export async function detectSuspiciousTrade(params: {
  cardInstanceId: mongoose.Types.ObjectId;
  cardId: mongoose.Types.ObjectId;
  sellerId: mongoose.Types.ObjectId;
  buyerId: mongoose.Types.ObjectId;
  goldAmount: number;
  session?: mongoose.ClientSession | null;
}): Promise<{ flagged: boolean; reason: string }> {
  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const recentPairCount = await CardTransactionModel.countDocuments({
    countsTowardMarketPrice: true,
    createdAt: { $gte: oneDayAgo },
    $or: [
      { sellerId: params.sellerId, buyerId: params.buyerId },
      { sellerId: params.buyerId, buyerId: params.sellerId },
    ],
  }).session(params.session ?? null);

  if (recentPairCount >= 3) {
    return {
      flagged: true,
      reason: "Repeated trades between the same two accounts within 24h",
    };
  }

  const circularOnInstance = await CardTransactionModel.exists({
    cardInstanceId: params.cardInstanceId,
    countsTowardMarketPrice: true,
    createdAt: { $gte: oneDayAgo },
    sellerId: params.buyerId,
    buyerId: params.sellerId,
  }).session(params.session ?? null);

  if (circularOnInstance) {
    return {
      flagged: true,
      reason: "Circular back-and-forth trade on the same card instance within 24h",
    };
  }

  return { flagged: false, reason: "" };
}

/**
 * Updates daily CardMarketSnapshot bucket for a completed, non-suspicious sale.
 */
export async function recordMarketSnapshot(params: {
  cardId: mongoose.Types.ObjectId;
  price: number;
  date: Date;
  session?: mongoose.ClientSession | null;
}) {
  const bucketDate = params.date.toISOString().slice(0, 10);
  const existing = await CardMarketSnapshotModel.findOne({
    cardId: params.cardId,
    bucketDate,
  }).session(params.session ?? null);

  if (!existing) {
    await CardMarketSnapshotModel.create(
      [
        {
          cardId: params.cardId,
          bucketDate,
          avgPrice: params.price,
          minPrice: params.price,
          maxPrice: params.price,
          lastPrice: params.price,
          salesCount: 1,
          volume: params.price,
        },
      ],
      params.session ? { session: params.session } : undefined
    );
    return;
  }

  const nextCount = existing.salesCount + 1;
  const nextVolume = existing.volume + params.price;
  await CardMarketSnapshotModel.updateOne(
    { _id: existing._id },
    {
      $set: {
        avgPrice: Math.round(nextVolume / nextCount),
        minPrice: Math.min(existing.minPrice, params.price),
        maxPrice: Math.max(existing.maxPrice, params.price),
        lastPrice: params.price,
        salesCount: nextCount,
        volume: nextVolume,
      },
    },
    params.session ? { session: params.session } : undefined
  );
}

/**
 * Atomically transfers ownership of a CardInstance, syncs InventoryModel for both users,
 * records CardTransaction + market snapshot (when applicable).
 */
export async function transferCardInstanceAtomically(params: {
  cardInstanceId: mongoose.Types.ObjectId;
  expectedStatus: "owned" | "listed" | "in_auction";
  fromUserId: mongoose.Types.ObjectId;
  toUserId: mongoose.Types.ObjectId;
  txType: CardTxType;
  goldAmount: number;
  marketplaceFee: number;
  netSellerAmount: number;
  countsTowardMarketPrice: boolean;
  giftMessage?: string;
  referenceId?: string;
  session?: mongoose.ClientSession | null;
}): Promise<{ instance: ICardInstance; txId: string; suspicious: boolean }> {
  const now = new Date();
  const acquisitionSource: CardAcquisitionSource =
    params.txType === "market_sale"
      ? "player_market"
      : params.txType === "auction_sale"
      ? "auction"
      : params.txType === "gift"
      ? "gift"
      : "admin_grant";

  const updatedInst = await CardInstanceModel.findOneAndUpdate(
    {
      _id: params.cardInstanceId,
      ownerId: params.fromUserId,
      status: params.expectedStatus,
    },
    {
      $set: {
        ownerId: params.toUserId,
        status: "owned",
        listingId: null,
        auctionId: null,
        acquiredAt: now,
        acquisitionSource,
        acquisitionCost: params.goldAmount,
        lastTradedAt: now,
      },
    },
    { new: true, session: params.session ?? undefined }
  );
  if (!updatedInst) {
    throw new AppError("Card instance is no longer available for transfer.", 409);
  }

  // Sync InventoryModel (decrement seller, increment buyer)
  const sellerInv = await InventoryModel.findOneAndUpdate(
    { userId: params.fromUserId, cardId: updatedInst.cardId, quantity: { $gt: 0 } },
    { $inc: { quantity: -1 } },
    { new: true, session: params.session ?? undefined }
  );
  if (sellerInv && sellerInv.quantity <= 0) {
    await InventoryModel.deleteOne({ _id: sellerInv._id }).session(params.session ?? null);
  }

  const existingBuyerInv = await InventoryModel.findOne({
    userId: params.toUserId,
    cardId: updatedInst.cardId,
  }).session(params.session ?? null);

  if (!existingBuyerInv) {
    await InventoryModel.create(
      [
        {
          userId: params.toUserId,
          cardId: updatedInst.cardId,
          quantity: 1,
          stars: updatedInst.stars ?? 1,
          cardLevel: updatedInst.cardLevel ?? 1,
          acquiredAt: now,
        },
      ],
      params.session ? { session: params.session } : undefined
    );
  } else {
    await InventoryModel.updateOne(
      { _id: existingBuyerInv._id },
      {
        $inc: { quantity: 1 },
        $max: {
          stars: updatedInst.stars ?? 1,
          cardLevel: updatedInst.cardLevel ?? 1,
        },
      },
      params.session ? { session: params.session } : undefined
    );
  }

  const [sellerUser, buyerUser] = await Promise.all([
    UserModel.findById(params.fromUserId).select("username").session(params.session ?? null),
    UserModel.findById(params.toUserId).select("username").session(params.session ?? null),
  ]);

  const suspiciousCheck = params.countsTowardMarketPrice
    ? await detectSuspiciousTrade({
        cardInstanceId: updatedInst._id,
        cardId: updatedInst.cardId,
        sellerId: params.fromUserId,
        buyerId: params.toUserId,
        goldAmount: params.goldAmount,
        session: params.session,
      })
    : { flagged: false, reason: "" };

  const countsForValuation = params.countsTowardMarketPrice && !suspiciousCheck.flagged;
  const txId = makeTxId();

  await CardTransactionModel.create(
    [
      {
        txId,
        cardInstanceId: updatedInst._id,
        instanceId: updatedInst.instanceId,
        cardId: updatedInst.cardId,
        edition: updatedInst.edition,
        txType: params.txType,
        sellerId: params.fromUserId,
        sellerUsername: sellerUser?.username ?? "",
        buyerId: params.toUserId,
        buyerUsername: buyerUser?.username ?? "",
        previousOwnerId: params.fromUserId,
        newOwnerId: params.toUserId,
        goldAmount: params.goldAmount,
        marketplaceFee: params.marketplaceFee,
        netSellerAmount: params.netSellerAmount,
        countsTowardMarketPrice: countsForValuation,
        flaggedSuspicious: suspiciousCheck.flagged,
        suspiciousReason: suspiciousCheck.reason,
        giftMessage: params.giftMessage ?? "",
        referenceId: params.referenceId ?? "",
      },
    ],
    params.session ? { session: params.session } : undefined
  );

  if (countsForValuation && params.goldAmount > 0) {
    await recordMarketSnapshot({
      cardId: updatedInst.cardId,
      price: params.goldAmount,
      date: now,
      session: params.session,
    });
  }

  return {
    instance: updatedInst,
    txId,
    suspicious: suspiciousCheck.flagged,
  };
}

/**
 * Computes transparent market valuation & statistics for a card definition
 * strictly from completed, non-flagged sales and active listings.
 */
export async function computeCardMarketProfile(cardId: string) {
  const cardObjId = new mongoose.Types.ObjectId(cardId);
  const now = Date.now();
  const d24h = new Date(now - 24 * 60 * 60 * 1000);
  const d7d = new Date(now - 7 * 24 * 60 * 60 * 1000);
  const d30d = new Date(now - 30 * 24 * 60 * 60 * 1000);

  const [sales, activeListings, totalCopies, uniqueOwnersAgg] = await Promise.all([
    CardTransactionModel.find({
      cardId: cardObjId,
      countsTowardMarketPrice: true,
      reversedAt: null,
    })
      .sort({ createdAt: -1 })
      .limit(500)
      .lean(),
    MarketplaceListingModel.find({
      cardId: cardObjId,
      status: "active",
      expiresAt: { $gt: new Date() },
    })
      .sort({ price: 1 })
      .lean(),
    CardInstanceModel.countDocuments({ cardId: cardObjId }),
    CardInstanceModel.distinct("ownerId", { cardId: cardObjId }),
  ]);

  const totalSales = sales.length;
  const lastSalePrice = totalSales > 0 ? sales[0].goldAmount : null;
  const previousSalePrice = totalSales > 1 ? sales[1].goldAmount : null;

  const prices = sales.map((s) => s.goldAmount);
  const allTimeHigh = prices.length > 0 ? Math.max(...prices) : null;
  const allTimeLow = prices.length > 0 ? Math.min(...prices) : null;
  const totalVolume = prices.reduce((sum, p) => sum + p, 0);

  const avgInWindow = (cutoff: Date) => {
    const subset = sales.filter((s) => new Date(s.createdAt) >= cutoff);
    if (subset.length === 0) return null;
    return Math.round(subset.reduce((sum, s) => sum + s.goldAmount, 0) / subset.length);
  };

  const pctChangeSince = (cutoff: Date): number | null => {
    if (lastSalePrice == null) return null;
    const older = sales.filter((s) => new Date(s.createdAt) < cutoff);
    const baseline = older.length > 0 ? older[0].goldAmount : null;
    if (!baseline || baseline <= 0) return null;
    return Number((((lastSalePrice - baseline) / baseline) * 100).toFixed(2));
  };

  // Transparent Estimated Market Value:
  // Uses weighted recent sales (last 10 sales, weighted more toward latest 3) when >= 2 sales exist;
  // falls back to single sale price if 1 sale exists; null (insufficient data) if 0 sales.
  let estimatedMarketValue: number | null = null;
  let valuationConfidence: "high" | "medium" | "low" | "insufficient" = "insufficient";
  if (totalSales >= 5) {
    const recent = sales.slice(0, 10);
    let weightedSum = 0;
    let weightTotal = 0;
    recent.forEach((s, idx) => {
      const w = idx < 3 ? 2 : 1;
      weightedSum += s.goldAmount * w;
      weightTotal += w;
    });
    estimatedMarketValue = Math.round(weightedSum / weightTotal);
    valuationConfidence = "high";
  } else if (totalSales >= 2) {
    estimatedMarketValue = Math.round(
      sales.reduce((sum, s) => sum + s.goldAmount, 0) / totalSales
    );
    valuationConfidence = "medium";
  } else if (totalSales === 1) {
    estimatedMarketValue = sales[0].goldAmount;
    valuationConfidence = "low";
  }

  const lowestListing = activeListings.length > 0 ? activeListings[0].price : null;
  const highestListing =
    activeListings.length > 0 ? activeListings[activeListings.length - 1].price : null;

  return {
    cardId,
    estimatedMarketValue,
    valuationConfidence,
    lastSalePrice,
    previousSalePrice,
    averageSalePrice: totalSales > 0 ? Math.round(totalVolume / totalSales) : null,
    avg24h: avgInWindow(d24h),
    avg7d: avgInWindow(d7d),
    avg30d: avgInWindow(d30d),
    change24hPct: pctChangeSince(d24h),
    change7dPct: pctChangeSince(d7d),
    change30dPct: pctChangeSince(d30d),
    allTimeHigh,
    allTimeLow,
    totalSales,
    totalVolume,
    activeListingsCount: activeListings.length,
    lowestListing,
    highestListing,
    uniqueOwners: uniqueOwnersAgg.length,
    totalCopies,
    availableCopies: activeListings.length,
  };
}

/**
 * Scheduled processor: expires stale marketplace listings and settles ended auctions
 * (awarding winner + crediting seller minus fees, or refunding if reserve price wasn't met).
 */
export async function processExpiredExchangeItems(): Promise<void> {
  const now = new Date();
  const cfg = await getEconomyConfig();

  // 1. Expire marketplace listings
  const expiredListings = await MarketplaceListingModel.find({
    status: "active",
    expiresAt: { $lte: now },
  }).limit(50);

  for (const listing of expiredListings) {
    await withOptionalTransaction(async (session) => {
      const updated = await MarketplaceListingModel.findOneAndUpdate(
        { _id: listing._id, status: "active" },
        { $set: { status: "expired" }, $inc: { version: 1 } },
        { new: true, session: session ?? undefined }
      );
      if (!updated) return;
      await CardInstanceModel.updateOne(
        { _id: updated.cardInstanceId, status: "listed" },
        { $set: { status: "owned", listingId: null } },
        session ? { session } : undefined
      );
      const card = await CardModel.findById(updated.cardId).select("name").lean();
      await NotificationModel.create(
        [
          {
            userId: updated.sellerId,
            kind: "system",
            title: "Marketplace Listing Expired",
            message: `Your listing for ${card?.name ?? "Card"} (${updated.instanceId}) at ${updated.price}G expired and was returned to your collection.`,
          },
        ],
        session ? { session } : undefined
      );
    }).catch(() => {});
  }

  // 2. Settle ended auctions
  const endedAuctions = await CardAuctionModel.find({
    status: "active",
    endsAt: { $lte: now },
  }).limit(50);

  for (const auction of endedAuctions) {
    await withOptionalTransaction(async (session) => {
      const fresh = await CardAuctionModel.findOne({
        _id: auction._id,
        status: "active",
      }).session(session ?? null);
      if (!fresh) return;

      const card = await CardModel.findById(fresh.cardId).select("name").session(session ?? null);
      const cardName = card?.name ?? "Card";

      const hasBid = Boolean(fresh.highestBidderId && fresh.currentBid > 0);
      const reserveMet =
        fresh.reservePrice == null || fresh.currentBid >= fresh.reservePrice;

      if (hasBid && reserveMet && fresh.highestBidderId) {
        const feePct = cfg.auctionFeePct ?? 5;
        const fee = Math.round((fresh.currentBid * feePct) / 100);
        const netSeller = Math.max(0, fresh.currentBid - fee);

        const settled = await CardAuctionModel.findOneAndUpdate(
          { _id: fresh._id, status: "active", version: fresh.version },
          {
            $set: {
              status: "completed",
              endedAt: now,
              winnerId: fresh.highestBidderId,
              finalPrice: fresh.currentBid,
            },
            $inc: { version: 1 },
          },
          { new: true, session: session ?? undefined }
        );
        if (!settled) return;

        // Deduct winner's reserved coins (already escrowed in coins & reservedCoins)
        const winner = await UserModel.findOneAndUpdate(
          {
            _id: fresh.highestBidderId,
            coins: { $gte: fresh.currentBid },
            reservedCoins: { $gte: fresh.currentBid },
          },
          {
            $inc: {
              coins: -fresh.currentBid,
              reservedCoins: -fresh.currentBid,
            },
          },
          { new: true, session: session ?? undefined }
        );
        if (!winner) return;

        const seller = await UserModel.findByIdAndUpdate(
          fresh.sellerId,
          { $inc: { coins: netSeller } },
          { new: true, session: session ?? undefined }
        );

        await transferCardInstanceAtomically({
          cardInstanceId: fresh.cardInstanceId,
          expectedStatus: "in_auction",
          fromUserId: fresh.sellerId,
          toUserId: fresh.highestBidderId,
          txType: "auction_sale",
          goldAmount: fresh.currentBid,
          marketplaceFee: fee,
          netSellerAmount: netSeller,
          countsTowardMarketPrice: true,
          referenceId: fresh._id.toString(),
          session,
        });

        await EconomyTransactionModel.create(
          [
            {
              userId: winner._id,
              type: "auction_sale",
              amount: -fresh.currentBid,
              balanceAfter: winner.coins,
              cardName,
              description: `Won auction for ${cardName} (${fresh.instanceId})`,
              referenceId: fresh._id.toString(),
            },
            ...(seller
              ? [
                  {
                    userId: seller._id,
                    type: "auction_sale" as const,
                    amount: netSeller,
                    balanceAfter: seller.coins,
                    cardName,
                    description: `Auction sold ${cardName} (${fresh.instanceId}, fee ${fee}G)`,
                    referenceId: fresh._id.toString(),
                  },
                ]
              : []),
          ],
          session ? { session } : undefined
        );

        await NotificationModel.create(
          [
            {
              userId: winner._id,
              kind: "system",
              title: "Auction Won!",
              message: `You won ${cardName} (${fresh.instanceId}) for ${fresh.currentBid}G.`,
            },
            {
              userId: fresh.sellerId,
              kind: "system",
              title: "Auction Completed",
              message: `Your auction for ${cardName} (${fresh.instanceId}) sold for ${fresh.currentBid}G (+${netSeller}G after ${fee}G fee).`,
            },
          ],
          session ? { session } : undefined
        );
      } else {
        // Reserve not met or no bids -> mark unsold, release highest bidder's reservedCoins, return card
        const unsold = await CardAuctionModel.findOneAndUpdate(
          { _id: fresh._id, status: "active", version: fresh.version },
          {
            $set: { status: "unsold", endedAt: now },
            $inc: { version: 1 },
          },
          { new: true, session: session ?? undefined }
        );
        if (!unsold) return;

        if (fresh.highestBidderId && fresh.currentBid > 0) {
          await UserModel.updateOne(
            { _id: fresh.highestBidderId, reservedCoins: { $gte: fresh.currentBid } },
            { $inc: { reservedCoins: -fresh.currentBid } },
            session ? { session } : undefined
          );
          await NotificationModel.create(
            [
              {
                userId: fresh.highestBidderId,
                kind: "system",
                title: "Auction Ended (Reserve Not Met)",
                message: `Your ${fresh.currentBid}G bid on ${cardName} did not meet the reserve price. Funds have been released.`,
              },
            ],
            session ? { session } : undefined
          );
        }

        await CardInstanceModel.updateOne(
          { _id: fresh.cardInstanceId, status: "in_auction" },
          { $set: { status: "owned", auctionId: null } },
          session ? { session } : undefined
        );

        await NotificationModel.create(
          [
            {
              userId: fresh.sellerId,
              kind: "system",
              title: "Auction Ended Without Sale",
              message: `Your auction for ${cardName} (${fresh.instanceId}) ended without a sale and was returned to your collection.`,
            },
          ],
          session ? { session } : undefined
        );
      }
    }).catch((err) => console.error("[exchange] auction settle error:", err));
  }
}

export async function getAuctionBidHistory(auctionId: string) {
  return AuctionBidModel.find({ auctionId }).sort({ createdAt: -1 }).limit(30).lean();
}
