import { Router } from "express";
import { z } from "zod";
import { AuthedRequest, requireAdmin, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { CardModel } from "../cards/card.model.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { UserModel } from "../users/user.model.js";
import { AvatarModel } from "../users/avatar.model.js";
import { BotModel } from "../bots/bot.model.js";
import {
  IdempotencyRecordModel,
  ProgressionConfigModel,
} from "./progression.model.js";
import {
  buildProgressionSummary,
  computeLevelWithConfig,
  getCardUpgradeShardCost,
  getMaxCardLevelForAccount,
  getProgressionConfig,
  syncUserEnergyAndProgression,
} from "./progression.service.js";

const router = Router();

const buyEnergySchema = z.object({
  bundleId: z.string().min(1),
  idempotencyKey: z.string().max(80).optional(),
});

const upgradeCardSchema = z.object({
  cardId: z.string().min(1),
  idempotencyKey: z.string().max(80).optional(),
});

const adminConfigSchema = z.object({
  expPerLevel: z.number().int().min(10).max(10000),
  levelGoldPerLevelScale: z.number().min(0).max(5),
  levelMilestoneRewards: z.array(z.object({ level: z.number().int().min(2), type: z.enum(["gold", "card", "avatar"]), quantity: z.number().int().min(1).max(100000).default(1), cardId: z.string().optional(), avatarId: z.string().optional(), enabled: z.boolean().default(true) })).default([]),
  levelRewardTiers: z
    .array(
      z.object({
        label: z.string().min(1).max(40),
        minGold: z.number().int().min(0),
        maxGold: z.number().int().min(0),
        probabilityWeight: z.number().min(0).max(1000),
        enabled: z.boolean(),
      })
    )
    .min(1),
  botRanks: z
    .array(
      z.object({
        rankId: z.string().min(1).max(40),
        name: z.string().min(1).max(50),
        requiredLevel: z.number().int().min(1),
        description: z.string().max(200).default(""),
        difficulties: z.array(z.string()).default([]),
        botIds: z.array(z.string()).default([]),
        showcaseBotId: z.string().optional().default(""),
        enabled: z.boolean(),
      })
    )
    .min(1),
  rarityUnlocks: z
    .array(
      z.object({
        rarity: z.string().min(1).max(40),
        requiredLevel: z.number().int().min(1),
        marketAvailable: z.boolean(),
        showcaseCardId: z.string().optional().default(""),
        enabled: z.boolean(),
      })
    )
    .min(1),
  energy: z.object({
    initialEnergy: z.number().int().min(1).max(1000),
    maxEnergy: z.number().int().min(1).max(1000),
    regenAmount: z.number().int().min(0).max(100),
    regenIntervalMinutes: z.number().int().min(1).max(120),
    regenEnabled: z.boolean(),
    offlinePracticeFree: z.boolean(),
    energyRateGold: z.number().int().min(1).max(10000),
    activityCosts: z.object({
      normal_ai: z.number().int().min(0),
      intermediate_ai: z.number().int().min(0),
      advanced_ai: z.number().int().min(0),
      expert_ai: z.number().int().min(0),
      story: z.number().int().min(0),
      major_story: z.number().int().min(0),
      boss_story: z.number().int().min(0),
      tournament: z.number().int().min(0),
      survival: z.number().int().min(0),
      pvp: z.number().int().min(0),
      gang: z.number().int().min(0),
    }),
    bundles: z.array(
      z.object({
        id: z.string().min(1),
        energy: z.number().int().min(1).max(1000),
        goldCost: z.number().int().min(1).max(1000000),
        enabled: z.boolean(),
      })
    ),
  }),
  cardUpgrades: z.object({
    thresholds: z
      .array(
        z.object({
          accountLevel: z.number().int().min(1),
          maxCardLevel: z.number().int().min(1),
        })
      )
      .min(1),
    baseCost: z.number().int().min(1).max(100000),
    costStep: z.number().int().min(0).max(100000),
    costOverrides: z.record(z.string(), z.number().int().min(0)).default({}),
    shardBaseCost: z.number().int().min(1).max(10000).default(15),
    shardCostStep: z.number().int().min(0).max(10000).default(15),
    shardCostOverrides: z.record(z.string(), z.number().int().min(0)).default({}),
  }),
  scenes: z.array(
    z.object({
      sceneId: z.string().min(1),
      name: z.string().min(1).max(80),
      cardId: z.string().min(1),
      category: z.enum(["victory", "defeat", "other"]),
      requiredCardLevel: z.number().int().min(1),
      assetUrl: z.string().min(1),
      enabled: z.boolean(),
    })
  ),
  specialAbilities: z
    .object({
      enabled: z.boolean().default(true),
      chargeOnWin: z.number().int().min(0).max(100).default(35),
      chargeOnLoss: z.number().int().min(0).max(100).default(20),
      chargeOnDraw: z.number().int().min(0).max(100).default(15),
      chargeOnBigDiffBonus: z.number().int().min(0).max(100).default(15),
      bigDiffThreshold: z.number().int().min(1).max(99).default(10),
      maxBonusDamage: z.number().int().min(1).max(15).default(6),
    })
    .optional(),
});

router.get("/summary", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { user, config, nextRegenInSeconds } = await syncUserEnergyAndProgression(
      req.auth!.userId
    );
    const summary = buildProgressionSummary(user, config, nextRegenInSeconds);
    const activeMilestones = (config.levelMilestoneRewards ?? []).filter((reward: any) => reward.enabled);
    const cardIds = activeMilestones.filter((reward: any) => reward.type === "card" && reward.cardId).map((reward: any) => reward.cardId);
    const avatarIds = activeMilestones.filter((reward: any) => reward.type === "avatar" && reward.avatarId).map((reward: any) => reward.avatarId);
    const showcaseCardIds = (config.rarityUnlocks ?? []).map((r: any) => r.showcaseCardId).filter(Boolean);
    const showcaseBotIds = (config.botRanks ?? []).map((r: any) => r.showcaseBotId || r.botIds?.[0]).filter(Boolean);
    const featuredRarities = (config.rarityUnlocks ?? []).map((r: any) => r.rarity).filter(Boolean);
    const [milestoneCards, milestoneAvatars, showcaseCards, showcaseBots] = await Promise.all([
      cardIds.length ? CardModel.find({ _id: { $in: cardIds }, active: true }).select("_id name portraitUrl rarity").lean() : [],
      avatarIds.length ? AvatarModel.find({ _id: { $in: avatarIds }, active: true }).select("_id name imageUrl").lean() : [],
      CardModel.find({ $or: [{ _id: { $in: showcaseCardIds } }, { rarity: { $in: featuredRarities } }], active: true }).select("_id name portraitUrl rarity").sort({ overall: -1 }).lean(),
      showcaseBotIds.length ? BotModel.find({ _id: { $in: showcaseBotIds }, active: true }).select("_id name title avatarUrl bannerUrl").lean() : [],
    ]);
    const cardById = new Map((milestoneCards as any[]).map((card) => [String(card._id), card]));
    const avatarById = new Map((milestoneAvatars as any[]).map((avatar) => [String(avatar._id), avatar]));
    const showcaseCardById = new Map((showcaseCards as any[]).map((card) => [String(card._id), card]));
    const showcaseBotById = new Map((showcaseBots as any[]).map((bot) => [String(bot._id), bot]));
    res.json({
      ...summary,
      energyBundles: config.energy.bundles.filter((b) => b.enabled),
      botRanks: config.botRanks.filter((r) => r.enabled).map((r: any) => {
        const bot: any = showcaseBotById.get(String(r.showcaseBotId || r.botIds?.[0] || ""));
        return { ...(r.toObject?.() ?? r), showcase: bot ? { id: String(bot._id), name: bot.name, title: bot.title, imageUrl: bot.bannerUrl || bot.avatarUrl } : null };
      }),
      rarityUnlocks: config.rarityUnlocks.filter((r) => r.enabled).map((r: any) => {
        const card: any = (r.showcaseCardId ? showcaseCardById.get(String(r.showcaseCardId)) : undefined) ?? (showcaseCards as any[]).find((item) => String(item.rarity).toLowerCase() === String(r.rarity).toLowerCase());
        return { ...(r.toObject?.() ?? r), showcase: card ? { id: String(card._id), name: card.name, imageUrl: card.portraitUrl, rarity: card.rarity } : null };
      }),
      levelMilestoneRewards: activeMilestones.map((reward: any, index: number) => {
        const card = reward.cardId ? cardById.get(String(reward.cardId)) : undefined;
        const avatar = reward.avatarId ? avatarById.get(String(reward.avatarId)) : undefined;
        return {
          id: `${reward.level}-${reward.type}-${reward.cardId ?? reward.avatarId ?? index}`,
          level: reward.level,
          type: reward.type,
          quantity: reward.quantity ?? 1,
          enabled: reward.enabled,
          cardName: card?.name,
          avatarName: avatar?.name,
          imageUrl: card?.portraitUrl ?? avatar?.imageUrl,
        };
      }),
      activityCosts: config.energy.activityCosts,
      offlinePracticeFree: config.energy.offlinePracticeFree,
      upgradeThresholds: config.cardUpgrades.thresholds,
    });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/energy/buy",
  requireAuth,
  validateBody(buyEnergySchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const { bundleId, idempotencyKey } = req.body as z.infer<typeof buyEnergySchema>;
      const userId = req.auth!.userId;

      if (idempotencyKey) {
        const existing = await IdempotencyRecordModel.findOne({
          userId,
          actionType: "energy_buy",
          idempotencyKey,
        });
        if (existing?.responseJson) {
          res.json(existing.responseJson);
          return;
        }
      }

      const result = await withOptionalTransaction(async (session) => {
        const { user, config, nextRegenInSeconds } = await syncUserEnergyAndProgression(
          userId,
          session
        );
        const bundle = config.energy.bundles.find((b) => b.id === bundleId && b.enabled);
        if (!bundle) {
          throw new AppError("Energy bundle not found or disabled", 404);
        }

        if (user.energy + bundle.energy > config.energy.maxEnergy) {
          throw new AppError(
            `Cannot exceed maximum Energy (${config.energy.maxEnergy}). You currently have ${user.energy}.`,
            400
          );
        }

        // Deduct Gold & credit Energy atomically; DO NOT reset energyUpdatedAt
        const updatedUser = await UserModel.findOneAndUpdate(
          {
            _id: userId,
            coins: { $gte: bundle.goldCost },
            energy: { $lte: config.energy.maxEnergy - bundle.energy },
          },
          {
            $inc: {
              coins: -bundle.goldCost,
              energy: bundle.energy,
            },
          },
          { new: true, session: session ?? undefined }
        );

        if (!updatedUser) {
          throw new AppError(
            `Insufficient Gold (${bundle.goldCost}G required) or Energy cap reached`,
            400
          );
        }

        await EconomyTransactionModel.create(
          [
            {
              userId: updatedUser._id,
              type: "energy_buy",
              amount: -bundle.goldCost,
              balanceAfter: updatedUser.coins,
              description: `Purchased +${bundle.energy} Energy (${bundle.goldCost}G)`,
              referenceId: bundle.id,
            },
          ],
          session ? { session } : undefined
        );

        const summary = buildProgressionSummary(updatedUser, config, nextRegenInSeconds);
        const payload = {
          ...summary,
          purchasedEnergy: bundle.energy,
          goldSpent: bundle.goldCost,
        };

        if (idempotencyKey) {
          await IdempotencyRecordModel.create(
            [
              {
                userId: updatedUser._id,
                actionType: "energy_buy",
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
  "/cards/upgrade",
  requireAuth,
  validateBody(upgradeCardSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const { cardId, idempotencyKey } = req.body as z.infer<typeof upgradeCardSchema>;
      const userId = req.auth!.userId;

      if (idempotencyKey) {
        const existing = await IdempotencyRecordModel.findOne({
          userId,
          actionType: "card_upgrade",
          idempotencyKey,
        });
        if (existing?.responseJson) {
          res.json(existing.responseJson);
          return;
        }
      }

      const result = await withOptionalTransaction(async (session) => {
        const { user, config, nextRegenInSeconds } = await syncUserEnergyAndProgression(
          userId,
          session
        );
        const accountLevel = computeLevelWithConfig(user.exp, config.expPerLevel).level;
        const maxCardLevel = getMaxCardLevelForAccount(
          accountLevel,
          config.cardUpgrades.thresholds
        );

        const inv = await InventoryModel.findOne({
          userId,
          cardId,
          quantity: { $gt: 0 },
        }).session(session ?? null);

        if (!inv) {
          throw new AppError("You do not own this card", 404);
        }

        const currentLevel = inv.cardLevel ?? 1;
        if (currentLevel >= maxCardLevel) {
          throw new AppError(
            `Card is at max permitted level (${currentLevel}/${maxCardLevel}) for Account Level ${accountLevel}. Level up your account to unlock higher upgrades.`,
            403
          );
        }

        const nextLevel = currentLevel + 1;
        const shardCost = getCardUpgradeShardCost(nextLevel, config.cardUpgrades);

        const updatedUser = await UserModel.findOneAndUpdate(
          { _id: userId, shards: { $gte: shardCost } },
          { $inc: { shards: -shardCost } },
          { new: true, session: session ?? undefined }
        );
        if (!updatedUser) {
          throw new AppError(`Insufficient Shards (${shardCost} Shards required)`, 400);
        }

        const existingUnlocked = new Set(inv.unlockedSceneIds ?? []);
        const newlyUnlockedScenes = config.scenes.filter(
          (s) =>
            s.enabled &&
            s.cardId === cardId &&
            s.requiredCardLevel <= nextLevel &&
            !existingUnlocked.has(s.sceneId)
        );
        const newSceneIds = newlyUnlockedScenes.map((s) => s.sceneId);

        const updatedInv = await InventoryModel.findOneAndUpdate(
          {
            _id: inv._id,
            $or: [{ cardLevel: currentLevel }, { cardLevel: { $exists: false } }],
          },
          {
            $set: { cardLevel: nextLevel },
            $addToSet: { unlockedSceneIds: { $each: newSceneIds } },
            $push: {
              upgradeHistory: {
                fromLevel: currentLevel,
                toLevel: nextLevel,
                goldCost: 0,
                shardCost,
                upgradedAt: new Date(),
              },
            },
          },
          { new: true, session: session ?? undefined }
        );
        if (!updatedInv) {
          throw new AppError("Concurrent card upgrade detected; please retry", 409);
        }

        const card = await CardModel.findById(cardId).select("name").session(session ?? null);
        await EconomyTransactionModel.create(
          [
            {
              userId: updatedUser._id,
              type: "card_upgrade",
              amount: 0,
              balanceAfter: updatedUser.coins,
              cardName: card?.name ?? "Character Card",
              description: `Upgraded ${card?.name ?? "Card"} to Lv.${nextLevel} (-${shardCost} Shards)`,
              referenceId: cardId,
            },
          ],
          session ? { session } : undefined
        );

        const nextUpgradeCost =
          nextLevel < maxCardLevel
            ? getCardUpgradeShardCost(nextLevel + 1, config.cardUpgrades)
            : null;

        const summary = buildProgressionSummary(updatedUser, config, nextRegenInSeconds);
        const payload = {
          ...summary,
          cardId,
          cardLevel: nextLevel,
          maxCardLevel,
          goldSpent: 0,
          shardSpent: shardCost,
          nextUpgradeCost,
          unlockedSceneIds: updatedInv.unlockedSceneIds ?? [],
          newlyUnlockedScenes,
        };

        if (idempotencyKey) {
          await IdempotencyRecordModel.create(
            [
              {
                userId: updatedUser._id,
                actionType: "card_upgrade",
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

router.get("/scenes", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const [config, ownedItems] = await Promise.all([
      getProgressionConfig(),
      InventoryModel.find({ userId, quantity: { $gt: 0 } })
        .populate("cardId", "name portraitUrl rarity")
        .lean(),
    ]);

    const ownedMap = new Map(
      ownedItems
        .filter((i: any) => i.cardId)
        .map((i: any) => [
          i.cardId._id.toString(),
          {
            cardId: i.cardId._id.toString(),
            cardName: i.cardId.name,
            portraitUrl: i.cardId.portraitUrl,
            cardLevel: i.cardLevel ?? 1,
            unlockedSceneIds: new Set<string>(i.unlockedSceneIds ?? []),
          },
        ])
    );

    const characters = Array.from(ownedMap.values()).map((char) => {
      const charScenes = config.scenes
        .filter((s) => s.enabled && s.cardId === char.cardId)
        .map((s) => {
          const unlocked = char.unlockedSceneIds.has(s.sceneId);
          return {
            sceneId: s.sceneId,
            name: s.name,
            category: s.category,
            requiredCardLevel: s.requiredCardLevel,
            unlocked,
            assetUrl: unlocked ? s.assetUrl : null,
          };
        });

      return {
        cardId: char.cardId,
        cardName: char.cardName,
        portraitUrl: char.portraitUrl,
        cardLevel: char.cardLevel,
        scenes: charScenes,
      };
    });

    res.json({ characters });
  } catch (err) {
    next(err);
  }
});

/* ── ADMIN ENDPOINTS ── */

router.get("/admin/config", requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const config = await getProgressionConfig();
    const raw = config.toObject();
    res.json({
      config: {
        ...raw,
        cardUpgrades: {
          ...raw.cardUpgrades,
          shardBaseCost: raw.cardUpgrades?.shardBaseCost ?? 15,
          shardCostStep: raw.cardUpgrades?.shardCostStep ?? 15,
          costOverrides:
            config.cardUpgrades.costOverrides instanceof Map
              ? Object.fromEntries(config.cardUpgrades.costOverrides.entries())
              : raw.cardUpgrades?.costOverrides ?? {},
          shardCostOverrides:
            config.cardUpgrades.shardCostOverrides instanceof Map
              ? Object.fromEntries(config.cardUpgrades.shardCostOverrides.entries())
              : raw.cardUpgrades?.shardCostOverrides ?? {},
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

router.put(
  "/admin/config",
  requireAuth,
  requireAdmin,
  validateBody(adminConfigSchema),
  async (req, res, next) => {
    try {
      const body = req.body as z.infer<typeof adminConfigSchema>;
      for (const tier of body.levelRewardTiers) {
        if (tier.maxGold < tier.minGold) {
          throw new AppError(`Reward tier "${tier.label}" has maxGold < minGold`, 400);
        }
      }
      for (const reward of body.levelMilestoneRewards ?? []) {
        if (reward.type === "card") {
          if (!reward.cardId || !(await CardModel.exists({ _id: reward.cardId, active: true }))) {
            throw new AppError(`Select an active card for the Level ${reward.level} gift.`, 400);
          }
        }
        if (reward.type === "avatar") {
          if (!reward.avatarId || !(await AvatarModel.exists({ _id: reward.avatarId, active: true }))) {
            throw new AppError(`Select an active avatar for the Level ${reward.level} gift.`, 400);
          }
        }
      }
      if (body.energy.initialEnergy > body.energy.maxEnergy) {
        throw new AppError("Initial Energy cannot exceed Maximum Energy", 400);
      }

      const updated = await ProgressionConfigModel.findOneAndUpdate(
        { configKey: "default" },
        {
          $set: {
            expPerLevel: body.expPerLevel,
            levelGoldPerLevelScale: body.levelGoldPerLevelScale,
            levelRewardTiers: body.levelRewardTiers,
            levelMilestoneRewards: body.levelMilestoneRewards,
            botRanks: body.botRanks,
            rarityUnlocks: body.rarityUnlocks,
            energy: body.energy,
            cardUpgrades: {
              thresholds: body.cardUpgrades.thresholds,
              baseCost: body.cardUpgrades.baseCost,
              costStep: body.cardUpgrades.costStep,
              costOverrides: body.cardUpgrades.costOverrides,
              shardBaseCost: body.cardUpgrades.shardBaseCost,
              shardCostStep: body.cardUpgrades.shardCostStep,
              shardCostOverrides: body.cardUpgrades.shardCostOverrides,
            },
            scenes: body.scenes,
            ...(body.specialAbilities ? { specialAbilities: body.specialAbilities } : {}),
          },
        },
        { new: true, upsert: true }
      );

      const raw = updated.toObject();
      res.json({
        config: {
          ...raw,
          cardUpgrades: {
            ...raw.cardUpgrades,
            shardBaseCost: raw.cardUpgrades?.shardBaseCost ?? 15,
            shardCostStep: raw.cardUpgrades?.shardCostStep ?? 15,
            costOverrides:
              updated.cardUpgrades.costOverrides instanceof Map
                ? Object.fromEntries(updated.cardUpgrades.costOverrides.entries())
                : raw.cardUpgrades?.costOverrides ?? {},
            shardCostOverrides:
              updated.cardUpgrades.shardCostOverrides instanceof Map
                ? Object.fromEntries(updated.cardUpgrades.shardCostOverrides.entries())
                : raw.cardUpgrades?.shardCostOverrides ?? {},
          },
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

export const progressionRouter = router;
