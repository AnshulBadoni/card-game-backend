import { Router } from "express";
import { z } from "zod";
import { requireAdmin, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { BattleModel } from "../battles/battle.model.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { getProgressionConfig } from "../progression/progression.service.js";
import { PvpMatchModel } from "../pvp/pvp.model.js";
import { UserModel } from "../users/user.model.js";

const router = Router();
router.use(requireAuth, requireAdmin);

router.get("/overview", async (req, res, next) => {
  try {
    const days = Math.min(90, Math.max(1, Number(req.query.days ?? 30)));
    const now = Date.now();
    const since = new Date(now - days * 24 * 3600_000);
    const dayAgo = new Date(now - 24 * 3600_000);
    const weekAgo = new Date(now - 7 * 24 * 3600_000);
    const monthAgo = new Date(now - 30 * 24 * 3600_000);

    const [
      totalUsers,
      dau,
      wau,
      mau,
      newRegistrations,
      onboardingCompletedCount,
      returningPlayers,
      botBattlesCount,
      pvpMatchesCount,
      modeAgg,
      econAgg,
      avgStatsAgg,
      invAgg,
    ] = await Promise.all([
      UserModel.countDocuments({}),
      UserModel.countDocuments({ updatedAt: { $gte: dayAgo } }),
      UserModel.countDocuments({ updatedAt: { $gte: weekAgo } }),
      UserModel.countDocuments({ updatedAt: { $gte: monthAgo } }),
      UserModel.countDocuments({ createdAt: { $gte: since } }),
      UserModel.countDocuments({ onboardingCompleted: true }),
      UserModel.countDocuments({
        createdAt: { $lt: dayAgo },
        updatedAt: { $gte: since },
      }),
      BattleModel.countDocuments({ createdAt: { $gte: since } }),
      PvpMatchModel.countDocuments({ createdAt: { $gte: since }, player2Id: { $ne: null } }),
      BattleModel.aggregate([
        { $match: { createdAt: { $gte: since } } },
        {
          $group: {
            _id: "$mode",
            count: { $sum: 1 },
            avgRounds: { $avg: "$currentRound" },
          },
        },
      ]),
      EconomyTransactionModel.aggregate([
        { $match: { createdAt: { $gte: since } } },
        {
          $group: {
            _id: "$type",
            totalAmount: { $sum: "$amount" },
            txCount: { $sum: 1 },
          },
        },
      ]),
      UserModel.aggregate([
        {
          $group: {
            _id: null,
            avgExp: { $avg: "$exp" },
            avgPity: { $avg: "$packPityCounter" },
            avgCoins: { $avg: "$coins" },
            avgShards: { $avg: "$shards" },
          },
        },
      ]),
      InventoryModel.aggregate([
        { $match: { quantity: { $gt: 0 } } },
        {
          $group: {
            _id: null,
            totalOwnedEntries: { $sum: 1 },
            avgCardLevel: { $avg: "$cardLevel" },
          },
        },
      ]),
    ]);

    // Attribute win rates from completed battles in range
    const attrAgg = await BattleModel.aggregate([
      { $match: { createdAt: { $gte: since }, status: "completed" } },
      { $unwind: "$rounds" },
      {
        $group: {
          _id: "$rounds.attribute",
          total: { $sum: 1 },
          playerWins: {
            $sum: { $cond: [{ $eq: ["$rounds.winner", "player"] }, 1, 0] },
          },
        },
      },
    ]);

    let goldGenerated = 0;
    let goldSpent = 0;
    for (const row of econAgg) {
      if (row.totalAmount >= 0) goldGenerated += row.totalAmount;
      else goldSpent += Math.abs(row.totalAmount);
    }

    const avgExp = avgStatsAgg[0]?.avgExp ?? 100;
    const avgLevel = Math.max(1, Math.round(avgExp / 100));

    res.json({
      simulated: false,
      rangeDays: days,
      activity: {
        totalUsers,
        dau,
        wau,
        mau,
        newRegistrations,
        returningPlayers,
      },
      retention: {
        onboardingCompletionRate: totalUsers > 0 ? Math.round((onboardingCompletedCount / totalUsers) * 100) : 0,
        d1ActiveRate: totalUsers > 0 ? Math.round((dau / totalUsers) * 100) : 0,
        d7ActiveRate: totalUsers > 0 ? Math.round((wau / totalUsers) * 100) : 0,
        d30ActiveRate: totalUsers > 0 ? Math.round((mau / totalUsers) * 100) : 0,
      },
      gameplay: {
        botBattlesCount,
        pvpMatchesCount,
        battlesPerActiveUser: mau > 0 ? Number(((botBattlesCount + pvpMatchesCount) / mau).toFixed(1)) : 0,
        modeBreakdown: modeAgg.map((m) => ({
          mode: m._id,
          count: m.count,
          avgRounds: Number((m.avgRounds ?? 0).toFixed(1)),
        })),
        attributeWinRates: attrAgg.map((a) => ({
          attribute: a._id,
          rounds: a.total,
          winRate: a.total > 0 ? Math.round((a.playerWins / a.total) * 100) : 0,
        })),
      },
      economy: {
        goldGenerated,
        goldSpent,
        netGoldFlow: goldGenerated - goldSpent,
        avgUserCoins: Math.round(avgStatsAgg[0]?.avgCoins ?? 0),
        avgUserShards: Math.round(avgStatsAgg[0]?.avgShards ?? 0),
        avgEpicPity: Number((avgStatsAgg[0]?.avgPity ?? 0).toFixed(1)),
        breakdown: econAgg.map((e) => ({
          type: e._id,
          netAmount: e.totalAmount,
          count: e.txCount,
        })),
      },
      progression: {
        avgLevel,
        totalOwnedEntries: invAgg[0]?.totalOwnedEntries ?? 0,
        avgCardLevel: Number((invAgg[0]?.avgCardLevel ?? 1).toFixed(2)),
      },
    });
  } catch (err) {
    next(err);
  }
});

const simSchema = z.object({
  dailyRewardGold: z.coerce.number().min(0).default(200),
  contractRewardGold: z.coerce.number().min(0).default(300),
  packPrice: z.coerce.number().min(50).default(500),
  epicRatePct: z.coerce.number().min(1).max(100).default(12),
  pityThreshold: z.coerce.number().min(1).max(50).default(10),
  upgradeBaseCost: z.coerce.number().min(10).default(100),
  avgMatchesPerDay: z.coerce.number().min(1).max(50).default(5),
  avgWinGold: z.coerce.number().min(10).default(90),
});

router.post("/simulate-economy", validateBody(simSchema), async (req, res, next) => {
  try {
    const input = req.body as z.infer<typeof simSchema>;
    const progCfg = await getProgressionConfig();

    const projectedDailyGoldIn =
      input.dailyRewardGold + input.contractRewardGold + input.avgMatchesPerDay * input.avgWinGold;
    const packsAffordablePerDay = Number((projectedDailyGoldIn / input.packPrice).toFixed(2));
    const expectedPacksForEpic = Math.min(
      input.pityThreshold,
      Math.round(100 / Math.max(1, input.epicRatePct))
    );
    const projectedDaysToEpic = Number(
      (expectedPacksForEpic / Math.max(0.1, packsAffordablePerDay)).toFixed(1)
    );
    const upgradeSinkEstimate = input.upgradeBaseCost * 2.5;
    const netDailySurplus = Math.round(projectedDailyGoldIn - input.packPrice - upgradeSinkEstimate);

    res.json({
      simulated: true,
      liveBaseline: {
        upgradeBaseCost: progCfg.cardUpgrades?.baseCost ?? 100,
        energyRegenMinutes: progCfg.energy?.regenIntervalMinutes ?? 5,
      },
      projection: {
        projectedDailyGoldIn,
        packsAffordablePerDay,
        expectedPacksForEpic,
        projectedDaysToEpic,
        netDailySurplus,
        inflationRisk:
          netDailySurplus > 500 ? "High" : netDailySurplus > 150 ? "Moderate" : "Balanced",
      },
    });
  } catch (err) {
    next(err);
  }
});

export const analyticsRouter = router;
