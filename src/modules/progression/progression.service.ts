import mongoose, { ClientSession } from "mongoose";
import { AppError } from "../../utils/errors.js";
import { DEFAULT_SPECIAL_ABILITIES_CONFIG } from "../../utils/specialAbilityEngine.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { AvatarModel, AvatarOwnershipModel } from "../users/avatar.model.js";
import { CardModel } from "../cards/card.model.js";
import { computeLevelFromExp, IUser, sanitizeUser, UserModel } from "../users/user.model.js";
import {
  IBotRankConfig,
  ILevelRewardTier,
  IProgressionConfig,
  IUpgradeThreshold,
  ProgressionConfigModel,
} from "./progression.model.js";

export type ActivityEnergyKey =
  | "normal_ai"
  | "intermediate_ai"
  | "advanced_ai"
  | "expert_ai"
  | "story"
  | "major_story"
  | "boss_story"
  | "tournament"
  | "survival"
  | "pvp"
  | "gang"
  | "offline_practice";

export const DEFAULT_PROGRESSION_CONFIG = {
  configKey: "default",
  expPerLevel: 100,
  levelGoldPerLevelScale: 0.12,
  levelRewardTiers: [
    { label: "Low", minGold: 30, maxGold: 50, probabilityWeight: 60, enabled: true },
    { label: "Medium", minGold: 60, maxGold: 95, probabilityWeight: 25, enabled: true },
    { label: "High", minGold: 110, maxGold: 160, probabilityWeight: 12, enabled: true },
    { label: "Very High", minGold: 180, maxGold: 260, probabilityWeight: 3, enabled: true },
  ],
  levelMilestoneRewards: [],
  botRanks: [
    {
      rankId: "beginner",
      name: "Beginner",
      requiredLevel: 1,
      description: "Entry-level club challengers.",
      difficulties: ["rookie"],
      botIds: [],
      enabled: true,
    },
    {
      rankId: "intermediate",
      name: "Intermediate",
      requiredLevel: 5,
      description: "Sharper tactical bots with stronger decks.",
      difficulties: ["pro"],
      botIds: [],
      enabled: true,
    },
    {
      rankId: "advanced",
      name: "Advanced",
      requiredLevel: 10,
      description: "High-attribute contenders.",
      difficulties: [],
      botIds: [],
      enabled: true,
    },
    {
      rankId: "expert",
      name: "Expert",
      requiredLevel: 20,
      description: "Elite club specialists.",
      difficulties: [],
      botIds: [],
      enabled: true,
    },
    {
      rankId: "super_expert",
      name: "Super Expert",
      requiredLevel: 50,
      description: "Master-tier challengers.",
      difficulties: [],
      botIds: [],
      enabled: true,
    },
    {
      rankId: "boss",
      name: "Boss",
      requiredLevel: 100,
      description: "Apex club bosses.",
      difficulties: ["boss"],
      botIds: [],
      enabled: true,
    },
  ],
  rarityUnlocks: [
    { rarity: "Common", requiredLevel: 1, marketAvailable: true, enabled: true },
    { rarity: "Rare", requiredLevel: 5, marketAvailable: true, enabled: true },
    { rarity: "Epic", requiredLevel: 15, marketAvailable: true, enabled: true },
    { rarity: "Legendary", requiredLevel: 30, marketAvailable: true, enabled: true },
  ],
  energy: {
    initialEnergy: 100,
    maxEnergy: 100,
    regenAmount: 1,
    regenIntervalMinutes: 5,
    regenEnabled: true,
    offlinePracticeFree: true,
    energyRateGold: 50,
    activityCosts: {
      normal_ai: 5,
      intermediate_ai: 8,
      advanced_ai: 12,
      expert_ai: 15,
      story: 10,
      major_story: 15,
      boss_story: 20,
      tournament: 15,
      survival: 10,
      pvp: 5,
      gang: 10,
    },
    bundles: [
      { id: "bundle-5", energy: 5, goldCost: 250, enabled: true },
      { id: "bundle-10", energy: 10, goldCost: 500, enabled: true },
      { id: "bundle-20", energy: 20, goldCost: 1000, enabled: true },
    ],
  },
  cardUpgrades: {
    thresholds: [
      { accountLevel: 1, maxCardLevel: 1 },
      { accountLevel: 10, maxCardLevel: 5 },
      { accountLevel: 20, maxCardLevel: 10 },
      { accountLevel: 30, maxCardLevel: 15 },
      { accountLevel: 50, maxCardLevel: 20 },
      { accountLevel: 100, maxCardLevel: 25 },
    ],
    baseCost: 100,
    costStep: 75,
    costOverrides: new Map<string, number>(),
    shardBaseCost: 15,
    shardCostStep: 15,
    shardCostOverrides: new Map<string, number>(),
  },
  scenes: [],
  specialAbilities: DEFAULT_SPECIAL_ABILITIES_CONFIG,
};

export async function getProgressionConfig(
  session?: ClientSession | null
): Promise<IProgressionConfig> {
  let cfg = await ProgressionConfigModel.findOne({ configKey: "default" }).session(
    session ?? null
  );
  if (!cfg) {
    cfg = await ProgressionConfigModel.create([DEFAULT_PROGRESSION_CONFIG], {
      session: session ?? undefined,
    }).then((docs) => docs[0]);
  }
  return cfg!;
}

/**
 * Computes account level & progress percentage from EXP without any max level cap.
 */
export function computeLevelWithConfig(exp: number, expPerLevel = 100) {
  const safePerLevel = Math.max(10, expPerLevel);
  const level = Math.max(1, Math.floor(Math.max(0, exp) / safePerLevel));
  const xpPct = Math.floor(((Math.max(0, exp) % safePerLevel) / safePerLevel) * 100);
  return { level, xpPct, expPerLevel: safePerLevel };
}

/**
 * Pure server-side energy regeneration calculation.
 * Preserves partial regeneration progress when intervals have not yet completed,
 * and never exceeds maxEnergy.
 */
export function calculateEnergyRegen(params: {
  currentEnergy: number;
  energyUpdatedAt: Date;
  now: Date;
  maxEnergy: number;
  regenAmount: number;
  regenIntervalMinutes: number;
  regenEnabled: boolean;
}): { energy: number; energyUpdatedAt: Date; nextRegenInSeconds: number } {
  const {
    currentEnergy,
    energyUpdatedAt,
    now,
    maxEnergy,
    regenAmount,
    regenIntervalMinutes,
    regenEnabled,
  } = params;

  const clampedCurrent = Math.max(0, currentEnergy);
  if (clampedCurrent >= maxEnergy) {
    return {
      energy: clampedCurrent,
      energyUpdatedAt: now,
      nextRegenInSeconds: 0,
    };
  }

  if (!regenEnabled || regenAmount <= 0 || regenIntervalMinutes <= 0) {
    return {
      energy: clampedCurrent,
      energyUpdatedAt,
      nextRegenInSeconds: 0,
    };
  }

  const intervalMs = regenIntervalMinutes * 60 * 1000;
  const elapsedMs = Math.max(0, now.getTime() - energyUpdatedAt.getTime());
  const intervals = Math.floor(elapsedMs / intervalMs);

  if (intervals <= 0) {
    const remainingMs = Math.max(0, intervalMs - elapsedMs);
    return {
      energy: clampedCurrent,
      energyUpdatedAt,
      nextRegenInSeconds: Math.ceil(remainingMs / 1000),
    };
  }

  const gained = intervals * regenAmount;
  const nextEnergy = Math.min(maxEnergy, clampedCurrent + gained);
  const nextUpdatedAt =
    nextEnergy >= maxEnergy
      ? now
      : new Date(energyUpdatedAt.getTime() + intervals * intervalMs);

  const remainingMs =
    nextEnergy >= maxEnergy
      ? 0
      : Math.max(0, intervalMs - (now.getTime() - nextUpdatedAt.getTime()));

  return {
    energy: nextEnergy,
    energyUpdatedAt: nextUpdatedAt,
    nextRegenInSeconds: Math.ceil(remainingMs / 1000),
  };
}

/**
 * Selects a weighted Gold reward for reaching `targetLevel`.
 * Supports deterministic `rollFn` for unit testing.
 */
export function rollWeightedLevelGold(
  targetLevel: number,
  tiers: ILevelRewardTier[],
  levelScale = 0.12,
  rollFn: () => number = Math.random
): { gold: number; tierLabel: string } {
  const activeTiers = tiers.filter((t) => t.enabled && t.probabilityWeight > 0);
  if (activeTiers.length === 0) {
    return { gold: 0, tierLabel: "None" };
  }

  const totalWeight = activeTiers.reduce((s, t) => s + t.probabilityWeight, 0);
  let cursor = Math.max(0, Math.min(0.999999, rollFn())) * totalWeight;
  let chosen = activeTiers[0];
  for (const tier of activeTiers) {
    cursor -= tier.probabilityWeight;
    if (cursor <= 0) {
      chosen = tier;
      break;
    }
  }

  const minG = Math.min(chosen.minGold, chosen.maxGold);
  const maxG = Math.max(chosen.minGold, chosen.maxGold);
  const baseRoll = minG + Math.floor(Math.max(0, Math.min(0.999999, rollFn())) * (maxG - minG + 1));
  const multiplier = 1 + Math.max(0, targetLevel - 1) * Math.max(0, levelScale);
  return {
    gold: Math.max(1, Math.round(baseRoll * multiplier)),
    tierLabel: chosen.label,
  };
}

export function getMaxCardLevelForAccount(
  accountLevel: number,
  thresholds: IUpgradeThreshold[]
): number {
  const sorted = [...thresholds].sort((a, b) => a.accountLevel - b.accountLevel);
  let maxCardLvl = 1;
  for (const t of sorted) {
    if (accountLevel >= t.accountLevel) {
      maxCardLvl = Math.max(maxCardLvl, t.maxCardLevel);
    }
  }
  return maxCardLvl;
}

export function getCardUpgradeCost(
  nextCardLevel: number,
  cfg: { baseCost: number; costStep: number; costOverrides?: Map<string, number> | Record<string, number> }
): number {
  const key = String(nextCardLevel);
  const override =
    cfg.costOverrides instanceof Map
      ? cfg.costOverrides.get(key)
      : cfg.costOverrides?.[key];
  if (typeof override === "number" && override >= 0) {
    return override;
  }
  return Math.max(1, Math.round(cfg.baseCost + Math.max(0, nextCardLevel - 2) * cfg.costStep));
}

/** Returns the shard cost required to upgrade a card to `nextCardLevel`. */
export function getCardUpgradeShardCost(
  nextCardLevel: number,
  cfg: {
    shardBaseCost?: number;
    shardCostStep?: number;
    shardCostOverrides?: Map<string, number> | Record<string, number>;
  }
): number {
  const key = String(nextCardLevel);
  const override =
    cfg.shardCostOverrides instanceof Map
      ? cfg.shardCostOverrides.get(key)
      : cfg.shardCostOverrides?.[key];
  if (typeof override === "number" && override >= 0) {
    return override;
  }
  const base = cfg.shardBaseCost ?? 15;
  const step = cfg.shardCostStep ?? 15;
  return Math.max(1, Math.round(base + Math.max(0, nextCardLevel - 2) * step));
}

export function getBotRequiredRank(
  bot: { id?: string; _id?: mongoose.Types.ObjectId; difficulty?: string; rankId?: string },
  botRanks: IBotRankConfig[]
): { rankName: string; requiredLevel: number } {
  const activeRanks = botRanks.filter((r) => r.enabled);
  const botIdStr = bot.id ?? bot._id?.toString() ?? "";

  const byBotId = activeRanks.find((r) => r.botIds.includes(botIdStr));
  if (byBotId) {
    return { rankName: byBotId.name, requiredLevel: byBotId.requiredLevel };
  }

  if (bot.rankId) {
    const byRankId = activeRanks.find((r) => r.rankId === bot.rankId);
    if (byRankId) return { rankName: byRankId.name, requiredLevel: byRankId.requiredLevel };
  }

  const diff = bot.difficulty ?? "rookie";
  const byDiff = activeRanks.find((r) => r.difficulties.includes(diff));
  if (byDiff) {
    return { rankName: byDiff.name, requiredLevel: byDiff.requiredLevel };
  }

  return { rankName: "Beginner", requiredLevel: 1 };
}

export function getRarityRequiredLevel(
  rarity: string,
  rarityUnlocks: IProgressionConfig["rarityUnlocks"]
): { allowed: boolean; requiredLevel: number; reason?: string } {
  const rule = rarityUnlocks.find(
    (r) => r.rarity.toLowerCase() === rarity.toLowerCase()
  );
  if (!rule) return { allowed: true, requiredLevel: 1 };
  if (!rule.enabled || !rule.marketAvailable) {
    return {
      allowed: false,
      requiredLevel: rule.requiredLevel,
      reason: `${rarity} cards are currently disabled in the market`,
    };
  }
  return { allowed: true, requiredLevel: rule.requiredLevel };
}

/**
 * Safely migrates/initializes energy & levelRewardClaimedUpTo on existing users
 * and applies any elapsed server-side energy regeneration.
 */
export async function syncUserEnergyAndProgression(
  userId: string,
  session?: ClientSession | null
): Promise<{
  user: IUser;
  config: IProgressionConfig;
  nextRegenInSeconds: number;
}> {
  const config = await getProgressionConfig(session);
  const user = await UserModel.findById(userId).session(session ?? null);
  if (!user) throw new AppError("User not found", 404);

  const now = new Date();
  let dirty = false;

  if (typeof user.energy !== "number" || Number.isNaN(user.energy)) {
    user.energy = config.energy.initialEnergy;
    user.energyUpdatedAt = now;
    dirty = true;
  }
  if (!user.energyUpdatedAt) {
    user.energyUpdatedAt = now;
    dirty = true;
  }

  const currentLevel = computeLevelWithConfig(user.exp, config.expPerLevel).level;
  if (
    typeof user.levelRewardClaimedUpTo !== "number" ||
    user.levelRewardClaimedUpTo < 1
  ) {
    // Existing users start with their current level marked claimed to prevent retroactive exploits
    user.levelRewardClaimedUpTo = currentLevel;
    dirty = true;
  }

  const regen = calculateEnergyRegen({
    currentEnergy: user.energy,
    energyUpdatedAt: user.energyUpdatedAt,
    now,
    maxEnergy: config.energy.maxEnergy,
    regenAmount: config.energy.regenAmount,
    regenIntervalMinutes: config.energy.regenIntervalMinutes,
    regenEnabled: config.energy.regenEnabled,
  });

  if (
    regen.energy !== user.energy ||
    regen.energyUpdatedAt.getTime() !== user.energyUpdatedAt.getTime()
  ) {
    user.energy = regen.energy;
    user.energyUpdatedAt = regen.energyUpdatedAt;
    dirty = true;
  }

  if (dirty) {
    await user.save({ session: session ?? undefined });
  }

  return { user, config, nextRegenInSeconds: regen.nextRegenInSeconds };
}

/**
 * Grants EXP to a user, checks for level-ups, rolls weighted Gold rewards for each
 * newly reached level (preventing duplicate claims via levelRewardClaimedUpTo),
 * and logs a `level_reward` EconomyTransaction.
 */
export async function grantExpWithLevelRewards(params: {
  user: IUser;
  expGain: number;
  config: IProgressionConfig;
  session?: ClientSession | null;
  referenceId?: string;
}): Promise<{
  leveledUpTo: number | null;
  levelGoldAwarded: number;
  levelRewardDetails: { level: number; gold: number; tier: string; gifts?: { type: "card" | "avatar"; name: string; quantity: number }[] }[];
}> {
  const { user, expGain, config, session, referenceId } = params;
  if (expGain > 0) {
    user.exp += expGain;
  }
  const { level: newLevel } = computeLevelWithConfig(user.exp, config.expPerLevel);
  user.level = newLevel;

  const claimedUpTo = Math.max(1, user.levelRewardClaimedUpTo ?? 1);
  if (newLevel <= claimedUpTo) {
    return { leveledUpTo: null, levelGoldAwarded: 0, levelRewardDetails: [] };
  }

  let totalGold = 0;
  const details: { level: number; gold: number; tier: string; gifts?: { type: "card" | "avatar"; name: string; quantity: number }[] }[] = [];
  for (let lvl = claimedUpTo + 1; lvl <= newLevel; lvl++) {
    const rolled = rollWeightedLevelGold(
      lvl,
      config.levelRewardTiers,
      config.levelGoldPerLevelScale
    );
    totalGold += rolled.gold;
    const detail: { level: number; gold: number; tier: string; gifts?: { type: "card" | "avatar"; name: string; quantity: number }[] } = { level: lvl, gold: rolled.gold, tier: rolled.tierLabel, gifts: [] };
    const milestoneRewards = (config.levelMilestoneRewards ?? []).filter((r: any) => r.enabled && r.level === lvl);
    for (const reward of milestoneRewards) {
      if (reward.type === "gold") {
        const amount = Math.max(0, Number(reward.quantity) || 0);
        totalGold += amount;
        detail.gold += amount;
      } else if (reward.type === "card" && reward.cardId && await CardModel.exists({ _id: reward.cardId, active: true })) {
        await InventoryModel.findOneAndUpdate(
          { userId: user._id, cardId: reward.cardId },
          { $inc: { quantity: Math.max(1, reward.quantity || 1) }, $setOnInsert: { userId: user._id, cardId: reward.cardId } },
          { upsert: true, new: true, session: session ?? undefined }
        );
        const card = await CardModel.findById(reward.cardId).select("name").session(session ?? null);
        detail.gifts!.push({ type: "card", name: card?.name ?? "Character Card", quantity: Math.max(1, reward.quantity || 1) });
      } else if (reward.type === "avatar" && reward.avatarId && await AvatarModel.exists({ _id: reward.avatarId, active: true })) {
        await AvatarOwnershipModel.updateOne(
          { userId: user._id, avatarId: reward.avatarId },
          { $setOnInsert: { userId: user._id, avatarId: reward.avatarId } },
          { upsert: true, session: session ?? undefined }
        );
        const avatar = await AvatarModel.findById(reward.avatarId).select("name").session(session ?? null);
        detail.gifts!.push({ type: "avatar", name: avatar?.name ?? "Avatar", quantity: 1 });
      }
    }
    if (!detail.gifts!.length) delete detail.gifts;
    details.push(detail);
  }

  user.levelRewardClaimedUpTo = newLevel;
  if (totalGold > 0) {
    user.coins += totalGold;
    await EconomyTransactionModel.create(
      [
        {
          userId: user._id,
          type: "level_reward",
          amount: totalGold,
          balanceAfter: user.coins,
          description: `Reached Account Level ${newLevel} (+${totalGold}G)`,
          referenceId: referenceId ?? `lvl-${newLevel}`,
        },
      ],
      session ? { session } : undefined
    );
  }

  return {
    leveledUpTo: newLevel,
    levelGoldAwarded: totalGold,
    levelRewardDetails: details,
  };
}

/**
 * Resolves the Energy cost for an activity and deducts it atomically.
 * Offline practice is free when `offlinePracticeFree` is enabled.
 */
export async function deductActivityEnergy(params: {
  userId: string;
  activity: ActivityEnergyKey;
  description: string;
  referenceId?: string;
}): Promise<{
  energyCost: number;
  remainingEnergy: number;
  nextRegenInSeconds: number;
}> {
  const { userId, activity, description, referenceId } = params;
  return withOptionalTransaction(async (session) => {
    const { user, config, nextRegenInSeconds } = await syncUserEnergyAndProgression(
      userId,
      session
    );

    if (activity === "offline_practice" && config.energy.offlinePracticeFree) {
      return {
        energyCost: 0,
        remainingEnergy: user.energy,
        nextRegenInSeconds,
      };
    }

    const costMap = config.energy.activityCosts as Record<string, number>;
    const cost = activity === "offline_practice" ? 0 : Math.max(0, costMap[activity] ?? 5);
    if (cost === 0) {
      return {
        energyCost: 0,
        remainingEnergy: user.energy,
        nextRegenInSeconds,
      };
    }

    const updated = await UserModel.findOneAndUpdate(
      { _id: userId, energy: { $gte: cost } },
      { $inc: { energy: -cost } },
      { new: true, session: session ?? undefined }
    );
    if (!updated) {
      throw new AppError(
        `Insufficient Energy: ${cost} Energy required (you have ${user.energy}/${config.energy.maxEnergy}).`,
        400
      );
    }

    await EconomyTransactionModel.create(
      [
        {
          userId: updated._id,
          type: "energy_spend",
          amount: -cost,
          balanceAfter: updated.energy,
          description,
          referenceId,
        },
      ],
      session ? { session } : undefined
    );

    const postRegen = calculateEnergyRegen({
      currentEnergy: updated.energy,
      energyUpdatedAt: updated.energyUpdatedAt ?? new Date(),
      now: new Date(),
      maxEnergy: config.energy.maxEnergy,
      regenAmount: config.energy.regenAmount,
      regenIntervalMinutes: config.energy.regenIntervalMinutes,
      regenEnabled: config.energy.regenEnabled,
    });

    return {
      energyCost: cost,
      remainingEnergy: updated.energy,
      nextRegenInSeconds: postRegen.nextRegenInSeconds,
    };
  });
}

export function buildProgressionSummary(
  user: IUser,
  config: IProgressionConfig,
  nextRegenInSeconds: number
) {
  const { level, xpPct, expPerLevel } = computeLevelWithConfig(
    user.exp,
    config.expPerLevel
  );
  const unlockedRanks = config.botRanks
    .filter((r) => r.enabled && level >= r.requiredLevel)
    .map((r) => r.name);
  const unlockedRarities = config.rarityUnlocks
    .filter((r) => r.enabled && r.marketAvailable && level >= r.requiredLevel)
    .map((r) => r.rarity);

  return {
    user: {
      ...sanitizeUser(user),
      level,
      xpPct,
      energy: user.energy ?? config.energy.initialEnergy,
      maxEnergy: config.energy.maxEnergy,
      nextRegenInSeconds,
    },
    progression: {
      expPerLevel,
      expIntoLevel: Math.max(0, user.exp % expPerLevel),
      expForNextLevel: expPerLevel,
      nextLevelTotalExp: user.exp + (expPerLevel - (user.exp % expPerLevel)),
      nextLevelExpRemaining: expPerLevel - (user.exp % expPerLevel),
      maxCardLevel: getMaxCardLevelForAccount(level, config.cardUpgrades.thresholds),
      unlockedBotRanks: unlockedRanks,
      highestBotRank: unlockedRanks[unlockedRanks.length - 1] ?? "Beginner",
      unlockedRarities,
      highestRarity: unlockedRarities[unlockedRarities.length - 1] ?? "Common",
      specialAbilities: config.specialAbilities ?? DEFAULT_SPECIAL_ABILITIES_CONFIG,
    },
  };
}
