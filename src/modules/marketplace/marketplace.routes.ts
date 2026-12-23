import { Router } from "express";
import { z } from "zod";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { CardModel, formatCard } from "../cards/card.model.js";
import { recordDailyContractEvents } from "../daily-contracts/dailyContracts.service.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { sanitizeUser, UserModel } from "../users/user.model.js";
import {
  computeLevelWithConfig,
  getProgressionConfig,
  getRarityRequiredLevel,
} from "../progression/progression.service.js";
import { AvatarModel, AvatarOwnershipModel } from "../users/avatar.model.js";
import { CardPackModel, PackInventoryModel, packRarities } from "./pack.model.js";
import { mintCardInstance } from "../exchange/exchange.service.js";

const router = Router();

const cardActionSchema = z.object({
  cardId: z.string().min(1),
});


// Public pack catalogue and player pack inventory
router.get("/packs", async (_req, res, next) => {
  try {
    const packs = await CardPackModel.find({ active: true }).sort({ price: 1 });
    res.json({ packs: packs.map((p) => ({ id: p._id.toString(), name: p.name, tier: p.tier, description: p.description, imageUrl: p.imageUrl, price: p.price })) });
  } catch (err) { next(err); }
});

router.get("/packs/inventory", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const rows = await PackInventoryModel.find({ userId: req.auth!.userId, quantity: { $gt: 0 } }).populate("packId");
    res.json({ packs: rows.map((row: any) => ({ id: row.packId._id.toString(), name: row.packId.name, tier: row.packId.tier, imageUrl: row.packId.imageUrl, price: row.packId.price, quantity: row.quantity })) });
  } catch (err) { next(err); }
});

router.post("/packs/:id/buy", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const pack = await CardPackModel.findOne({ _id: req.params.id, active: true });
    if (!pack) throw new AppError("Pack is not available", 404);
    const { random, guaranteed } = packRarities(pack.tier);
    const allowedIds = pack.cardPoolIds?.length ? pack.cardPoolIds : undefined;
    const [randomCount, guaranteedCount] = await Promise.all([
      CardModel.countDocuments({ active: true, limitedOnly: { $ne: true }, rarity: random, ...(allowedIds ? { _id: { $in: allowedIds } } : {}) }),
      CardModel.countDocuments({ active: true, limitedOnly: { $ne: true }, rarity: guaranteed, ...(allowedIds ? { _id: { $in: allowedIds } } : {}) }),
    ]);
    const requiredRandom = random === guaranteed ? 4 : 3;
    if (randomCount < requiredRandom || guaranteedCount < 1) {
      throw new AppError(`This pack is temporarily unavailable: it requires ${requiredRandom} distinct ${random} cards and one guaranteed ${guaranteed} card.`, 400);
    }
    const userId = req.auth!.userId;
    const result = await withOptionalTransaction(async (session) => {
      const user = await UserModel.findOneAndUpdate({ _id: userId, coins: { $gte: pack.price } }, { $inc: { coins: -pack.price } }, { new: true, session: session ?? undefined });
      if (!user) throw new AppError("Insufficient coins to buy this pack", 400);
      const inventory = await PackInventoryModel.findOneAndUpdate({ userId, packId: pack._id }, { $inc: { quantity: 1 } }, { upsert: true, new: true, session: session ?? undefined });
      await EconomyTransactionModel.create([{ userId, type: "pack_buy", amount: -pack.price, balanceAfter: user.coins, description: `Purchased ${pack.name}`, referenceId: pack._id.toString() }], session ? { session } : undefined);
      return { user, quantity: inventory.quantity };
    });
    res.json({ user: sanitizeUser(result.user), quantity: result.quantity });
  } catch (err) { next(err); }
});

const DUPLICATE_SHARDS_BY_RARITY: Record<string, number> = {
  Common: 5,
  Rare: 15,
  Epic: 35,
  Legendary: 80,
};
const PITY_THRESHOLD = 7;

router.post("/packs/:id/open", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    // Existing purchased packs remain openable even if the admin hides the pack from Market.
    const pack = await CardPackModel.findById(req.params.id);
    if (!pack) throw new AppError("Pack not found", 404);
    const userId = req.auth!.userId;
    const currentUser = await UserModel.findById(userId);
    if (!currentUser) throw new AppError("User not found", 404);

    const { random, guaranteed } = packRarities(pack.tier);
    const allowedIds = pack.cardPoolIds?.length ? pack.cardPoolIds : undefined;
    const [randomPool, guaranteedPool, epicPityPool] = await Promise.all([
      CardModel.find({ active: true, limitedOnly: { $ne: true }, rarity: random, ...(allowedIds ? { _id: { $in: allowedIds } } : {}) }),
      CardModel.find({ active: true, limitedOnly: { $ne: true }, rarity: guaranteed, ...(allowedIds ? { _id: { $in: allowedIds } } : {}) }),
      (currentUser.packPityCounter ?? 0) + 1 >= PITY_THRESHOLD &&
      (guaranteed === "Common" || guaranteed === "Rare")
        ? CardModel.find({ active: true, limitedOnly: { $ne: true }, rarity: "Epic" })
        : Promise.resolve([]),
    ]);
    // Pick the guaranteed card first (upgraded to Epic if pity triggered), then draw three distinct cards excluding it.
    if (!guaranteedPool.length) throw new AppError(`This pack is not configured: it needs an active ${guaranteed} guaranteed card`, 400);
    const shuffled = <T,>(items: T[]) => {
      const result = [...items];
      for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
      }
      return result;
    };

    const pityTriggered = epicPityPool.length > 0;
    const guaranteedCard = pityTriggered
      ? shuffled(epicPityPool)[0]
      : shuffled(guaranteedPool)[0];
    const guaranteedId = guaranteedCard._id.toString();
    const distinctRandomPool = randomPool.filter(card => card._id.toString() !== guaranteedId);
    if (distinctRandomPool.length < 3) {
      throw new AppError(`This pack cannot be opened yet: it needs four distinct eligible cards (3 ${random} and 1 guaranteed ${guaranteed}). No pack was consumed.`, 400);
    }
    const opened = [...shuffled(distinctRandomPool).slice(0, 3), guaranteedCard];
    if (new Set(opened.map(card => card._id.toString())).size !== 4) {
      throw new AppError("Pack configuration did not produce four unique cards. No pack was consumed.", 400);
    }

    const hasHighRarity = opened.some(
      (c) => c.rarity === "Epic" || c.rarity === "Legendary"
    );

    const result = await withOptionalTransaction(async (session) => {
      const packInv = await PackInventoryModel.findOneAndUpdate(
        { userId, packId: pack._id, quantity: { $gte: 1 } },
        { $inc: { quantity: -1 } },
        { new: true, session: session ?? undefined }
      );
      if (!packInv) throw new AppError("You do not have this pack", 400);
      if (packInv.quantity <= 0) await PackInventoryModel.deleteOne({ _id: packInv._id }, { session: session ?? undefined });

      const existingOwned = await InventoryModel.find({
        userId,
        cardId: { $in: opened.map((c) => c._id) },
        quantity: { $gt: 0 },
      }).session(session ?? null);
      const ownedSet = new Set(existingOwned.map((e) => e.cardId.toString()));

      let totalShardsGained = 0;
      const pulls: Array<{
        card: ReturnType<typeof formatCard>;
        isNew: boolean;
        shardsGained: number;
      }> = [];

      for (const card of opened) {
        const cardIdStr = card._id.toString();
        const isDuplicate = ownedSet.has(cardIdStr);
        if (isDuplicate) {
          const shardsGained = DUPLICATE_SHARDS_BY_RARITY[card.rarity] ?? 5;
          totalShardsGained += shardsGained;
          pulls.push({ card: formatCard(card), isNew: false, shardsGained });
        } else {
          ownedSet.add(cardIdStr);
          await InventoryModel.findOneAndUpdate(
            { userId, cardId: card._id },
            { $inc: { quantity: 1 }, $setOnInsert: { stars: 1 } },
            { upsert: true, new: true, session: session ?? undefined }
          );
          await mintCardInstance({
            cardId: card._id,
            ownerId: userId,
            rarity: card.rarity,
            acquisitionSource: "pack",
            session,
          });
          pulls.push({ card: formatCard(card), isNew: true, shardsGained: 0 });
        }
      }

      const nextPity = hasHighRarity ? 0 : (currentUser.packPityCounter ?? 0) + 1;
      // 25% chance for a small bonus shard drop (1-3 shards) on any pack open
      const bonusShards = Math.random() < 0.25 ? 1 + Math.floor(Math.random() * 3) : 0;
      totalShardsGained += bonusShards;
      const updatedUser = await UserModel.findByIdAndUpdate(
        userId,
        {
          ...(totalShardsGained > 0 ? { $inc: { shards: totalShardsGained } } : {}),
          $set: { packPityCounter: nextPity },
        },
        { new: true, session: session ?? undefined }
      );
      if (!updatedUser) throw new AppError("User not found", 404);

      return { pulls, totalShardsGained, updatedUser };
    });

    const remainingPacks = await PackInventoryModel.findOne({ userId, packId: pack._id }).then((x) => x?.quantity ?? 0);
    res.json({
      cards: result.pulls.map((p) => p.card),
      pulls: result.pulls,
      totalShardsGained: result.totalShardsGained,
      pityTriggered,
      user: sanitizeUser(result.updatedUser),
      remainingPacks,
    });
  } catch (err) { next(err); }
});

router.post("/avatars/:id/buy", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const avatar = await AvatarModel.findOne({ _id: req.params.id, active: true });
    if (!avatar) throw new AppError("Avatar not found", 404);
    const userId = req.auth!.userId;
    if (await AvatarOwnershipModel.exists({ userId, avatarId: avatar._id })) throw new AppError("You already own this avatar", 400);
    const result = await withOptionalTransaction(async (session) => {
      const user = await UserModel.findOneAndUpdate({ _id: userId, coins: { $gte: avatar.price } }, { $inc: { coins: -avatar.price } }, { new: true, session: session ?? undefined });
      if (!user) throw new AppError("Insufficient coins to buy this avatar", 400);
      await AvatarOwnershipModel.create([{ userId, avatarId: avatar._id }], session ? { session } : undefined);
      await EconomyTransactionModel.create([{ userId, type: "avatar_buy", amount: -avatar.price, balanceAfter: user.coins, description: `Purchased avatar: ${avatar.name}`, referenceId: avatar._id.toString() }], session ? { session } : undefined);
      return user;
    });
    res.json({ user: sanitizeUser(result), avatar: { id: avatar._id.toString(), name: avatar.name, imageUrl: avatar.imageUrl, price: avatar.price } });
  } catch (err) { next(err); }
});

router.post(
  "/buy",
  requireAuth,
  validateBody(cardActionSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const { cardId } = req.body as z.infer<typeof cardActionSchema>;
      const userId = req.auth!.userId;

      const card = await CardModel.findOne({ _id: cardId, active: true });
      if (!card) throw new AppError("Card not found in market", 404);
      if (card.limitedOnly) {
        throw new AppError("This card is exclusive to Limited Edition releases.", 403);
      }

      const [buyer, progCfg] = await Promise.all([
        UserModel.findById(userId),
        getProgressionConfig(),
      ]);
      if (!buyer) throw new AppError("User not found", 404);
      const buyerLevel = computeLevelWithConfig(buyer.exp, progCfg.expPerLevel).level;
      const rarityGate = getRarityRequiredLevel(card.rarity, progCfg.rarityUnlocks);
      if (!rarityGate.allowed) {
        throw new AppError(rarityGate.reason || "This rarity is unavailable", 403);
      }
      if (buyerLevel < rarityGate.requiredLevel) {
        throw new AppError(
          `${card.rarity} cards unlock in the Market at Account Level ${rarityGate.requiredLevel} (you are Level ${buyerLevel}).`,
          403
        );
      }

      const result = await withOptionalTransaction(async (session) => {
        const updatedUser = await UserModel.findOneAndUpdate(
          { _id: userId, coins: { $gte: card.price } },
          { $inc: { coins: -card.price } },
          { new: true, session: session ?? undefined }
        );
        if (!updatedUser) {
          throw new AppError("Insufficient coins to purchase this card", 400);
        }

        const inv = await InventoryModel.findOneAndUpdate(
          { userId, cardId: card._id },
          { $inc: { quantity: 1 } },
          { upsert: true, new: true, session: session ?? undefined }
        );
        await mintCardInstance({
          cardId: card._id,
          ownerId: userId,
          rarity: card.rarity,
          acquisitionSource: "market_npc",
          acquisitionCost: card.price,
          session,
        });

        const [tx] = await EconomyTransactionModel.create(
          [
            {
              userId,
              type: "buy",
              amount: -card.price,
              balanceAfter: updatedUser.coins,
              cardName: card.name,
              description: `Purchased ${card.name}`,
              referenceId: card._id.toString(),
            },
          ],
          session ? { session } : undefined
        );

        return { updatedUser, quantity: inv.quantity, txId: tx._id.toString() };
      });

      await recordDailyContractEvents(userId, [
        {
          eventKey: `buy:${result.txId}`,
          type: "CARD_PURCHASED",
          cardId: card._id.toString(),
          cardRarity: card.rarity,
        },
      ]);

      res.json({
        user: sanitizeUser(result.updatedUser),
        card: formatCard(card),
        quantity: result.quantity,
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/sell",
  requireAuth,
  validateBody(cardActionSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const { cardId } = req.body as z.infer<typeof cardActionSchema>;
      const userId = req.auth!.userId;

      const card = await CardModel.findById(cardId);
      if (!card) throw new AppError("Card not found", 404);

      const sellPrice = Math.round(card.price * 0.8);

      const result = await withOptionalTransaction(async (session) => {
        const inv = await InventoryModel.findOneAndUpdate(
          { userId, cardId: card._id, quantity: { $gte: 1 } },
          { $inc: { quantity: -1 } },
          { new: true, session: session ?? undefined }
        );
        if (!inv) {
          throw new AppError("You do not own this card", 400);
        }

        if (inv.quantity <= 0) {
          await InventoryModel.deleteOne({ _id: inv._id }, { session: session ?? undefined });
          // A sold-out character can no longer remain selected as a story connection.
          await UserModel.updateOne(
            { _id: userId },
            { $set: { "relationshipSlots.$[slot].cardId": null } },
            { arrayFilters: [{ "slot.cardId": card._id }], session: session ?? undefined }
          );
        }

        const updatedUser = await UserModel.findByIdAndUpdate(
          userId,
          { $inc: { coins: sellPrice } },
          { new: true, session: session ?? undefined }
        );
        if (!updatedUser) throw new AppError("User not found", 404);

        const [tx] = await EconomyTransactionModel.create(
          [
            {
              userId,
              type: "sell",
              amount: sellPrice,
              balanceAfter: updatedUser.coins,
              cardName: card.name,
              description: `Sold ${card.name} (+${sellPrice}G)`,
              referenceId: card._id.toString(),
            },
          ],
          session ? { session } : undefined
        );

        return {
          updatedUser,
          remainingQuantity: Math.max(0, inv.quantity),
          txId: tx._id.toString(),
        };
      });

      await recordDailyContractEvents(userId, [
        {
          eventKey: `sell:${result.txId}`,
          type: "CARD_SOLD",
          cardId: card._id.toString(),
          cardRarity: card.rarity,
        },
      ]);

      res.json({
        user: sanitizeUser(result.updatedUser),
        card: formatCard(card),
        sellPrice,
        remainingQuantity: result.remainingQuantity,
      });
    } catch (err) {
      next(err);
    }
  }
);

export const marketplaceRouter = router;
