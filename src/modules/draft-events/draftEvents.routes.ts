import { Router } from "express";
import { z } from "zod";
import { AuthedRequest, requireAdmin, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { CardModel, formatCard } from "../cards/card.model.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { sanitizeUser, UserModel } from "../users/user.model.js";
import { DraftEventModel, IDraftEvent } from "./draftEvent.model.js";

const router = Router();
router.use(requireAuth);

const createEventSchema = z.object({
  title: z.string().trim().min(2).max(80),
  description: z.string().max(240).optional().default(""),
  deckSize: z.coerce.number().int().min(3).max(8).default(5),
  maxWins: z.coerce.number().int().min(3).max(12).default(5),
  entryFeeCoins: z.coerce.number().int().min(0).default(150),
  rewardCoinsPerWin: z.coerce.number().int().min(10).default(120),
  grandPrizeShards: z.coerce.number().int().min(0).default(25),
  poolCardIds: z.array(z.string()).optional().default([]),
});

function formatDraftEvent(e: IDraftEvent, userId: string) {
  const myEntry = e.entries.find((en) => en.userId.toString() === userId);
  const leaderboard = [...e.entries]
    .sort((a, b) => b.wins - a.wins || a.losses - b.losses)
    .slice(0, 15)
    .map((en, idx) => ({
      rank: idx + 1,
      userId: en.userId.toString(),
      username: en.username,
      wins: en.wins,
      losses: en.losses,
      active: en.active,
    }));

  return {
    id: e._id.toString(),
    title: e.title,
    description: e.description,
    status: e.status,
    startsAt: e.startsAt.toISOString(),
    endsAt: e.endsAt.toISOString(),
    deckSize: e.deckSize,
    maxWins: e.maxWins,
    entryFeeCoins: e.entryFeeCoins,
    rewardCoinsPerWin: e.rewardCoinsPerWin,
    grandPrizeShards: e.grandPrizeShards,
    poolCardIds: e.poolCardIds.map((id) => id.toString()),
    participantCount: e.entries.length,
    myEntry: myEntry
      ? {
          draftedCardIds: myEntry.draftedCardIds.map((id) => id.toString()),
          wins: myEntry.wins,
          losses: myEntry.losses,
          active: myEntry.active,
          rewardClaimed: myEntry.rewardClaimed,
        }
      : null,
    leaderboard,
  };
}

router.get("/", async (req: AuthedRequest, res, next) => {
  try {
    const events = await DraftEventModel.find().sort({ status: 1, startsAt: -1 }).limit(15);
    res.json({ events: events.map((e) => formatDraftEvent(e, req.auth!.userId)) });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/enter", async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const result = await withOptionalTransaction(async (session) => {
      const ev = await DraftEventModel.findById(req.params.id).session(session ?? null);
      if (!ev) throw new AppError("Draft event not found", 404);
      if (ev.status !== "active") throw new AppError("Draft event is not active", 400);

      const existing = ev.entries.find((en) => en.userId.toString() === userId);
      if (existing && existing.active) {
        throw new AppError("You already have an active run in this draft event", 400);
      }

      let user = await UserModel.findById(userId).session(session ?? null);
      if (!user) throw new AppError("User not found", 404);

      if (ev.entryFeeCoins > 0) {
        const debited = await UserModel.findOneAndUpdate(
          { _id: userId, coins: { $gte: ev.entryFeeCoins } },
          { $inc: { coins: -ev.entryFeeCoins } },
          { new: true, session: session ?? undefined }
        );
        if (!debited) throw new AppError(`Need ${ev.entryFeeCoins} Gold to enter`, 400);
        user = debited;
        await EconomyTransactionModel.create(
          [
            {
              userId,
              type: "marketplace_purchase",
              amount: -ev.entryFeeCoins,
              balanceAfter: user.coins,
              description: `Draft Event Entry: ${ev.title}`,
              referenceId: ev._id.toString(),
            },
          ],
          session ? { session } : undefined
        );
      }

      const poolQuery =
        ev.poolCardIds.length >= ev.deckSize
          ? { _id: { $in: ev.poolCardIds }, active: true }
          : { active: true };
      const poolCards = await CardModel.find(poolQuery).limit(40).session(session ?? null);
      const shuffled = [...poolCards].sort(() => Math.random() - 0.5).slice(0, ev.deckSize);

      if (existing) {
        existing.draftedCardIds = shuffled.map((c) => c._id);
        existing.wins = 0;
        existing.losses = 0;
        existing.active = true;
        existing.rewardClaimed = false;
      } else {
        ev.entries.push({
          userId: user._id,
          username: user.username,
          draftedCardIds: shuffled.map((c) => c._id),
          wins: 0,
          losses: 0,
          active: true,
          rewardClaimed: false,
        });
      }

      await ev.save({ session: session ?? undefined });
      return { ev, user, cards: shuffled.map(formatCard) };
    });

    res.json({
      event: formatDraftEvent(result.ev, userId),
      draftedCards: result.cards,
      user: sanitizeUser(result.user),
    });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/claim", async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const result = await withOptionalTransaction(async (session) => {
      const ev = await DraftEventModel.findById(req.params.id).session(session ?? null);
      if (!ev) throw new AppError("Draft event not found", 404);
      const entry = ev.entries.find((en) => en.userId.toString() === userId);
      if (!entry) throw new AppError("No draft run found", 404);
      if (entry.rewardClaimed) throw new AppError("Rewards already claimed", 400);

      const coins = entry.wins * ev.rewardCoinsPerWin;
      const shards = entry.wins >= ev.maxWins ? ev.grandPrizeShards : 0;
      entry.rewardClaimed = true;
      entry.active = false;
      await ev.save({ session: session ?? undefined });

      const user = await UserModel.findByIdAndUpdate(
        userId,
        { $inc: { coins, shards } },
        { new: true, session: session ?? undefined }
      );
      if (!user) throw new AppError("User not found", 404);

      if (coins > 0) {
        await EconomyTransactionModel.create(
          [
            {
              userId,
              type: "battle_reward",
              amount: coins,
              balanceAfter: user.coins,
              description: `Draft Event Payout (${entry.wins} wins): ${ev.title}`,
              referenceId: ev._id.toString(),
            },
          ],
          session ? { session } : undefined
        );
      }
      return { ev, user, coins, shards };
    });

    res.json({
      event: formatDraftEvent(result.ev, userId),
      user: sanitizeUser(result.user),
      rewardCoins: result.coins,
      rewardShards: result.shards,
    });
  } catch (err) {
    next(err);
  }
});

// Admin Draft Event creation & end
router.post("/", requireAdmin, validateBody(createEventSchema), async (req, res, next) => {
  try {
    const body = req.body as z.infer<typeof createEventSchema>;
    const created = await DraftEventModel.create({
      ...body,
      status: "active",
    });
    res.status(201).json({ event: formatDraftEvent(created, "") });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/end", requireAdmin, async (req, res, next) => {
  try {
    const ev = await DraftEventModel.findByIdAndUpdate(
      req.params.id,
      { $set: { status: "ended" } },
      { new: true }
    );
    if (!ev) throw new AppError("Draft event not found", 404);
    res.json({ event: formatDraftEvent(ev, "") });
  } catch (err) {
    next(err);
  }
});

export const draftEventsRouter = router;
