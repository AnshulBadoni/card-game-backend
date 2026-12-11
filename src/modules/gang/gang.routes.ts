import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { AuthedRequest, requireAdmin, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { CardModel } from "../cards/card.model.js";
import { recordDailyContractEvents } from "../daily-contracts/dailyContracts.service.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { sanitizeUser, UserModel } from "../users/user.model.js";
import {
  deductActivityEnergy,
  getProgressionConfig,
  grantExpWithLevelRewards,
} from "../progression/progression.service.js";
import { GangOutcomeStoryModel } from "./gang-story.model.js";
import {
  GangCardConfigModel,
  GangEnemyModel,
  GangMatchModel,
  GangPlayerProgressModel,
  GangStageModel,
  IGangEnemy,
  IGangMatch,
  IGangStage,
} from "./gang.model.js";
import { ensureGangModeSeeded, getDefaultGangCardConfig } from "./gang.seed.js";
import {
  activateUnitAbility,
  advanceGangMatchToNow,
  GANG_ABILITIES,
} from "./gang.simulation.js";

const router = Router();

let seededOnce = false;
async function ensureSeeded() {
  if (seededOnce) return;
  await ensureGangModeSeeded();
  seededOnce = true;
}

const startMatchSchema = z.object({
  stageId: z.string().min(1),
  deckCardIds: z.array(z.string().min(1)).min(1).max(6),
});

const deploySchema = z.object({
  cardId: z.string().min(1),
  lane: z.number().int().min(0).max(4),
  col: z.number().int().min(0).max(6), // player deployment columns 0..6
  actionKey: z.string().max(64).optional(),
});

const abilitySchema = z.object({
  unitId: z.string().min(1),
  actionKey: z.string().max(64).optional(),
});

const speedSchema = z.object({
  speed: z.union([z.literal(1), z.literal(2)]),
});

const adminEnemySchema = z.object({
  name: z.string().min(2).max(60),
  archetype: z.enum([
    "runner",
    "gang_member",
    "bruiser",
    "shield_carrier",
    "ranged_attacker",
    "saboteur",
    "elite_gang_member",
    "boss",
  ]),
  maxHp: z.number().int().min(10).max(50000),
  damage: z.number().int().min(0).max(5000),
  moveSpeed: z.number().min(0.05).max(3.0),
  attackSpeed: z.number().min(0.1).max(5.0),
  attackRange: z.number().min(0.2).max(8.5),
  armor: z.number().min(0).max(0.8),
  baseDamage: z.number().int().min(1).max(100),
  rewardValue: z.number().int().min(0).max(500),
  targeting: z.enum(["nearest_blocker", "support_priority", "ranged_front"]),
  abilities: z.array(z.string()).default([]),
  animations: z.object({
    walk: z.string().min(1),
    attack: z.string().min(1),
    hit: z.string().min(1),
    special: z.string().optional(),
  }),
});

const gangStorySchema = z.object({
  stageId: z.string().min(1).max(80),
  outcome: z.enum(["victory", "defeat"]),
  trigger: z.enum(["any", "first_clear", "repeat_clear", "first_defeat", "repeat_defeat"]).default("any"),
  title: z.string().min(2).max(120),
  enabled: z.boolean().default(true),
  nodes: z.array(z.object({
    nodeId: z.string().min(1).max(80),
    characterName: z.string().max(80).default("Narrator"),
    portraitUrl: z.string().max(2000).default(""),
    backgroundUrl: z.string().max(2000).default(""),
    text: z.string().min(1).max(1500),
    expression: z.string().max(40).default("neutral"),
    animationUrl: z.string().max(2000).default(""),
    soundUrl: z.string().max(2000).default(""),
    nextNodeId: z.string().max(80).default(""),
    choices: z.array(z.object({ label: z.string().min(1).max(100), nextNodeId: z.string().min(1).max(80) })).max(8).default([]),
  })).min(1).max(80),
}).superRefine((story, ctx) => {
  const ids = new Set(story.nodes.map((node) => node.nodeId));
  if (ids.size !== story.nodes.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Story node IDs must be unique", path: ["nodes"] });
  for (const [index, node] of story.nodes.entries()) {
    const targets = [node.nextNodeId, ...node.choices.map((choice) => choice.nextNodeId)].filter(Boolean);
    for (const target of targets) if (!ids.has(target)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Unknown next node: ${target}`, path: ["nodes", index] });
  }
});

const adminStageSchema = z.object({
  areaId: z.string().min(1),
  areaName: z.string().min(1),
  areaOrder: z.number().int().min(1).max(20),
  stageNumber: z.number().int().min(1).max(20),
  name: z.string().min(2).max(80),
  description: z.string().max(300).default(""),
  backgroundUrl: z.string().min(1).default("/streets/place_1.png"),
  difficulty: z.enum(["Normal", "Hard", "Extreme", "Boss"]),
  unlockRequirementStageId: z.string().nullable().optional(),
  prepSeconds: z.number().int().min(2).max(30).default(6),
  startingEnergy: z.number().int().min(20).max(500).default(100),
  maxEnergy: z.number().int().min(100).max(1000).default(500),
  energyRegenPerSec: z.number().min(1).max(50).default(10),
  baseMaxHp: z.number().int().min(20).max(1000).default(100),
  blockedTiles: z.array(z.object({ lane: z.number().int().min(0).max(4), col: z.number().int().min(0).max(8) })).default([]),
  specialTiles: z
    .array(
      z.object({
        lane: z.number().int().min(0).max(4),
        col: z.number().int().min(0).max(8),
        effect: z.enum(["energy_pad", "damage_boost"]),
      })
    )
    .default([]),
  firstClearReward: z.object({ coins: z.number().int().min(0), exp: z.number().int().min(0) }),
  repeatReward: z.object({ coins: z.number().int().min(0), exp: z.number().int().min(0) }),
  bonusObjective: z.string().default("Keep Base HP at 80% or higher"),
  published: z.boolean().default(true),
  waves: z
    .array(
      z.object({
        waveNumber: z.number().int().min(1),
        title: z.string().min(1),
        difficultyMultiplier: z.number().min(0.5).max(5),
        isEliteWave: z.boolean(),
        isBossWave: z.boolean(),
        completionEnergyBonus: z.number().int().min(0).max(200),
        spawns: z
          .array(
            z.object({
              enemyId: z.string().min(1),
              lane: z.number().int().min(0).max(4),
              delay: z.number().min(0).max(300),
            })
          )
          .min(1),
      })
    )
    .min(1),
});

const adminCardConfigSchema = z.object({
  category: z.enum(["Attacker", "Tank", "Support", "Control", "Specialist"]),
  deploymentCost: z.number().int().min(10).max(400),
  deployCooldown: z.number().min(1).max(30),
  maxHp: z.number().int().min(20).max(5000),
  damage: z.number().int().min(0).max(1000),
  attackSpeed: z.number().min(0.1).max(5),
  attackRange: z.number().min(0.5).max(9),
  movementBehavior: z.enum(["stationary", "forward_guard"]).default("stationary"),
  targetingBehavior: z.enum(["nearest", "lowest_hp", "highest_hp", "backline", "lane_all"]),
  abilityId: z.enum([
    "rapid_fire",
    "explosive_shot",
    "freeze",
    "poison",
    "healing_aura",
    "energy_boost",
    "shield",
    "piercing_shot",
    "lane_strike",
    "knockback",
    "critical_strike",
  ]),
  abilityCooldown: z.number().min(2).max(60),
  abilityCost: z.number().int().min(0).max(200),
  animations: z.object({
    idle: z.string().min(1),
    attack: z.string().min(1),
  }),
});

async function getEnemyMap(): Promise<Map<string, IGangEnemy>> {
  const list = await GangEnemyModel.find();
  return new Map(list.map((e) => [e.enemyId, e]));
}

function formatMatchSnapshot(match: IGangMatch, stage: IGangStage) {
  const wave = stage.waves[match.currentWave - 1];
  const unspawned = wave ? Math.max(0, wave.spawns.length - match.spawnCursor) : 0;
  const upcomingEnemyIds = wave
    ? Array.from(new Set(wave.spawns.slice(match.spawnCursor, match.spawnCursor + 5).map((s) => s.enemyId)))
    : [];

  return {
    matchId: match._id.toString(),
    stageId: match.stageId,
    stageName: stage.name,
    areaName: stage.areaName,
    backgroundUrl: stage.backgroundUrl,
    blockedTiles: stage.blockedTiles,
    specialTiles: stage.specialTiles,
    deckCardIds: match.deckCardIds,
    status: match.status,
    energy: Math.floor(match.energy),
    maxEnergy: match.maxEnergy,
    baseHealth: match.baseHealth,
    maxBaseHealth: match.maxBaseHealth,
    currentWave: match.currentWave,
    totalWaves: match.totalWaves,
    waveTitle: wave?.title ?? `Wave ${match.currentWave}`,
    isBossWave: Boolean(wave?.isBossWave),
    enemiesRemaining: unspawned + match.enemies.length,
    upcomingEnemyIds,
    prepTimer: match.prepTimer,
    waveBannerTimer: match.waveBannerTimer,
    speedMultiplier: match.speedMultiplier,
    simTime: match.simTime,
    cardCooldowns: Object.fromEntries(match.cardCooldowns.entries()),
    friendlyUnits: match.friendlyUnits,
    enemies: match.enemies,
    projectiles: match.projectiles,
    recentEvents: match.recentEvents,
    enemiesDefeated: match.enemiesDefeated,
    damageDealt: match.damageDealt,
    result: match.result ?? null,
  };
}

async function finalizeFinishedMatchIfNeeded(
  match: IGangMatch,
  stage: IGangStage
): Promise<{ user?: unknown; progress?: unknown }> {
  const finalStatus = match.status;
  if (
    (finalStatus !== "victory" && finalStatus !== "defeat" && finalStatus !== "abandoned") ||
    match.rewardClaimed
  ) {
    return {};
  }

  return withOptionalTransaction(async (session) => {
    const locked = await GangMatchModel.findOneAndUpdate(
      { _id: match._id, rewardClaimed: false },
      { $set: { rewardClaimed: true } },
      { new: true, session: session ?? undefined }
    );
    if (!locked) return {};

    let progress = await GangPlayerProgressModel.findOne({ userId: match.userId }).session(
      session ?? null
    );
    if (!progress) {
      progress = new GangPlayerProgressModel({
        userId: match.userId,
        unlockedStageIds: ["area1-stage1"],
      });
    }

    const firstClear =
      match.status === "victory" && !progress.firstClearClaimedIds.includes(stage.stageId);
    const prevBest = progress.bestByStage.get(stage.stageId) ?? {
      bestBaseHp: 0, bestWave: 0, clears: 0, losses: 0,
    };
    const firstDefeat = match.status === "defeat" && (prevBest.losses ?? 0) === 0;
    const bonusAchieved =
      match.status === "victory" && match.baseHealth >= Math.round(match.maxBaseHealth * 0.8);

    let rewardCoins = 0;
    let rewardExp = 0;
    if (match.status === "victory") {
      rewardCoins = firstClear ? stage.firstClearReward.coins : stage.repeatReward.coins;
      rewardExp = firstClear ? stage.firstClearReward.exp : stage.repeatReward.exp;
      if (bonusAchieved) {
        rewardCoins += 25;
        rewardExp += 20;
      }
    } else if (match.status === "defeat") {
      rewardCoins = Math.min(40, match.currentWave * 4 + Math.floor(match.enemiesDefeated / 3));
      rewardExp = Math.min(35, match.currentWave * 4);
    }

    match.rewardClaimed = true;
    match.result = {
      outcome: finalStatus,
      rewardCoins,
      rewardExp,
      firstClear,
      firstDefeat,
      bonusAchieved,
      completedAt: new Date(),
    };
    // Trim heavy simulation arrays once match completes so MongoDB stays compact
    match.projectiles = [];
    match.recentEvents = [];
    await match.save({ session: session ?? undefined });

    const user = await UserModel.findById(match.userId).session(session ?? null);
    if (!user) throw new AppError("User not found", 404);

    if (match.status !== "abandoned") {
      user.coins += rewardCoins;
      const progCfg = await getProgressionConfig(session);
      await grantExpWithLevelRewards({
        user,
        expGain: rewardExp,
        config: progCfg,
        session,
        referenceId: match._id.toString(),
      });
      user.stats.battlesPlayed += 1;
      if (match.status === "victory") user.stats.wins += 1;
      else user.stats.losses += 1;
      await user.save({ session: session ?? undefined });

      if (rewardCoins > 0) {
        await EconomyTransactionModel.create(
          [
            {
              userId: user._id,
              type: "gang_reward",
              amount: rewardCoins,
              balanceAfter: user.coins,
              cardName: `Gang Mode: ${stage.name}`,
              description:
                match.status === "victory"
                  ? `${firstClear ? "First Clear" : "Replay"} — ${stage.name}`
                  : `Gang Mode Wave ${match.currentWave}/${match.totalWaves} consolation`,
              referenceId: match._id.toString(),
            },
          ],
          { session: session ?? undefined }
        );
      }
    }

    progress.totalMatches += 1;
    progress.totalEnemiesDefeated += match.enemiesDefeated;
    progress.bestByStage.set(stage.stageId, {
      bestBaseHp: Math.max(prevBest.bestBaseHp, match.baseHealth),
      bestWave: Math.max(prevBest.bestWave, match.currentWave),
      clears: prevBest.clears + (match.status === "victory" ? 1 : 0),
      losses: (prevBest.losses ?? 0) + (match.status === "defeat" ? 1 : 0),
    });

    if (match.status === "victory") {
      progress.totalWins += 1;
      if (!progress.completedStageIds.includes(stage.stageId)) {
        progress.completedStageIds.push(stage.stageId);
      }
      if (firstClear && !progress.firstClearClaimedIds.includes(stage.stageId)) {
        progress.firstClearClaimedIds.push(stage.stageId);
      }
      // Unlock any stages whose unlockRequirementStageId === stage.stageId
      const nextStages = await GangStageModel.find({
        unlockRequirementStageId: stage.stageId,
        published: true,
      }).select("stageId");
      for (const ns of nextStages) {
        if (!progress.unlockedStageIds.includes(ns.stageId)) {
          progress.unlockedStageIds.push(ns.stageId);
        }
      }
      if (bonusAchieved && !progress.achievements.includes(`flawless:${stage.stageId}`)) {
        progress.achievements.push(`flawless:${stage.stageId}`);
      }
    }

    await progress.save({ session: session ?? undefined });

    if (match.status === "victory" || match.status === "defeat") {
      await recordDailyContractEvents(match.userId.toString(), [
        { type: "BATTLE_COMPLETED", eventKey: `gang:played:${match._id.toString()}` },
        ...(match.status === "victory"
          ? [{ type: "BATTLE_WON" as const, eventKey: `gang:won:${match._id.toString()}` }]
          : []),
      ]);
    }

    return { user: sanitizeUser(user), progress };
  });
}

/* ── PLAYER ENDPOINTS ── */

router.get("/stages", requireAuth, async (_req, res, next) => {
  try {
    await ensureSeeded();
    const [stages, enemies] = await Promise.all([
      GangStageModel.find({ published: true }).sort({ areaOrder: 1, stageNumber: 1 }).lean(),
      GangEnemyModel.find().lean(),
    ]);
    res.json({ stages, enemies });
  } catch (err) {
    next(err);
  }
});

router.get("/stages/:stageId", requireAuth, async (req, res, next) => {
  try {
    await ensureSeeded();
    const stage = await GangStageModel.findOne({ stageId: req.params.stageId }).lean();
    if (!stage) throw new AppError("Stage not found", 404);
    const enemies = await GangEnemyModel.find().lean();
    res.json({ stage, enemies });
  } catch (err) {
    next(err);
  }
});

router.get("/progress", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    await ensureSeeded();
    let progress = await GangPlayerProgressModel.findOne({ userId: req.auth!.userId });
    if (!progress) {
      progress = await GangPlayerProgressModel.create({
        userId: req.auth!.userId,
        unlockedStageIds: ["area1-stage1"],
      });
    }
    res.json({
      progress: {
        unlockedStageIds: progress.unlockedStageIds,
        completedStageIds: progress.completedStageIds,
        firstClearClaimedIds: progress.firstClearClaimedIds,
        bestByStage: Object.fromEntries(progress.bestByStage.entries()),
        achievements: progress.achievements,
        totalWins: progress.totalWins,
        totalMatches: progress.totalMatches,
        totalEnemiesDefeated: progress.totalEnemiesDefeated,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get("/deck", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    await ensureSeeded();
    const inv = await InventoryModel.find({ userId: req.auth!.userId }).select("cardId").lean();
    const cardIds = inv.map((i) => i.cardId);
    const [cards, configs, enemies] = await Promise.all([
      CardModel.find({ _id: { $in: cardIds } }).lean(),
      GangCardConfigModel.find({ cardId: { $in: cardIds } }).lean(),
      GangEnemyModel.find().lean(),
    ]);
    const cfgMap = new Map(configs.map((c) => [c.cardId.toString(), c]));
    const deckCards = cards.map((card) => {
      const cfg = cfgMap.get(card._id.toString()) ?? getDefaultGangCardConfig(card);
      const ab = GANG_ABILITIES[cfg.abilityId];
      return {
        cardId: card._id.toString(),
        name: card.name,
        rarity: card.rarity,
        cardType: card.cardType ?? "UNCLASSIFIED",
        portraitUrl: card.portraitUrl,
        category: cfg.category,
        deploymentCost: cfg.deploymentCost,
        deployCooldown: cfg.deployCooldown,
        maxHp: cfg.maxHp,
        damage: cfg.damage,
        attackSpeed: cfg.attackSpeed,
        attackRange: cfg.attackRange,
        targetingBehavior: cfg.targetingBehavior,
        abilityId: cfg.abilityId,
        abilityName: ab?.name ?? cfg.abilityId,
        abilityDescription: ab?.description ?? "",
        abilityCooldown: cfg.abilityCooldown,
        abilityCost: cfg.abilityCost,
        animations: cfg.animations,
      };
    });
    res.json({ cards: deckCards, enemies, abilities: GANG_ABILITIES });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/matches/start",
  requireAuth,
  validateBody(startMatchSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      await ensureSeeded();
      const { stageId, deckCardIds } = req.body as z.infer<typeof startMatchSchema>;
      const stage = await GangStageModel.findOne({ stageId, published: true });
      if (!stage) throw new AppError("Stage not found", 404);

      let progress = await GangPlayerProgressModel.findOne({ userId: req.auth!.userId });
      if (!progress) {
        progress = await GangPlayerProgressModel.create({
          userId: req.auth!.userId,
          unlockedStageIds: ["area1-stage1"],
        });
      }
      if (!progress.unlockedStageIds.includes(stageId)) {
        throw new AppError("Stage is locked", 403);
      }

      const uniqueDeck = Array.from(new Set(deckCardIds));
      if (uniqueDeck.length !== deckCardIds.length) {
        throw new AppError("Duplicate card IDs are not allowed in deck", 400);
      }
      const objectIds = uniqueDeck
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));
      if (objectIds.length !== uniqueDeck.length) {
        throw new AppError("Invalid card ID in deck", 400);
      }

      const owned = await InventoryModel.find({
        userId: req.auth!.userId,
        cardId: { $in: objectIds },
      }).select("cardId");
      if (owned.length !== uniqueDeck.length) {
        throw new AppError("Cannot select unowned cards", 403);
      }

      await deductActivityEnergy({
        userId: req.auth!.userId,
        activity: "gang",
        description: `Gang Mode: ${stage.name}`,
        referenceId: stage.stageId,
      });

      const match = await GangMatchModel.create({
        userId: req.auth!.userId,
        stageId: stage.stageId,
        deckCardIds: uniqueDeck,
        status: "preparing",
        energy: stage.startingEnergy,
        maxEnergy: stage.maxEnergy,
        energyRegenPerSec: stage.energyRegenPerSec,
        baseHealth: stage.baseMaxHp,
        maxBaseHealth: stage.baseMaxHp,
        currentWave: 1,
        totalWaves: stage.waves.length,
        prepTimer: stage.prepSeconds,
        waveElapsed: 0,
        spawnCursor: 0,
        waveBannerTimer: 1.5,
        speedMultiplier: 1,
        simTime: 0,
        lastTickAt: new Date(),
      });

      res.status(201).json({ match: formatMatchSnapshot(match, stage) });
    } catch (err) {
      next(err);
    }
  }
);

async function loadOwnedMatchAndStage(matchId: string, userId: string) {
  if (!mongoose.Types.ObjectId.isValid(matchId)) {
    throw new AppError("Invalid matchId", 400);
  }
  const match = await GangMatchModel.findOne({ _id: matchId, userId });
  if (!match) throw new AppError("Match not found", 404);
  const stage = await GangStageModel.findOne({ stageId: match.stageId });
  if (!stage) throw new AppError("Stage configuration missing", 404);
  return { match, stage };
}

router.get("/matches/:matchId", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    await ensureSeeded();
    const { match, stage } = await loadOwnedMatchAndStage(String(req.params.matchId), req.auth!.userId);
    const enemyMap = await getEnemyMap();
    advanceGangMatchToNow(match, stage, enemyMap);
    const finalized = await finalizeFinishedMatchIfNeeded(match, stage);
    if (!finalized.user) {
      match.markModified("friendlyUnits");
      match.markModified("enemies");
      match.markModified("projectiles");
      match.markModified("recentEvents");
      await match.save();
    }
    res.json({
      match: formatMatchSnapshot(match, stage),
      ...(finalized.user ? { user: finalized.user } : {}),
    });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/matches/:matchId/deploy",
  requireAuth,
  validateBody(deploySchema),
  async (req: AuthedRequest, res, next) => {
    try {
      await ensureSeeded();
      const { cardId, lane, col, actionKey } = req.body as z.infer<typeof deploySchema>;
      const { match, stage } = await loadOwnedMatchAndStage(String(req.params.matchId), req.auth!.userId);

      if (actionKey && match.processedActionKeys.includes(actionKey)) {
        res.json({ match: formatMatchSnapshot(match, stage), deduplicated: true });
        return;
      }

      const enemyMap = await getEnemyMap();
      advanceGangMatchToNow(match, stage, enemyMap);

      if (match.status !== "preparing" && match.status !== "active") {
        throw new AppError(`Cannot deploy while match is ${match.status}`, 409);
      }
      if (!match.deckCardIds.includes(cardId)) {
        throw new AppError("Card is not in your selected match deck", 403);
      }

      // Verify ownership is still intact
      const stillOwned = await InventoryModel.exists({
        userId: req.auth!.userId,
        cardId,
      });
      if (!stillOwned) {
        throw new AppError("Card ownership could not be verified", 403);
      }

      if (stage.blockedTiles.some((t) => t.lane === lane && t.col === col)) {
        throw new AppError("Tile is blocked terrain", 400);
      }
      if (match.friendlyUnits.some((u) => u.hp > 0 && u.lane === lane && u.col === col)) {
        throw new AppError("Tile is already occupied", 409);
      }
      if (match.friendlyUnits.some((u) => u.hp > 0 && u.cardId === cardId)) {
        throw new AppError("Card is already deployed on the battlefield", 409);
      }

      const cd = match.cardCooldowns.get(cardId) ?? 0;
      if (cd > 0.05) {
        throw new AppError(`Card is on cooldown (${cd.toFixed(1)}s)`, 409);
      }

      const [card, customCfg] = await Promise.all([
        CardModel.findById(cardId).lean(),
        GangCardConfigModel.findOne({ cardId }).lean(),
      ]);
      if (!card) throw new AppError("Card no longer exists", 404);
      const cfg = customCfg ?? getDefaultGangCardConfig(card);

      if (match.energy < cfg.deploymentCost) {
        throw new AppError(`Insufficient energy (need ${cfg.deploymentCost})`, 400);
      }

      match.energy = Number((match.energy - cfg.deploymentCost).toFixed(2));
      match.cardCooldowns.set(cardId, cfg.deployCooldown);
      if (actionKey) {
        match.processedActionKeys.push(actionKey);
        if (match.processedActionKeys.length > 50) {
          match.processedActionKeys.splice(0, match.processedActionKeys.length - 50);
        }
      }

      match.friendlyUnits.push({
        unitId: `u-${Math.round(match.simTime * 100)}-${match.friendlyUnits.length}-${lane}-${col}`,
        cardId: card._id.toString(),
        name: card.name,
        portraitUrl: card.portraitUrl,
        rarity: card.rarity,
        category: cfg.category,
        lane,
        col,
        hp: cfg.maxHp,
        maxHp: cfg.maxHp,
        damage: cfg.damage,
        attackSpeed: cfg.attackSpeed,
        attackRange: cfg.attackRange,
        targetingBehavior: cfg.targetingBehavior,
        abilityId: cfg.abilityId,
        abilityCooldown: cfg.abilityCooldown,
        abilityCost: cfg.abilityCost,
        attackTimer: 0.25,
        abilityTimer: 0,
        rapidFireTimer: 0,
        shieldTimer: 0,
        disabledTimer: 0,
        animState: "idle",
        animTimer: 0,
        animations: cfg.animations,
      });

      match.markModified("friendlyUnits");
      await match.save();
      res.json({ match: formatMatchSnapshot(match, stage) });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/matches/:matchId/ability",
  requireAuth,
  validateBody(abilitySchema),
  async (req: AuthedRequest, res, next) => {
    try {
      await ensureSeeded();
      const { unitId, actionKey } = req.body as z.infer<typeof abilitySchema>;
      const { match, stage } = await loadOwnedMatchAndStage(String(req.params.matchId), req.auth!.userId);

      if (actionKey && match.processedActionKeys.includes(actionKey)) {
        res.json({ match: formatMatchSnapshot(match, stage), deduplicated: true });
        return;
      }

      const enemyMap = await getEnemyMap();
      advanceGangMatchToNow(match, stage, enemyMap);

      const result = activateUnitAbility(match, unitId);
      if (!result.ok) {
        throw new AppError(result.error || "Could not activate ability", 400);
      }

      if (actionKey) match.processedActionKeys.push(actionKey);
      match.markModified("friendlyUnits");
      match.markModified("enemies");
      match.markModified("projectiles");
      match.markModified("recentEvents");
      await match.save();
      res.json({ match: formatMatchSnapshot(match, stage) });
    } catch (err) {
      next(err);
    }
  }
);

router.post("/matches/:matchId/pause", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { match, stage } = await loadOwnedMatchAndStage(String(req.params.matchId), req.auth!.userId);
    if (match.status === "preparing" || match.status === "active") {
      const enemyMap = await getEnemyMap();
      advanceGangMatchToNow(match, stage, enemyMap);
      if (match.status === "preparing" || match.status === "active") {
        match.status = "paused";
      }
      await match.save();
    }
    res.json({ match: formatMatchSnapshot(match, stage) });
  } catch (err) {
    next(err);
  }
});

router.post("/matches/:matchId/resume", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { match, stage } = await loadOwnedMatchAndStage(String(req.params.matchId), req.auth!.userId);
    if (match.status === "paused") {
      match.status = match.prepTimer > 0 ? "preparing" : "active";
      match.lastTickAt = new Date(); // never grant resources for paused duration
      await match.save();
    }
    res.json({ match: formatMatchSnapshot(match, stage) });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/matches/:matchId/speed",
  requireAuth,
  validateBody(speedSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const { speed } = req.body as z.infer<typeof speedSchema>;
      const { match, stage } = await loadOwnedMatchAndStage(String(req.params.matchId), req.auth!.userId);
      const enemyMap = await getEnemyMap();
      advanceGangMatchToNow(match, stage, enemyMap);
      match.speedMultiplier = speed;
      await match.save();
      res.json({ match: formatMatchSnapshot(match, stage) });
    } catch (err) {
      next(err);
    }
  }
);

router.post("/matches/:matchId/abandon", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { match, stage } = await loadOwnedMatchAndStage(String(req.params.matchId), req.auth!.userId);
    if (match.status === "preparing" || match.status === "active" || match.status === "paused") {
      match.status = "abandoned";
      await finalizeFinishedMatchIfNeeded(match, stage);
    }
    res.json({ match: formatMatchSnapshot(match, stage) });
  } catch (err) {
    next(err);
  }
});

router.get("/matches/:matchId/story", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { match } = await loadOwnedMatchAndStage(String(req.params.matchId), req.auth!.userId);
    if (!match.result || (match.result.outcome !== "victory" && match.result.outcome !== "defeat")) {
      return res.json({ story: null });
    }
    const outcome = match.result.outcome;
    const preferredTrigger = outcome === "victory"
      ? (match.result.firstClear ? "first_clear" : "repeat_clear")
      : (match.result.firstDefeat ? "first_defeat" : "repeat_defeat");
    const stories = await GangOutcomeStoryModel.find({ stageId: match.stageId, outcome, enabled: true })
      .sort({ updatedAt: -1 }).lean();
    const story = stories.find((item) => item.trigger === preferredTrigger)
      ?? stories.find((item) => item.trigger === "any")
      ?? null;
    res.json({ story });
  } catch (err) {
    next(err);
  }
});

router.get("/matches/:matchId/result", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const { match, stage } = await loadOwnedMatchAndStage(String(req.params.matchId), req.auth!.userId);
    res.json({ match: formatMatchSnapshot(match, stage) });
  } catch (err) {
    next(err);
  }
});

/* ── ADMIN ENDPOINTS ── */

router.get("/admin/stories", requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const stories = await GangOutcomeStoryModel.find().sort({ stageId: 1, outcome: 1, title: 1 }).lean();
    res.json({ stories });
  } catch (err) { next(err); }
});

router.put("/admin/stories/:storyId", requireAuth, requireAdmin, validateBody(gangStorySchema), async (req, res, next) => {
  try {
    const stageExists = await GangStageModel.exists({ stageId: req.body.stageId });
    if (!stageExists) throw new AppError("Stage not found. Save the stage before linking a story.", 404);
    const story = await GangOutcomeStoryModel.findOneAndUpdate(
      { storyId: req.params.storyId },
      { $set: { ...req.body, storyId: req.params.storyId } },
      { new: true, upsert: true, runValidators: true }
    );
    res.json({ story });
  } catch (err) { next(err); }
});

router.delete("/admin/stories/:storyId", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const result = await GangOutcomeStoryModel.deleteOne({ storyId: req.params.storyId });
    res.json({ deleted: result.deletedCount > 0 });
  } catch (err) { next(err); }
});

router.get("/admin/overview", requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    await ensureSeeded();
    const [stages, enemies, cards, configs] = await Promise.all([
      GangStageModel.find().sort({ areaOrder: 1, stageNumber: 1 }).lean(),
      GangEnemyModel.find().sort({ enemyId: 1 }).lean(),
      CardModel.find().select("_id name rarity cardType portraitUrl").lean(),
      GangCardConfigModel.find().lean(),
    ]);
    const cfgMap = new Map(configs.map((c) => [c.cardId.toString(), c]));
    const cardConfigs = cards.map((card) => ({
      name: card.name,
      rarity: card.rarity,
      cardType: card.cardType ?? "UNCLASSIFIED",
      portraitUrl: card.portraitUrl,
      ...(cfgMap.get(card._id.toString()) ?? getDefaultGangCardConfig(card)),
    }));
    res.json({ stages, enemies, cardConfigs, abilities: GANG_ABILITIES });
  } catch (err) {
    next(err);
  }
});

router.put(
  "/admin/enemies/:enemyId",
  requireAuth,
  requireAdmin,
  validateBody(adminEnemySchema),
  async (req, res, next) => {
    try {
      const enemy = await GangEnemyModel.findOneAndUpdate(
        { enemyId: req.params.enemyId },
        { $set: { ...req.body, enemyId: req.params.enemyId } },
        { new: true, upsert: true }
      );
      res.json({ enemy });
    } catch (err) {
      next(err);
    }
  }
);

router.put(
  "/admin/stages/:stageId",
  requireAuth,
  requireAdmin,
  validateBody(adminStageSchema),
  async (req, res, next) => {
    try {
      const body = req.body as z.infer<typeof adminStageSchema>;
      const validEnemyIds = new Set((await GangEnemyModel.find().select("enemyId")).map((e) => e.enemyId));
      for (const w of body.waves) {
        for (const s of w.spawns) {
          if (!validEnemyIds.has(s.enemyId)) {
            throw new AppError(`Unknown enemyId "${s.enemyId}" in wave ${w.waveNumber}`, 400);
          }
        }
      }
      const stage = await GangStageModel.findOneAndUpdate(
        { stageId: req.params.stageId },
        { $set: { ...body, stageId: req.params.stageId } },
        { new: true, upsert: true }
      );
      res.json({ stage });
    } catch (err) {
      next(err);
    }
  }
);

router.put(
  "/admin/cards/:cardId",
  requireAuth,
  requireAdmin,
  validateBody(adminCardConfigSchema),
  async (req, res, next) => {
    try {
      const cardId = String(req.params.cardId);
      if (!mongoose.Types.ObjectId.isValid(cardId)) {
        throw new AppError("Invalid cardId", 400);
      }
      const card = await CardModel.findById(cardId);
      if (!card) throw new AppError("Card not found", 404);
      const config = await GangCardConfigModel.findOneAndUpdate(
        { cardId: card._id },
        { $set: { ...req.body, cardId: card._id } },
        { new: true, upsert: true }
      );
      res.json({ config });
    } catch (err) {
      next(err);
    }
  }
);

export const gangRouter = router;
