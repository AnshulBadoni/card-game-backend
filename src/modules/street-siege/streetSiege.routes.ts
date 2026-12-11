import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { recordDailyContractEvents } from "../daily-contracts/dailyContracts.service.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { sanitizeUser, UserModel } from "../users/user.model.js";
import { getProgressionConfig, grantExpWithLevelRewards } from "../progression/progression.service.js";
import { StreetSiegeMatchModel, StreetSiegeProgressModel } from "./streetSiege.model.js";

const router = Router();

const TERRITORIES: Record<number, { id: string; name: string; rewardCoins: number; rewardExp: number }> = {
  1: { id: "neon-alley", name: "Neon Alley", rewardCoins: 180, rewardExp: 140 },
  2: { id: "velvet-row", name: "Velvet Row", rewardCoins: 260, rewardExp: 210 },
  3: { id: "redlight-plaza", name: "Redlight Plaza", rewardCoins: 360, rewardExp: 300 },
};

const startMatchSchema = z.object({
  level: z.number().int().min(1).max(3),
  cardIds: z.array(z.string().min(1)).min(1).max(16),
});

const completeMatchSchema = z.object({
  matchId: z.string().min(1),
  outcome: z.enum(["victory", "defeat"]),
  highestWaveReached: z.number().int().min(1).max(10),
  frontIntegrity: z.number().int().min(0).max(100),
  enemiesDefeated: z.number().int().min(0).max(500),
  deployedCardIds: z.array(z.string().min(1)).max(16),
});

function formatProgress(doc: {
  highestLevelUnlocked: number;
  completedLevels: number[];
  highestWaveByLevel: Map<string, number> | Record<string, number>;
  territoriesOwned: string[];
  totalWins: number;
  totalMatches: number;
  totalEnemiesDefeated: number;
}) {
  const wavesObj =
    doc.highestWaveByLevel instanceof Map
      ? Object.fromEntries(doc.highestWaveByLevel.entries())
      : doc.highestWaveByLevel ?? {};
  return {
    highestLevelUnlocked: doc.highestLevelUnlocked,
    completedLevels: doc.completedLevels,
    highestWaveByLevel: wavesObj,
    territoriesOwned: doc.territoriesOwned,
    totalWins: doc.totalWins,
    totalMatches: doc.totalMatches,
    totalEnemiesDefeated: doc.totalEnemiesDefeated,
  };
}

router.get("/progress", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    let progress = await StreetSiegeProgressModel.findOne({ userId: req.auth!.userId });
    if (!progress) {
      progress = await StreetSiegeProgressModel.create({ userId: req.auth!.userId });
    }
    const recentMatches = await StreetSiegeMatchModel.find({
      userId: req.auth!.userId,
      status: { $ne: "in_progress" },
    })
      .sort({ completedAt: -1 })
      .limit(10)
      .lean();

    res.json({
      progress: formatProgress(progress),
      recentMatches: recentMatches.map((m) => ({
        id: m._id.toString(),
        level: m.level,
        territoryId: m.territoryId,
        status: m.status,
        highestWaveReached: m.highestWaveReached,
        frontIntegrity: m.frontIntegrity,
        enemiesDefeated: m.enemiesDefeated,
        rewardCoins: m.rewardCoins,
        rewardExp: m.rewardExp,
        completedAt: m.completedAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/start",
  requireAuth,
  validateBody(startMatchSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const { level, cardIds } = req.body as z.infer<typeof startMatchSchema>;
      const territory = TERRITORIES[level];
      if (!territory) {
        throw new AppError("Invalid Street Siege level", 400);
      }

      let progress = await StreetSiegeProgressModel.findOne({ userId: req.auth!.userId });
      if (!progress) {
        progress = await StreetSiegeProgressModel.create({ userId: req.auth!.userId });
      }
      if (level > progress.highestLevelUnlocked) {
        throw new AppError(`Level ${level} is locked. Clear Level ${level - 1} first.`, 403);
      }

      const uniqueCardIds = Array.from(new Set(cardIds));
      const objectIds = uniqueCardIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));

      if (objectIds.length !== uniqueCardIds.length) {
        throw new AppError("Invalid card ID in deployment deck", 400);
      }

      const ownedItems = await InventoryModel.find({
        userId: req.auth!.userId,
        cardId: { $in: objectIds },
      }).select("cardId");

      const ownedSet = new Set(ownedItems.map((i) => i.cardId.toString()));
      const unowned = uniqueCardIds.filter((id) => !ownedSet.has(id));
      if (unowned.length > 0) {
        throw new AppError("Cannot deploy cards you do not own", 403);
      }

      const match = await StreetSiegeMatchModel.create({
        userId: req.auth!.userId,
        level,
        territoryId: territory.id,
        allowedCardIds: uniqueCardIds,
        status: "in_progress",
        rewardClaimed: false,
      });

      res.status(201).json({
        matchId: match._id.toString(),
        level,
        territoryId: territory.id,
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/complete",
  requireAuth,
  validateBody(completeMatchSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const body = req.body as z.infer<typeof completeMatchSchema>;
      if (!mongoose.Types.ObjectId.isValid(body.matchId)) {
        throw new AppError("Invalid matchId", 400);
      }

      const result = await withOptionalTransaction(async (session) => {
        // Atomically claim the match so duplicate/replayed submissions cannot pay out twice
        const match = await StreetSiegeMatchModel.findOneAndUpdate(
          {
            _id: body.matchId,
            userId: req.auth!.userId,
            status: "in_progress",
            rewardClaimed: false,
          },
          {
            $set: {
              status: body.outcome,
              rewardClaimed: true,
              highestWaveReached: body.highestWaveReached,
              frontIntegrity: body.frontIntegrity,
              enemiesDefeated: body.enemiesDefeated,
              completedAt: new Date(),
            },
          },
          { new: true, session: session ?? undefined }
        );

        if (!match) {
          throw new AppError("Match already completed or invalid", 409);
        }

        const allowedSet = new Set(match.allowedCardIds);
        const invalidDeploy = body.deployedCardIds.some((id) => !allowedSet.has(id));
        if (invalidDeploy) {
          throw new AppError("Deployed card not authorized for this match", 403);
        }

        if (body.outcome === "victory" && (body.highestWaveReached < 10 || body.frontIntegrity <= 0)) {
          throw new AppError("Invalid victory state", 400);
        }

        const territory = TERRITORIES[match.level] ?? TERRITORIES[1];
        let progress = await StreetSiegeProgressModel.findOne({
          userId: req.auth!.userId,
        }).session(session ?? null);

        if (!progress) {
          progress = new StreetSiegeProgressModel({ userId: req.auth!.userId });
        }

        const alreadyCleared = progress.completedLevels.includes(match.level);

        let rewardCoins = 0;
        let rewardExp = 0;
        if (body.outcome === "victory") {
          const mult = alreadyCleared ? 0.6 : 1.0;
          rewardCoins = Math.round(territory.rewardCoins * mult);
          rewardExp = Math.round(territory.rewardExp * mult);
        } else {
          // Consolation reward for waves survived (always capped below victory)
          rewardCoins = Math.min(
            Math.floor(territory.rewardCoins * 0.4),
            body.highestWaveReached * 6 + Math.min(35, body.enemiesDefeated)
          );
          rewardExp = Math.min(
            Math.floor(territory.rewardExp * 0.4),
            body.highestWaveReached * 5 + Math.floor(body.enemiesDefeated / 2)
          );
        }

        match.rewardCoins = rewardCoins;
        match.rewardExp = rewardExp;
        await match.save({ session: session ?? undefined });

        const user = await UserModel.findById(req.auth!.userId).session(session ?? null);
        if (!user) {
          throw new AppError("User not found", 404);
        }

        user.coins += rewardCoins;
        const progressionConfig = await getProgressionConfig(session);
        await grantExpWithLevelRewards({ user, expGain: rewardExp, config: progressionConfig, session, referenceId: match._id.toString() });
        user.stats.battlesPlayed += 1;
        if (body.outcome === "victory") user.stats.wins += 1;
        else user.stats.losses += 1;
        await user.save({ session: session ?? undefined });

        if (rewardCoins > 0) {
          await EconomyTransactionModel.create(
            [
              {
                userId: user._id,
                type: "street_siege_reward",
                amount: rewardCoins,
                balanceAfter: user.coins,
                cardName: `Street Siege: ${territory.name}`,
                description:
                  body.outcome === "victory"
                    ? `Defended ${territory.name} (Wave ${body.highestWaveReached}/10)`
                    : `Street Siege Wave ${body.highestWaveReached}/10 consolation`,
                referenceId: match._id.toString(),
              },
            ],
            { session: session ?? undefined }
          );
        }

        const prevWave = progress.highestWaveByLevel.get(String(match.level)) ?? 0;
        if (body.highestWaveReached > prevWave) {
          progress.highestWaveByLevel.set(String(match.level), body.highestWaveReached);
        }
        progress.totalMatches += 1;
        progress.totalEnemiesDefeated += body.enemiesDefeated;

        if (body.outcome === "victory") {
          progress.totalWins += 1;
          if (!progress.completedLevels.includes(match.level)) {
            progress.completedLevels.push(match.level);
          }
          if (!progress.territoriesOwned.includes(territory.id)) {
            progress.territoriesOwned.push(territory.id);
          }
          if (match.level >= progress.highestLevelUnlocked && match.level < 3) {
            progress.highestLevelUnlocked = match.level + 1;
          }
        }
        await progress.save({ session: session ?? undefined });

        return {
          user: sanitizeUser(user),
          progress: formatProgress(progress),
          rewardCoins,
          rewardExp,
          outcome: body.outcome,
        };
      });

      // Record daily contract progress outside transaction
      await recordDailyContractEvents(req.auth!.userId, [
        { type: "BATTLE_COMPLETED", eventKey: `street_siege:played:${body.matchId}` },
        ...(body.outcome === "victory"
          ? [{ type: "BATTLE_WON" as const, eventKey: `street_siege:won:${body.matchId}` }]
          : []),
      ]);

      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

export const streetSiegeRouter = router;
