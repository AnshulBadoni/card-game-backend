import { Router } from "express";
import { z } from "zod";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import {
  applyTypeDamageReduction,
  getWinStreakMultiplier,
  resolveTypeClash,
  rollNextRoundModifier,
  TYPE_ABILITY_CONFIG,
} from "../../utils/typeBattleMechanics.js";
import {
  evaluateDeckSynergies,
  getCardAttributeSynergyBonus,
} from "../../utils/synergyEngine.js";
import { getBotMaxStakeCoins, resolveStakeTier } from "../../utils/battleStakes.js";
import {
  clampPower,
  computePowerCharge,
  DEFAULT_SPECIAL_ABILITIES_CONFIG,
  resolveSpecialAbility,
} from "../../utils/specialAbilityEngine.js";
import type { RoundModifier } from "../../utils/typeBattleMechanics.js";
import type { CardType } from "../../utils/typeClassifier.js";
import { BattleAttribute, BotModel, formatBot, IBot } from "../bots/bot.model.js";
import {
  CardModel,
  computeCardHp,
  getCardUpgradeBonuses,
  getRarityStatCap,
  formatCard,
  ICard,
} from "../cards/card.model.js";
import {
  DailyProgressEvent,
  recordDailyContractEvents,
} from "../daily-contracts/dailyContracts.service.js";
import { buildDynamicNarrative } from "../dialogue/dialogue.service.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { sanitizeUser, UserModel } from "../users/user.model.js";
import { IdempotencyRecordModel } from "../progression/progression.model.js";
import {
  ActivityEnergyKey,
  computeLevelWithConfig,
  deductActivityEnergy,
  getBotRequiredRank,
  getProgressionConfig,
  grantExpWithLevelRewards,
} from "../progression/progression.service.js";
import { BattleMode, BattleModel } from "./battle.model.js";
import { SeasonModel, UserSeasonProgressModel } from "../seasons/season.model.js";

const router = Router();

async function buildRelationVars(slots: any[] = []): Promise<Record<string, string>> {
  const cardIds = slots.map((slot) => slot.cardId).filter(Boolean);
  const cards = cardIds.length ? await CardModel.find({ _id: { $in: cardIds } }).select("_id name") : [];
  const values: Record<string, string> = {};
  for (const slot of slots) {
    const card = cards.find((item) => item._id.toString() === slot.cardId?.toString());
    const role = String(slot.role ?? "").trim() || "someone important";
    values[`relation_${slot.slot}`] = card?.name ?? role;
    values[`relation_${slot.slot}_role`] = role;
  }
  return values;
}

const startBattleSchema = z.object({
  mode: z.enum(["quick_duel", "best_of_five", "draft", "team", "survival"]),
  botId: z.string().min(1),
  playerCardIds: z.array(z.string()).optional(),
  storyId: z.string().optional(),
  seasonId: z.string().optional(),
  seasonEncounterId: z.string().optional(),
  offlinePractice: z.boolean().optional().default(false),
  stakeCoins: z.coerce.number().int().min(0).optional().default(0),
  idempotencyKey: z.string().max(80).optional(),
}).refine((v) => Boolean(v.seasonId) === Boolean(v.seasonEncounterId), { message: "Season and encounter must be supplied together" });

const playRoundSchema = z.object({
  playerCardId: z.string().min(1),
  attribute: z.enum(["face", "ass", "kink", "breasts", "nasty", "pop"]),
  useAbility: z.boolean().optional().default(false),
  activateSpecial: z.boolean().optional().default(false),
  doubleDown: z.boolean().optional().default(false),
});

const ATTRS: BattleAttribute[] = [
  "face",
  "ass",
  "kink",
  "breasts",
  "nasty",
  "pop",
];

function pickAiOpeningMove(
  pool: ICard[],
  usedAttributes: BattleAttribute[],
  personality: IBot["personality"],
  preferredAttribute: BattleAttribute
): { aiCard: ICard; attribute: BattleAttribute } {
  const availAttrs = ATTRS.filter((a) => !usedAttributes.includes(a));
  const candidates = availAttrs.length > 0 ? availAttrs : ATTRS;
  let bestCard = pool[0];
  let bestAttr = candidates.includes(preferredAttribute)
    ? preferredAttribute
    : candidates[0];
  let bestScore = -1;

  for (const c of pool) {
    for (const a of candidates) {
      const val = c.attributes[a];
      if (personality === "aggressive" && val > bestScore) {
        bestScore = val;
        bestCard = c;
        bestAttr = a;
      } else if (personality !== "aggressive" && a === preferredAttribute && val > bestScore) {
        bestScore = val;
        bestCard = c;
        bestAttr = a;
      }
    }
  }
  return { aiCard: bestCard, attribute: bestAttr };
}

function pickAiCard(
  pool: ICard[],
  attr: BattleAttribute,
  personality: IBot["personality"],
  playerVal: number
): ICard {
  if (pool.length === 1) return pool[0];
  const sorted = [...pool].sort(
    (a, b) => b.attributes[attr] - a.attributes[attr]
  );
  if (personality === "aggressive") return sorted[0];
  if (personality === "tactical") {
    const winners = sorted.filter((c) => c.attributes[attr] > playerVal);
    if (winners.length > 0) return winners[winners.length - 1];
    return sorted[sorted.length - 1];
  }
  return sorted[Math.floor(sorted.length / 2)];
}

function computeStrikeDamage(diff: number): number {
  if (diff >= 15) return 4;
  if (diff >= 8) return 3;
  if (diff >= 3) return 2;
  return 1;
}

function getMaxRounds(mode: BattleMode): number {
  if (mode === "team") return 10;
  if (mode === "survival") return 15;
  return 12;
}

router.get("/history", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const battles = await BattleModel.find({
      userId: req.auth!.userId,
      status: "completed",
    })
      .sort({ createdAt: -1 })
      .limit(20)
      .populate<{ botId: IBot | null }>("botId");

    res.json({
      battles: battles.map((b) => ({
        id: b._id.toString(),
        mode: b.mode,
        botName: b.botId?.name ?? "AI Challenger",
        winner: b.winner,
        playerScore: b.playerScore,
        aiScore: b.aiScore,
        rewardCoins: b.rewardCoins,
        rewardExp: b.rewardExp,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/start",
  requireAuth,
  validateBody(startBattleSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const { mode, botId, playerCardIds, storyId, seasonId, seasonEncounterId, offlinePractice, stakeCoins = 0, idempotencyKey } = req.body as z.infer<
        typeof startBattleSchema
      >;
      const userId = req.auth!.userId;

      if (idempotencyKey) {
        const existingIdem = await IdempotencyRecordModel.findOne({
          userId,
          actionType: "battle_start",
          idempotencyKey,
        });
        if (existingIdem?.responseJson) {
          res.status(201).json(existingIdem.responseJson);
          return;
        }
      }

      const bot = await BotModel.findOne({ _id: botId, active: true });
      if (!bot) throw new AppError("AI opponent not found", 404);
      if (bot.kind === "villain" && !seasonId) throw new AppError("Season villains can only be challenged through their unlocked campaign encounter", 403);
      let season: any = null;
      if (seasonId && seasonEncounterId) {
        season = await SeasonModel.findById(seasonId);
        if (!season) throw new AppError("Season not found", 404);
        const now = Date.now();
        if (season.status === "draft" || season.status === "archived" || season.status === "completed" || now < new Date(season.startAt).getTime() || now >= new Date(season.endAt).getTime()) throw new AppError("This season is not currently active", 400);
        const encounter = season.encounters.find((e: any) => e.id === seasonEncounterId);
        if (!encounter || encounter.botId.toString() !== botId) throw new AppError("Season encounter not found", 404);
        const progress = await UserSeasonProgressModel.findOne({ userId, seasonId: season._id });
        const conditions = encounter.unlockConditions ?? [];
        const checks = conditions.map((c: any) => {
          if (c.type === "wins") return (progress?.wins ?? 0) >= (c.value ?? 1);
          if (c.type === "defeat_encounter") return (progress?.defeatedEncounterIds ?? []).includes(c.target);
          if (c.type === "defeat_all_group") {
            const ids = season.encounters.filter((e: any) => e.group === c.target).map((e: any) => e.id);
            return ids.length > 0 && ids.every((id: string) => (progress?.defeatedEncounterIds ?? []).includes(id));
          }
          return false;
        });
        const unlocked = !checks.length || (encounter.unlockOperator === "any" ? checks.some(Boolean) : checks.every(Boolean));
        if (!unlocked) throw new AppError("This encounter is locked. Complete its unlock requirements first.", 403);
      }

      const invItems = await InventoryModel.find({
        userId,
        quantity: { $gt: 0 },
      }).populate<{ cardId: ICard | null }>("cardId");
      const ownedCards = invItems
        .map((i) => i.cardId)
        .filter((c): c is ICard => Boolean(c && c.active));

      let playerDeck: ICard[] = [];
      if (mode === "draft") {
        if (playerCardIds && playerCardIds.length > 0) {
          playerDeck = await CardModel.find({
            _id: { $in: playerCardIds },
            active: true,
          });
        }
        if (playerDeck.length === 0) {
          playerDeck = await CardModel.find({ active: true }).limit(5);
        }
      } else {
        if (ownedCards.length === 0) {
          throw new AppError("You need at least 1 owned card to battle", 400);
        }
        if (playerCardIds && playerCardIds.length > 0) {
          const ownedMap = new Map(ownedCards.map((c) => [c._id.toString(), c]));
          playerDeck = playerCardIds
            .map((id) => ownedMap.get(id))
            .filter((c): c is ICard => Boolean(c));
          if (playerDeck.length !== playerCardIds.length) {
            throw new AppError("One or more selected cards are not owned", 403);
          }
        } else {
          playerDeck = ownedCards.slice(0, 5);
        }
      }

      let aiDeck = await CardModel.find({
        _id: { $in: bot.deckCardIds },
        active: true,
      });
      if (aiDeck.length === 0) {
        aiDeck = await CardModel.find({ active: true }).limit(5);
      }

      const playerInvDocs = await InventoryModel.find({
        userId,
        cardId: { $in: playerDeck.map((c) => c._id) },
        quantity: { $gt: 0 },
      }).lean();
      const playerInvMap = new Map(
        playerInvDocs.map((d) => [d.cardId.toString(), d])
      );
      const playerCardHp: Record<string, number> = {};
      for (const c of playerDeck) {
        const inv = playerInvMap.get(c._id.toString());
        const { hpBonus } = getCardUpgradeBonuses(inv?.stars ?? 1, inv?.cardLevel ?? 1);
        playerCardHp[c._id.toString()] = computeCardHp(c.overall) + hpBonus;
      }
      const aiCardHp: Record<string, number> = {};
      for (const c of aiDeck) {
        aiCardHp[c._id.toString()] = computeCardHp(c.overall);
      }

      const user = await UserModel.findById(userId);
      if (!user) throw new AppError("User not found", 404);
      const progCfg = await getProgressionConfig();

      const playerSynergyResult = evaluateDeckSynergies(
        playerDeck.map((c) => {
          const inv = playerInvMap.get(c._id.toString());
          const { statBonus } = getCardUpgradeBonuses(inv?.stars ?? 1, inv?.cardLevel ?? 1);
          return {
            id: c._id.toString(),
            name: c.name,
            series: c.series,
            rarity: c.rarity,
            cardType: c.cardType,
            overall: Math.min(99, c.overall + statBonus),
            attributes: {
              face: Math.min(99, c.attributes.face + statBonus),
              ass: Math.min(99, c.attributes.ass + statBonus),
              kink: Math.min(99, c.attributes.kink + statBonus),
              breasts: Math.min(99, c.attributes.breasts + statBonus),
              nasty: Math.min(99, c.attributes.nasty + statBonus),
              pop: Math.min(99, (c.attributes.pop ?? 80) + statBonus),
            },
          };
        }),
        progCfg.synergyRules as any
      );
      const aiSynergyResult = evaluateDeckSynergies(
        aiDeck.map((c) => ({
          id: c._id.toString(),
          name: c.name,
          series: c.series,
          rarity: c.rarity,
          cardType: c.cardType,
          overall: c.overall,
          attributes: c.attributes,
        })),
        progCfg.synergyRules as any
      );
      for (const c of playerDeck) {
        const cid = c._id.toString();
        playerCardHp[cid] = (playerCardHp[cid] ?? 6) + (playerSynergyResult.perCardBonuses[cid]?.hp ?? 0);
      }
      for (const c of aiDeck) {
        const cid = c._id.toString();
        aiCardHp[cid] = (aiCardHp[cid] ?? 6) + (aiSynergyResult.perCardBonuses[cid]?.hp ?? 0);
      }
      const playerLevel = computeLevelWithConfig(user.exp, progCfg.expPerLevel).level;

      if (!storyId && !seasonId && !offlinePractice) {
        const rankReq = getBotRequiredRank(bot, progCfg.botRanks);
        if (playerLevel < rankReq.requiredLevel) {
          throw new AppError(
            `${bot.name} (${rankReq.rankName}) unlocks at Account Level ${rankReq.requiredLevel} (you are Level ${playerLevel}).`,
            403
          );
        }
      }

      const activityKey: ActivityEnergyKey = offlinePractice
        ? "offline_practice"
        : storyId
        ? "story"
        : mode === "survival"
        ? "survival"
        : ["boss", "expert", "master", "elite", "champion", "legendary", "professional", "pro", "super-expert"].includes(String(bot.difficulty).toLowerCase())
        ? "expert_ai"
        : ["advanced", "intermediate", "semi-pro", "amateur"].includes(String(bot.difficulty).toLowerCase())
        ? "intermediate_ai"
        : "normal_ai";

      await deductActivityEnergy({
        userId,
        activity: activityKey,
        description: `Started ${mode} vs ${bot.name}`,
        referenceId: bot._id.toString(),
      });

      let stakeAmount = 0;
      let stakePayout = 0;
      if (!offlinePractice && stakeCoins > 0) {
        let tier;
        try {
          tier = resolveStakeTier(stakeCoins, playerLevel, getBotMaxStakeCoins(bot));
        } catch (err) {
          throw new AppError(err instanceof Error ? err.message : "Invalid stake", 400);
        }
        const stakedUser = await UserModel.findOneAndUpdate(
          { _id: userId, coins: { $gte: tier.amount } },
          { $inc: { coins: -tier.amount } },
          { new: true }
        );
        if (!stakedUser) {
          throw new AppError(`Insufficient Gold for ${tier.amount}G stake`, 400);
        }
        stakeAmount = tier.amount;
        stakePayout = tier.payout;
        await EconomyTransactionModel.create({
          userId,
          type: "battle_reward",
          amount: -tier.amount,
          balanceAfter: stakedUser.coins,
          description: `Battle Stake (${tier.label}) vs ${bot.name}`,
          referenceId: bot._id.toString(),
        });
      }

      const userFetish = user?.selectedFetish || "any";
      const relationVars = await buildRelationVars(user?.relationshipSlots ?? []);

      const openingNarrative = await buildDynamicNarrative(
        "match_start",
        bot.personality,
        "any",
        { bot: bot.name, ...relationVars },
        userFetish
      );

      const battle = await BattleModel.create({
        userId,
        mode,
        botId: bot._id,
        storyId,
        seasonId: season?._id,
        seasonEncounterId,
        status: "active",
        playerDeckCardIds: playerDeck.map((c) => c._id),
        aiDeckCardIds: aiDeck.map((c) => c._id),
        usedPlayerCardIds: [],
        usedAiCardIds: [],
        playerCardHp,
        aiCardHp,
        playerCooldowns: {},
        aiCooldowns: {},
        playerSynergies: playerSynergyResult.activeSynergies,
        playerSynergyBonuses: playerSynergyResult.perCardBonuses,
        aiSynergyBonuses: aiSynergyResult.perCardBonuses,
        usedAttributes: [],
        turnOwner: "player",
        pendingAiMove: null,
        currentRound: 1,
        maxRounds: getMaxRounds(mode),
        playerScore: 0,
        aiScore: 0,
        stakeCoins: stakeAmount,
        stakePayoutCoins: stakePayout,
        rounds: [],
        narrativeLog: [openingNarrative],
      });

      let openingStoryScene: any = undefined;
      if (season && seasonEncounterId) {
        const encounter = season.encounters.find((item: any) => item.id === seasonEncounterId);
        if (encounter) {
          const flag = `${seasonEncounterId}:firstEncounter`;
          await UserSeasonProgressModel.findOneAndUpdate(
            { userId, seasonId: season._id },
            { $setOnInsert: { userId, seasonId: season._id } },
            { upsert: true, new: true, setDefaultsOnInsert: true }
          );
          const progress = await UserSeasonProgressModel.findOneAndUpdate(
            { userId, seasonId: season._id, storyFlags: { $ne: flag } },
            { $addToSet: { storyFlags: flag } },
            { new: true }
          );
          const scene = encounter.storyScenes?.firstEncounter;
          const dialogue = String(scene?.dialogue ?? "").trim();
          if (progress && (dialogue || (scene?.nodes?.length ?? 0) > 0)) {
            const user = await UserModel.findById(userId);
            const slots = user?.relationshipSlots ?? [];
            const cardIds = slots.map((slot: any) => slot.cardId).filter(Boolean);
            const cards = cardIds.length ? await CardModel.find({ _id: { $in: cardIds } }).select("_id name") : [];
            const names: Record<string, string> = {};
            for (const slot of slots as any[]) {
              const card = cards.find((item) => item._id.toString() === slot.cardId?.toString());
              names[`relation_${slot.slot}`] = card?.name ?? (String(slot.role ?? "").trim() || "someone important");
              names[`relation_${slot.slot}_role`] = String(slot.role ?? "").trim() || "someone important";
            }
            const lines = dialogue.split(/\r?\n/).map((line: string) => line.trim()).filter(Boolean)
              .map((line: string) => line.replace(/\b(relation_[1-3](?:_role)?)\b/gi, (token: string) => names[token.toLowerCase()] ?? "someone important"));
            openingStoryScene = { event: "firstEncounter", speaker: bot.name, lines, backgroundUrl: scene?.backgroundUrl || bot.bannerUrl || "", portraitUrl: scene?.portraitUrl || bot.avatarUrl || "", musicUrl: scene?.musicUrl || "", soundUrl: scene?.soundUrl || "", nodes: (scene?.nodes ?? []).map((node: any) => ({ ...node, speaker: node.speaker || bot.name, text: String(node.text ?? "").replace(/\b(relation_[1-3](?:_role)?)\b/gi, (token: string) => names[token.toLowerCase()] ?? "someone important"), choices: (node.choices ?? []).filter((choice: any) => !choice.fetish || choice.fetish.toLowerCase() === "any" || choice.fetish.toLowerCase() === String(userFetish).toLowerCase()).map((choice: any) => ({ ...choice, label: String(choice.label ?? "").replace(/\b(relation_[1-3](?:_role)?)\b/gi, (token: string) => names[token.toLowerCase()] ?? "someone important") })) })), selectedFetish: userFetish };
          }
        }
      }

      res.status(201).json({
        battle: {
          id: battle._id.toString(),
          mode: battle.mode,
          status: battle.status,
          currentRound: battle.currentRound,
          currentRoundModifier: battle.currentRoundModifier ?? "normal",
          maxRounds: battle.maxRounds,
          turnOwner: battle.turnOwner,
          pendingAiMove: battle.pendingAiMove,
          playerScore: battle.playerScore,
          aiScore: battle.aiScore,
          stakeCoins: battle.stakeCoins ?? 0,
          stakePayoutCoins: battle.stakePayoutCoins ?? 0,
          playerSynergies: playerSynergyResult.activeSynergies,
          playerDeck: playerDeck.map(formatCard),
          aiDeck: aiDeck.map(formatCard),
          playerCardHp,
          aiCardHp,
          playerCooldowns: {},
          usedAttributes: [],
          usedPlayerCardIds: [],
          rounds: [],
          narrativeLog: battle.narrativeLog,
          bot: formatBot(bot),
          botDialogue: bot.dialogue.intro,
          seasonVictoryScene: openingStoryScene,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/:id/play",
  requireAuth,
  validateBody(playRoundSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const battleId = req.params.id;
      const userId = req.auth!.userId;
      const {
        playerCardId,
        attribute: requestedAttribute,
        useAbility = false,
        activateSpecial = false,
        doubleDown = false,
      } = req.body as z.infer<typeof playRoundSchema>;

      const battle = await BattleModel.findOne({ _id: battleId, userId });
      if (!battle) throw new AppError("Battle not found", 404);
      if (battle.status !== "active") {
        throw new AppError("Battle is already completed", 400);
      }
      if (doubleDown && battle.playerDoubleDownUsed) {
        throw new AppError("Double Down can only be used once per match", 400);
      }

      const userDoc = await UserModel.findById(userId);
      const userFetish = userDoc?.selectedFetish || "any";
      const relationVars = await buildRelationVars(userDoc?.relationshipSlots ?? []);

      const bot = await BotModel.findById(battle.botId);
      if (!bot) throw new AppError("Opponent not found", 404);

      const effectiveAttribute: BattleAttribute =
        battle.turnOwner === "ai" && battle.pendingAiMove
          ? battle.pendingAiMove.attribute
          : requestedAttribute;

      const inDeck = battle.playerDeckCardIds.some(
        (id) => id.toString() === playerCardId
      );
      if (!inDeck) {
        throw new AppError("Selected card is not in your battle deck", 400);
      }

      const playerCardHp = { ...(battle.playerCardHp ?? {}) };
      const aiCardHp = { ...(battle.aiCardHp ?? {}) };
      const playerCooldowns = { ...(battle.playerCooldowns ?? {}) };
      const aiCooldowns = { ...(battle.aiCooldowns ?? {}) };
      const playerAbilityCooldowns = { ...(battle.playerAbilityCooldowns ?? {}) };
      const aiAbilityCooldowns = { ...(battle.aiAbilityCooldowns ?? {}) };

      if ((playerCardHp[playerCardId] ?? 0) <= 0) {
        throw new AppError("This card is already destroyed (0 HP)", 400);
      }

      // Check 2-turn cooldown (unless no non-cooldown alive cards remain)
      const alivePlayerIds = battle.playerDeckCardIds
        .map((id) => id.toString())
        .filter((id) => (playerCardHp[id] ?? 0) > 0);
      const readyPlayerIds = alivePlayerIds.filter(
        (id) => (playerCooldowns[id] ?? 0) < battle.currentRound
      );
      if (
        readyPlayerIds.length > 0 &&
        (playerCooldowns[playerCardId] ?? 0) >= battle.currentRound
      ) {
        throw new AppError(
          `Card is on cooldown until Round ${playerCooldowns[playerCardId] + 1}`,
          400
        );
      }

      // Per-round stat limit (only enforced when player is picking the stat)
      if (
        battle.turnOwner === "player" &&
        battle.usedAttributes.includes(effectiveAttribute)
      ) {
        throw new AppError(
          `${effectiveAttribute.toUpperCase()} was already used in this cycle`,
          400
        );
      }

      const playerCard = await CardModel.findById(playerCardId);
      if (!playerCard) throw new AppError("Card not found", 404);

      const aiDeckCards = await CardModel.find({
        _id: { $in: battle.aiDeckCardIds },
      });
      const aliveAi = aiDeckCards.filter(
        (c) => (aiCardHp[c._id.toString()] ?? 0) > 0
      );
      const readyAi = aliveAi.filter(
        (c) => (aiCooldowns[c._id.toString()] ?? 0) < battle.currentRound
      );
      const aiPool =
        readyAi.length > 0
          ? readyAi
          : aliveAi.length > 0
          ? aliveAi
          : aiDeckCards;

      const playerInvItem = await InventoryModel.findOne({
        userId,
        cardId: playerCard._id,
        quantity: { $gt: 0 },
      });
      const { statBonus: starBonus } = getCardUpgradeBonuses(
        playerInvItem?.stars ?? 1,
        playerInvItem?.cardLevel ?? 1
      );
      const playerSynBonus = getCardAttributeSynergyBonus(
        battle.playerSynergyBonuses as any,
        playerCardId,
        effectiveAttribute
      );
      const playerCap = getRarityStatCap(playerCard.rarity);
      const cappedPlayerAttr = Math.max(
        playerCard.attributes[effectiveAttribute],
        Math.min(playerCap, playerCard.attributes[effectiveAttribute] + starBonus)
      );
      const playerVal = Math.max(
        1,
        Math.min(99, cappedPlayerAttr + playerSynBonus - (battle.playerStatDisruption ?? 0))
      );
      let aiCard: ICard;
      if (battle.turnOwner === "ai" && battle.pendingAiMove) {
        aiCard =
          aiDeckCards.find(
            (c) => c._id.toString() === battle.pendingAiMove!.aiCardId
          ) ?? pickAiCard(aiPool, effectiveAttribute, bot.personality, playerVal);
      } else {
        aiCard = pickAiCard(aiPool, effectiveAttribute, bot.personality, playerVal);
      }
      const aiCardIdStr = aiCard._id.toString();
      const aiSynBonus = getCardAttributeSynergyBonus(
        battle.aiSynergyBonuses as any,
        aiCardIdStr,
        effectiveAttribute
      );
      const rawAiVal = Math.max(
        1,
        Math.min(99, aiCard.attributes[effectiveAttribute] + aiSynBonus - (battle.aiStatDisruption ?? 0))
      );

      const playerType: CardType = playerCard.cardType ?? "UNCLASSIFIED";
      const aiType: CardType = aiCard.cardType ?? "UNCLASSIFIED";

      const playerDebuffedPct =
        (battle.playerDebuffUntilRound ?? 0) >= battle.currentRound
          ? TYPE_ABILITY_CONFIG.typeAdvantageDebuffPct
          : 0;
      const aiDebuffedPct =
        (battle.aiDebuffUntilRound ?? 0) >= battle.currentRound
          ? TYPE_ABILITY_CONFIG.typeAdvantageDebuffPct
          : 0;

      const playerAbilityOnCooldown =
        (playerAbilityCooldowns[playerCardId] ?? 0) >= battle.currentRound;
      const aiAbilityOnCooldown =
        (aiAbilityCooldowns[aiCardIdStr] ?? 0) >= battle.currentRound;
      const aiUseAbility =
        !aiAbilityOnCooldown &&
        (aiType === "BRAT" || aiType === "SLUT") &&
        bot.difficulty !== "rookie";

      const clash = resolveTypeClash({
        playerType,
        aiType,
        playerBaseStat: playerVal,
        aiBaseStat: rawAiVal,
        playerDebuffedPct,
        aiDebuffedPct,
        playerUseAbility: useAbility,
        aiUseAbility,
        playerAbilityOnCooldown,
        aiAbilityOnCooldown,
      });

      const finalPlayerVal = clash.playerFinalStat;
      const finalAiVal = clash.aiFinalStat;

      if (clash.playerAbilityUsed) {
        playerAbilityCooldowns[playerCardId] =
          battle.currentRound + TYPE_ABILITY_CONFIG.abilityCooldownRounds;
      }
      if (clash.aiAbilityUsed) {
        aiAbilityCooldowns[aiCardIdStr] =
          battle.currentRound + TYPE_ABILITY_CONFIG.abilityCooldownRounds;
      }

      const activeModifier: RoundModifier = battle.currentRoundModifier ?? "normal";

      // Tie-breaker: higher overall rating wins (or lower in reverse round!)
      let roundWinner: "player" | "ai" | "draw" = clash.winner;
      if (activeModifier === "reverse") {
        if (roundWinner === "player") roundWinner = "ai";
        else if (roundWinner === "ai") roundWinner = "player";
        else if (playerCard.overall < aiCard.overall) roundWinner = "player";
        else if (aiCard.overall < playerCard.overall) roundWinner = "ai";
      } else if (roundWinner === "draw") {
        if (playerCard.overall > aiCard.overall) {
          roundWinner = "player";
        } else if (aiCard.overall > playerCard.overall) {
          roundWinner = "ai";
        }
      }

      const progCfgForAbilities = await getProgressionConfig();
      const specialGlobalCfg =
        progCfgForAbilities.specialAbilities ?? DEFAULT_SPECIAL_ABILITIES_CONFIG;
      const playerSpecialCooldowns = { ...(battle.playerSpecialCooldowns ?? {}) };
      const aiSpecialCooldowns = { ...(battle.aiSpecialCooldowns ?? {}) };

      const playerSpecialResult = activateSpecial
        ? resolveSpecialAbility({
            ability: playerCard.specialAbility,
            globalCfg: specialGlobalCfg,
            currentPower: battle.playerPower ?? 0,
            casterHp: playerCardHp[playerCardId] ?? 1,
            currentRound: battle.currentRound,
            cooldownUntilRound: playerSpecialCooldowns[playerCardId] ?? 0,
          })
        : null;
      if (activateSpecial && playerSpecialResult && !playerSpecialResult.activated) {
        throw new AppError(
          playerSpecialResult.reason ?? "Special power is not ready",
          400
        );
      }

      const aiCurrentPower = battle.aiPower ?? 0;
      const aiCanActivateSpecial =
        specialGlobalCfg.enabled &&
        bot.difficulty !== "rookie" &&
        Boolean(aiCard.specialAbility?.enabled) &&
        aiCurrentPower >= (aiCard.specialAbility?.powerRequired ?? 100) &&
        (aiSpecialCooldowns[aiCardIdStr] ?? 0) <= battle.currentRound;
      const aiSpecialResult = aiCanActivateSpecial
        ? resolveSpecialAbility({
            ability: aiCard.specialAbility,
            globalCfg: specialGlobalCfg,
            currentPower: aiCurrentPower,
            casterHp: aiCardHp[aiCardIdStr] ?? 1,
            currentRound: battle.currentRound,
            cooldownUntilRound: aiSpecialCooldowns[aiCardIdStr] ?? 0,
          })
        : null;

      if (playerSpecialResult?.activated) {
        playerSpecialCooldowns[playerCardId] = playerSpecialResult.nextCooldownUntilRound;
      }
      if (aiSpecialResult?.activated) {
        aiSpecialCooldowns[aiCardIdStr] = aiSpecialResult.nextCooldownUntilRound;
      }

      const diff = Math.abs(finalPlayerVal - finalAiVal);
      const rawDamage = roundWinner === "draw" ? 0 : computeStrikeDamage(diff);
      const playerBypassPct = playerSpecialResult?.activated
        ? playerSpecialResult.shieldBypassPct
        : 0;
      const aiBypassPct = aiSpecialResult?.activated
        ? aiSpecialResult.shieldBypassPct
        : 0;
      const applyShieldedDamage = (dmg: number, defenderType: CardType, bypassPct: number) => {
        const reduced = applyTypeDamageReduction(dmg, defenderType);
        if (bypassPct <= 0 || reduced >= dmg) return reduced;
        return Math.round(reduced + ((dmg - reduced) * bypassPct) / 100);
      };
      const baseDamage =
        roundWinner === "player"
          ? applyShieldedDamage(rawDamage, aiType, playerBypassPct)
          : roundWinner === "ai"
          ? applyShieldedDamage(rawDamage, playerType, aiBypassPct)
          : 0;
      const damage =
        (activeModifier === "double_damage" ? baseDamage * 2 : baseDamage) *
        (doubleDown ? 2 : 1);

      const playerSpecialDamage = playerSpecialResult?.activated
        ? playerSpecialResult.bonusDamage
        : 0;
      const aiSpecialDamage = aiSpecialResult?.activated
        ? aiSpecialResult.bonusDamage
        : 0;

      const nextPlayerStatDisruption = aiSpecialResult?.activated
        ? aiSpecialResult.statDisruption
        : 0;
      const nextAiStatDisruption = playerSpecialResult?.activated
        ? playerSpecialResult.statDisruption
        : 0;

      const nextPlayerPower = clampPower(
        (playerSpecialResult?.activated ? 0 : battle.playerPower ?? 0) +
          computePowerCharge(
            roundWinner === "player" ? "win" : roundWinner === "ai" ? "loss" : "draw",
            diff,
            specialGlobalCfg
          )
      );
      const nextAiPower = clampPower(
        (aiSpecialResult?.activated ? 0 : battle.aiPower ?? 0) +
          computePowerCharge(
            roundWinner === "ai" ? "win" : roundWinner === "player" ? "loss" : "draw",
            diff,
            specialGlobalCfg
          )
      );

      const nextPlayerDebuffUntilRound = clash.applyDebuffToPlayer
        ? battle.currentRound + TYPE_ABILITY_CONFIG.typeAdvantageDebuffRounds
        : battle.playerDebuffUntilRound ?? 0;
      const nextAiDebuffUntilRound = clash.applyDebuffToAi
        ? battle.currentRound + TYPE_ABILITY_CONFIG.typeAdvantageDebuffRounds
        : battle.aiDebuffUntilRound ?? 0;

      let destroyedCardName: string | undefined;
      if (roundWinner === "player") {
        const nextHp = Math.max(0, (aiCardHp[aiCardIdStr] ?? 0) - damage);
        aiCardHp[aiCardIdStr] = nextHp;
        if (nextHp === 0) destroyedCardName = aiCard.name;
      } else if (roundWinner === "ai") {
        const nextHp = Math.max(0, (playerCardHp[playerCardId] ?? 0) - damage);
        playerCardHp[playerCardId] = nextHp;
        if (nextHp === 0) destroyedCardName = playerCard.name;
      }
      if (playerSpecialDamage > 0) {
        const nextHp = Math.max(0, (aiCardHp[aiCardIdStr] ?? 0) - playerSpecialDamage);
        aiCardHp[aiCardIdStr] = nextHp;
        if (nextHp === 0) destroyedCardName = aiCard.name;
      }
      if (aiSpecialDamage > 0) {
        const nextHp = Math.max(0, (playerCardHp[playerCardId] ?? 0) - aiSpecialDamage);
        playerCardHp[playerCardId] = nextHp;
        if (nextHp === 0 && !destroyedCardName) destroyedCardName = playerCard.name;
      }

      // Apply 2-turn cooldown (cannot be used for next 2 rounds)
      playerCooldowns[playerCardId] = battle.currentRound + 2;
      aiCooldowns[aiCardIdStr] = battle.currentRound + 2;

      const nextUsedAttrsRaw = battle.usedAttributes.includes(effectiveAttribute)
        ? battle.usedAttributes
        : [...battle.usedAttributes, effectiveAttribute];
      const nextUsedAttrs = nextUsedAttrsRaw.length >= 6 ? [] : nextUsedAttrsRaw;

      const narrativeTrigger = destroyedCardName
        ? "card_destroyed"
        : roundWinner === "player"
        ? "round_win"
        : roundWinner === "ai"
        ? "round_loss"
        : "round_draw";

      const narrative = await buildDynamicNarrative(
        narrativeTrigger,
        bot.personality,
        effectiveAttribute,
        {
          bot: bot.name,
          playerCard: playerCard.name,
          aiCard: aiCard.name,
          attr: effectiveAttribute,
          playerVal: finalPlayerVal,
          aiVal: finalAiVal,
          damage,
          ...relationVars,
        },
        userFetish
      );

      const botDialogue =
        roundWinner === "player"
          ? bot.dialogue.onLose
          : roundWinner === "ai"
          ? bot.dialogue.onWin
          : "A deadlock! Let's see what you pick next.";

      const newPlayerScore =
        battle.playerScore + (roundWinner === "player" ? 1 : 0);
      const newAiScore = battle.aiScore + (roundWinner === "ai" ? 1 : 0);

      const anyPlayerAlive = Object.values(playerCardHp).some((hp) => hp > 0);
      const anyAiAlive = Object.values(aiCardHp).some((hp) => hp > 0);
      const reachedMaxRounds = battle.currentRound >= battle.maxRounds;
      const isComplete = !anyPlayerAlive || !anyAiAlive || reachedMaxRounds;

      let matchWinner: "player" | "ai" | "draw" | undefined;
      let rewardCoins = 0;
      let rewardExp = 0;
      let rewardShards = 0;
      let closingNarrative = "";
      let endStoryDialogue = "";

      if (isComplete) {
        if (!anyAiAlive && anyPlayerAlive) {
          matchWinner = "player";
        } else if (!anyPlayerAlive && anyAiAlive) {
          matchWinner = "ai";
        } else {
          matchWinner =
            newPlayerScore > newAiScore
              ? "player"
              : newAiScore > newPlayerScore
              ? "ai"
              : "draw";
        }

        if (battle.seasonId) {
          // Seasonal encounter rewards are configured on the encounter itself.
          // Do not also pay the bot's generic rewards for the same victory.
          rewardCoins = 0;
          rewardExp = 0;
          rewardShards = matchWinner === "player" ? 5 : 3;
        } else if (matchWinner === "player") {
          const ddUsed = Boolean(battle.playerDoubleDownUsed || doubleDown);
          const baseBotCoins = Math.max(20, Math.round(bot.rewardCoins * 0.45));
          rewardCoins = (ddUsed ? Math.round(baseBotCoins * 1.5) : baseBotCoins) + (battle.stakePayoutCoins ?? 0);
          rewardExp = Math.max(15, Math.round(bot.rewardExp * 0.55));
          rewardShards = 3;
        } else if (matchWinner === "draw") {
          rewardCoins = Math.max(10, Math.round(bot.rewardCoins * 0.2)) + (battle.stakeCoins ?? 0);
          rewardExp = Math.max(10, Math.round(bot.rewardExp * 0.3));
          rewardShards = 1;
        } else {
          rewardCoins = (battle.stakeCoins ?? 0) > 0 ? 0 : Math.max(5, Math.round(bot.rewardCoins * 0.1));
          rewardExp = Math.max(10, Math.round(bot.rewardExp * 0.2));
          rewardShards = 1;
        }

        closingNarrative = await buildDynamicNarrative(
          matchWinner === "player" ? "match_win" : "match_loss",
          bot.personality,
          "any",
          { bot: bot.name, ...relationVars },
          userFetish
        );

        endStoryDialogue = await buildDynamicNarrative(
          matchWinner === "player" ? "end_story_win" : "end_story_loss",
          bot.personality,
          "any",
          { bot: bot.name, ...relationVars },
          userFetish
        );
        const relationSlots = userDoc?.relationshipSlots ?? [];
        const relationIds = relationSlots.map((slot: any) => slot.cardId).filter(Boolean);
        const relationCards = relationIds.length ? await CardModel.find({ _id: { $in: relationIds } }).select("_id name") : [];
        const relationNames: Record<string, string> = {};
        for (const slot of relationSlots as any[]) {
          const relationCard = relationCards.find((item) => item._id.toString() === slot.cardId?.toString());
          relationNames[`relation_${slot.slot}`] = relationCard?.name ?? (String(slot.role ?? "").trim() || "someone important");
          relationNames[`relation_${slot.slot}_role`] = String(slot.role ?? "").trim() || "someone important";
        }
        const resolveRelationTokens = (value: string) => value.replace(/\b(relation_[1-3](?:_role)?)\b/gi, (token) => relationNames[token.toLowerCase()] ?? "someone important");
        endStoryDialogue = resolveRelationTokens(endStoryDialogue);
        closingNarrative = resolveRelationTokens(closingNarrative);
      }

      // Compute next alternating turn owner & AI pre-selection if AI's turn
      const nextRound = isComplete ? battle.currentRound : battle.currentRound + 1;
      const nextRoundModifier: RoundModifier = isComplete
        ? "normal"
        : rollNextRoundModifier(nextRound);
      const nextTurnOwner: "player" | "ai" =
        !isComplete && nextRound % 2 === 0 ? "ai" : "player";
      let nextPendingAiMove: {
        aiCardId: string;
        aiCardName: string;
        attribute: BattleAttribute;
        aiValue: number;
      } | null = null;

      if (!isComplete && nextTurnOwner === "ai") {
        const nextAliveAi = aiDeckCards.filter(
          (c) => (aiCardHp[c._id.toString()] ?? 0) > 0
        );
        const nextReadyAi = nextAliveAi.filter(
          (c) => (aiCooldowns[c._id.toString()] ?? 0) < nextRound
        );
        const nextAiPool =
          nextReadyAi.length > 0
            ? nextReadyAi
            : nextAliveAi.length > 0
            ? nextAliveAi
            : aiDeckCards;
        const pick = pickAiOpeningMove(
          nextAiPool,
          nextUsedAttrs,
          bot.personality,
          bot.preferredAttribute
        );
        nextPendingAiMove = {
          aiCardId: pick.aiCard._id.toString(),
          aiCardName: pick.aiCard.name,
          attribute: pick.attribute,
          aiValue: pick.aiCard.attributes[pick.attribute],
        };
      }

      const roundRecord = {
        roundNumber: battle.currentRound,
        playerCardId: playerCard._id,
        aiCardId: aiCard._id,
        attribute: effectiveAttribute,
        playerValue: finalPlayerVal,
        aiValue: finalAiVal,
        damage,
        destroyedCardName,
        winner: roundWinner,
        narrative,
        botDialogue,
        playerType,
        aiType,
        playerAbilityUsed: clash.playerAbilityUsed,
        aiAbilityUsed: clash.aiAbilityUsed,
        specialDamage: playerSpecialDamage,
        playerSpecialUsed: playerSpecialResult?.activated
          ? playerSpecialResult.abilityName ?? null
          : null,
        aiSpecialUsed: aiSpecialResult?.activated
          ? aiSpecialResult.abilityName ?? null
          : null,
        playerSpecialCrit: Boolean(playerSpecialResult?.isCrit),
        aiSpecialCrit: Boolean(aiSpecialResult?.isCrit),
        typeAdvantage: clash.playerHasAdvantage
          ? ("player" as const)
          : clash.aiHasAdvantage
          ? ("ai" as const)
          : ("none" as const),
        debuffAppliedTo: clash.applyDebuffToAi
          ? ("ai" as const)
          : clash.applyDebuffToPlayer
          ? ("player" as const)
          : null,
        modifier: activeModifier,
        doubleDown,
      };

      const { updatedBattle, updatedUser, battleAwarded } =
        await withOptionalTransaction(async (session) => {
          const b = await BattleModel.findOneAndUpdate(
            { _id: battle._id, status: "active" },
            {
              $push: {
                rounds: roundRecord,
                narrativeLog: isComplete
                  ? { $each: [narrative, closingNarrative] }
                  : narrative,
              },
              $set: {
                playerCardHp,
                aiCardHp,
                playerCooldowns,
                aiCooldowns,
                playerAbilityCooldowns,
                aiAbilityCooldowns,
                playerPower: nextPlayerPower,
                aiPower: nextAiPower,
                playerSpecialCooldowns,
                aiSpecialCooldowns,
                playerStatDisruption: nextPlayerStatDisruption,
                aiStatDisruption: nextAiStatDisruption,
                playerDebuffUntilRound: nextPlayerDebuffUntilRound,
                aiDebuffUntilRound: nextAiDebuffUntilRound,
                playerDoubleDownUsed: Boolean(battle.playerDoubleDownUsed || doubleDown),
                usedAttributes: nextUsedAttrs,
                turnOwner: nextTurnOwner,
                pendingAiMove: nextPendingAiMove,
                playerScore: newPlayerScore,
                aiScore: newAiScore,
                currentRound: nextRound,
                currentRoundModifier: nextRoundModifier,
                status: isComplete ? "completed" : "active",
                winner: matchWinner,
              },
            },
            { new: true, session: session ?? undefined }
          );
          if (!b) throw new AppError("Battle state conflict", 409);

          let u = await UserModel.findById(userId).session(session ?? null);
          if (!u) throw new AppError("User not found", 404);

          let awardedNow = false;
          if (isComplete) {
            const rewardedBattle = await BattleModel.findOneAndUpdate(
              { _id: battle._id, rewardAwarded: false },
              {
                $set: {
                  rewardAwarded: true,
                  rewardCoins,
                  rewardExp,
                },
              },
              { new: true, session: session ?? undefined }
            );

            let levelUpReward: {
              leveledUpTo: number | null;
              levelGoldAwarded: number;
              levelRewardDetails: { level: number; gold: number; tier: string }[];
            } = { leveledUpTo: null, levelGoldAwarded: 0, levelRewardDetails: [] };

            if (rewardedBattle) {
              awardedNow = true;
              const progCfg = await getProgressionConfig(session);
              const prevStreak = u.winStreak ?? 0;
              const nextWinStreak =
                matchWinner === "player"
                  ? prevStreak + 1
                  : matchWinner === "ai"
                  ? 0
                  : prevStreak;
              const nextBestStreak = Math.max(u.bestWinStreak ?? 0, nextWinStreak);
              const streakBonus =
                matchWinner === "player"
                  ? getWinStreakMultiplier(nextWinStreak)
                  : { coinMultiplier: 1, bonusShards: 0 };
              const finalRewardCoins = Math.round(rewardCoins * streakBonus.coinMultiplier);
              const finalRewardShards = rewardShards + streakBonus.bonusShards;
              rewardCoins = finalRewardCoins;
              rewardShards = finalRewardShards;

              const updatedUserDoc = (await UserModel.findByIdAndUpdate(
                userId,
                {
                  $inc: {
                    coins: finalRewardCoins,
                    shards: finalRewardShards,
                    "stats.battlesPlayed": 1,
                    "stats.wins": matchWinner === "player" ? 1 : 0,
                    "stats.losses": matchWinner === "ai" ? 1 : 0,
                  },
                  $set: {
                    winStreak: nextWinStreak,
                    bestWinStreak: nextBestStreak,
                  },
                },
                { new: true, session: session ?? undefined }
              ))!;

              levelUpReward = await grantExpWithLevelRewards({
                user: updatedUserDoc,
                expGain: rewardExp,
                config: progCfg,
                session,
                referenceId: battle._id.toString(),
              });
              await updatedUserDoc.save({ session: session ?? undefined });
              u = updatedUserDoc;

              await EconomyTransactionModel.create(
                [
                  {
                    userId,
                    type: "battle_reward",
                    amount: rewardCoins,
                    balanceAfter: u.coins,
                    description: `Battle vs ${bot.name} (${matchWinner?.toUpperCase()})`,
                    referenceId: battle._id.toString(),
                  },
                ],
                session ? { session } : undefined
              );
            }
          }

          return { updatedBattle: b, updatedUser: u, battleAwarded: awardedNow };
        });

      let finalUser = updatedUser;
      let seasonVictoryScene: { event?: "firstEncounter" | "firstLoss" | "firstVictory"; speaker: string; lines: string[]; backgroundUrl: string; portraitUrl: string; musicUrl?: string; soundUrl?: string; nodes?: any[]; selectedFetish?: string } | undefined;
      if (isComplete && battleAwarded && battle.seasonId && battle.seasonEncounterId && matchWinner === "ai") {
        const season = await SeasonModel.findById(battle.seasonId);
        const encounter = season?.encounters.find((item: any) => item.id === battle.seasonEncounterId);
        if (season && encounter) {
          const flag = `${battle.seasonEncounterId}:firstLoss`;
          await UserSeasonProgressModel.findOneAndUpdate(
            { userId, seasonId: season._id },
            { $setOnInsert: { userId, seasonId: season._id } },
            { upsert: true, new: true, setDefaultsOnInsert: true }
          );
          const progress = await UserSeasonProgressModel.findOneAndUpdate(
            { userId, seasonId: season._id, storyFlags: { $ne: flag } },
            { $addToSet: { storyFlags: flag } },
            { new: true }
          );
          const scene = encounter.storyScenes?.firstLoss;
          const dialogue = String(scene?.dialogue ?? "").trim();
          if (progress && (dialogue || (scene?.nodes?.length ?? 0) > 0)) {
            const slots = userDoc?.relationshipSlots ?? [];
            const cardIds = slots.map((slot: any) => slot.cardId).filter(Boolean);
            const cards = cardIds.length ? await CardModel.find({ _id: { $in: cardIds } }).select("_id name") : [];
            const names: Record<string, string> = {};
            for (const slot of slots as any[]) {
              const card = cards.find((item) => item._id.toString() === slot.cardId?.toString());
              names[`relation_${slot.slot}`] = card?.name ?? (String(slot.role ?? "").trim() || "someone important");
              names[`relation_${slot.slot}_role`] = String(slot.role ?? "").trim() || "someone important";
            }
            const lines = dialogue.split(/\r?\n/).map((line: string) => line.trim()).filter(Boolean)
              .map((line: string) => line.replace(/\b(relation_[1-3](?:_role)?)\b/gi, (token: string) => names[token.toLowerCase()] ?? "someone important"));
            seasonVictoryScene = { event: "firstLoss", speaker: bot.name, lines, backgroundUrl: scene?.backgroundUrl || bot.bannerUrl || "", portraitUrl: scene?.portraitUrl || bot.avatarUrl || "", musicUrl: scene?.musicUrl || "", soundUrl: scene?.soundUrl || "", nodes: (scene?.nodes ?? []).map((node: any) => ({ ...node, speaker: node.speaker || bot.name, text: String(node.text ?? "").replace(/\b(relation_[1-3](?:_role)?)\b/gi, (token: string) => names[token.toLowerCase()] ?? "someone important"), choices: (node.choices ?? []).filter((choice: any) => !choice.fetish || choice.fetish.toLowerCase() === "any" || choice.fetish.toLowerCase() === String(userFetish).toLowerCase()).map((choice: any) => ({ ...choice, label: String(choice.label ?? "").replace(/\b(relation_[1-3](?:_role)?)\b/gi, (token: string) => names[token.toLowerCase()] ?? "someone important") })) })), selectedFetish: userFetish };
          }
        }
      }

      if (isComplete && battleAwarded && battle.seasonId && battle.seasonEncounterId) {
        const marked = await BattleModel.findOneAndUpdate(
          { _id: battle._id, seasonProgressAwarded: false },
          { $set: { seasonProgressAwarded: true } },
          { new: true }
        );
        if (marked && matchWinner === "player") {
          const season = await SeasonModel.findById(battle.seasonId);
          const encounter = season?.encounters.find((e: any) => e.id === battle.seasonEncounterId);
          if (season && encounter) {
            const priorProgress = await UserSeasonProgressModel.findOne({ userId, seasonId: season._id });
            const priorEncounterWins = priorProgress?.encounterWins?.[encounter.id] ?? ((priorProgress?.defeatedEncounterIds ?? []).includes(encounter.id) ? 1 : 0);
            const progress = await UserSeasonProgressModel.findOneAndUpdate(
              { userId, seasonId: season._id },
              { $inc: { points: encounter.points, wins: 1, [`encounterWins.${encounter.id}`]: 1 } },
              { upsert: true, new: true, setDefaultsOnInsert: true }
            );
            const currentEncounterWins = progress.encounterWins[encounter.id] ?? 1;
            const firstClear = priorEncounterWins < (encounter.requiredWins ?? 1) && currentEncounterWins >= (encounter.requiredWins ?? 1);
            if (firstClear) {
              const variants = encounter.specialDialogues ?? [];
              const selectedVariant = variants
                .filter((item: any) => (item.fetish === "any" || item.fetish === userFetish) && (item.personality === "any" || item.personality === bot.personality))
                .sort((a: any, b: any) => Number(b.fetish === userFetish) + Number(b.personality === bot.personality) - Number(a.fetish === userFetish) - Number(a.personality === bot.personality))[0];
              const baseLines = String(encounter.victoryDialogue ?? "").split(/\\r?\\n/).map((line: string) => line.trim()).filter(Boolean);
              const variantLines = String(selectedVariant?.text ?? "").split(/\\r?\\n/).map((line: string) => line.trim()).filter(Boolean);
              let lines = [...baseLines, ...variantLines];
              const victorySceneConfig = encounter.storyScenes?.firstVictory;
              const configuredVictory = String(victorySceneConfig?.dialogue ?? "").trim();
              if (configuredVictory) lines = [...configuredVictory.split(/\r?\n/).map((line: string) => line.trim()).filter(Boolean), ...variantLines];
              if (lines.length === 0 && bot.dialogue?.onLose) lines.push(bot.dialogue.onLose);
              const relationshipSlots = userDoc?.relationshipSlots ?? [];
              const relationshipCardIds = relationshipSlots.map((slot: any) => slot.cardId).filter(Boolean);
              const relationshipCards = relationshipCardIds.length
                ? await CardModel.find({ _id: { $in: relationshipCardIds } }).select("_id name")
                : [];
              const relationNames: Record<string, string> = {};
              for (const slot of relationshipSlots as any[]) {
                const card = relationshipCards.find((item) => item._id.toString() === slot.cardId?.toString());
                relationNames[`relation_${slot.slot}`] = card?.name ?? (String(slot.role ?? "").trim() || "someone important");
      relationNames[`relation_${slot.slot}_role`] = String(slot.role ?? "").trim() || "someone important";
              }
              lines = lines.map((line) => line.replace(/\b(relation_[1-3](?:_role)?)\b/gi, (token) => relationNames[token.toLowerCase()] ?? "someone important"));
              const victoryFlag = `${encounter.id}:firstVictory`;
              const victoryFlagUpdate = await UserSeasonProgressModel.findOneAndUpdate(
                { userId, seasonId: season._id, storyFlags: { $ne: victoryFlag } },
                { $addToSet: { storyFlags: victoryFlag } },
                { new: true }
              );
              if (victoryFlagUpdate && (lines.length || (victorySceneConfig?.nodes?.length ?? 0) > 0)) {
                seasonVictoryScene = { event: "firstVictory", speaker: bot.name, lines, backgroundUrl: victorySceneConfig?.backgroundUrl || bot.bannerUrl || "", portraitUrl: victorySceneConfig?.portraitUrl || bot.avatarUrl || "", musicUrl: victorySceneConfig?.musicUrl || "", soundUrl: victorySceneConfig?.soundUrl || "", nodes: (victorySceneConfig?.nodes ?? []).map((node: any) => ({ ...node, speaker: node.speaker || bot.name, text: String(node.text ?? "").replace(/\b(relation_[1-3](?:_role)?)\b/gi, (token: string) => relationNames[token.toLowerCase()] ?? "someone important"), choices: (node.choices ?? []).filter((choice: any) => !choice.fetish || choice.fetish.toLowerCase() === "any" || choice.fetish.toLowerCase() === String(userFetish).toLowerCase()).map((choice: any) => ({ ...choice, label: String(choice.label ?? "").replace(/\b(relation_[1-3](?:_role)?)\b/gi, (token: string) => relationNames[token.toLowerCase()] ?? "someone important") })) })), selectedFetish: userFetish };
              }
            }
            if (currentEncounterWins >= (encounter.requiredWins ?? 1)) {
              await UserSeasonProgressModel.updateOne({ _id: progress._id }, { $addToSet: { defeatedEncounterIds: encounter.id } });
            }
            const rewardSet = (progress.encounterWins[encounter.id] ?? 1) === 1 ? encounter.firstWinRewards : encounter.repeatWinRewards;
            let seasonGold = 0, seasonExp = 0;
            for (const reward of rewardSet ?? []) {
              if (reward.type === "gold") seasonGold += reward.quantity;
              if (reward.type === "exp") seasonExp += reward.quantity;
              if (reward.type === "card" && reward.cardId) {
                await InventoryModel.findOneAndUpdate({ userId, cardId: reward.cardId }, { $inc: { quantity: reward.quantity }, $setOnInsert: { userId, cardId: reward.cardId } }, { upsert: true, new: true });
              }
            }
            if (seasonGold > 0) {
              await UserSeasonProgressModel.updateOne({ _id: progress._id }, { $inc: { goldEarned: seasonGold } });
            }
            if (seasonGold || seasonExp) {
              const seasonUser = await UserModel.findById(userId);
              if (seasonUser) {
                seasonUser.coins += seasonGold;
                const seasonProgressionConfig = await getProgressionConfig();
                await grantExpWithLevelRewards({ user: seasonUser, expGain: seasonExp, config: seasonProgressionConfig, referenceId: `${season._id}:${encounter.id}:${battle._id}` });
                await seasonUser.save(); finalUser = seasonUser;
                if (seasonGold) await EconomyTransactionModel.create({ userId, type: "season_reward", amount: seasonGold, balanceAfter: seasonUser.coins, description: `Season encounter: ${encounter.name}`, referenceId: `${season._id}:${encounter.id}:${battle._id}` });
                rewardCoins += seasonGold;
                rewardExp += seasonExp;
                await BattleModel.updateOne({ _id: battle._id }, { $set: { rewardCoins, rewardExp } });
              }
            }
          }
        }
      }

      const contractEvents: DailyProgressEvent[] = [
        {
          eventKey: `card_played:${battle._id.toString()}:r${battle.currentRound}`,
          type: "CARD_PLAYED",
          cardId: playerCard._id.toString(),
          cardRarity: playerCard.rarity,
          battleMode: battle.mode,
        },
      ];

      if (isComplete && battleAwarded) {
        contractEvents.push({
          eventKey: `battle_completed:${battle._id.toString()}`,
          type: "BATTLE_COMPLETED",
          battleMode: battle.mode,
        });

        if (matchWinner === "player") {
          contractEvents.push({
            eventKey: `battle_won:${battle._id.toString()}`,
            type: "BATTLE_WON",
            battleMode: battle.mode,
          });
          contractEvents.push({
            eventKey: `battle_mode_won:${battle._id.toString()}`,
            type: "BATTLE_MODE_WON",
            battleMode: battle.mode,
          });

          const anyPlayerLostCard = Object.values(playerCardHp).some(
            (hp) => hp <= 0
          );
          if (!anyPlayerLostCard) {
            contractEvents.push({
              eventKey: `battle_no_loss:${battle._id.toString()}`,
              type: "BATTLE_WON_WITHOUT_CARD_LOSS",
              battleMode: battle.mode,
            });
          }

          const usedCardIds = Array.from(
            new Set(updatedBattle.rounds.map((r) => r.playerCardId.toString()))
          );
          const usedCards = await CardModel.find({
            _id: { $in: usedCardIds },
          });
          const cardMap = new Map(
            usedCards.map((c) => [c._id.toString(), c])
          );
          for (const cId of usedCardIds) {
            const cDoc = cardMap.get(cId);
            if (!cDoc) continue;
            contractEvents.push({
              eventKey: `battle_win_rarity:${battle._id.toString()}:${cId}`,
              type: "BATTLE_WON_WITH_RARITY",
              cardId: cId,
              cardRarity: cDoc.rarity,
              battleMode: battle.mode,
            });
            if (cDoc.rarity === "Common") {
              contractEvents.push({
                eventKey: `battle_win_common:${battle._id.toString()}:${cId}`,
                type: "BATTLE_WON_WITH_COMMON",
                cardId: cId,
                cardRarity: "Common",
                battleMode: battle.mode,
              });
            }
          }
        }
      }

      await recordDailyContractEvents(userId, contractEvents);

      const pickRandom = (arr?: string[], single?: string) => {
        const list = arr && arr.length > 0 ? arr : single ? [single] : [];
        if (list.length === 0) return "";
        return list[Math.floor(Math.random() * list.length)];
      };

      const winnerVideoUrl =
        roundWinner === "player"
          ? pickRandom(playerCard.winVideoUrls, playerCard.winVideoUrl) ||
            pickRandom(aiCard.loseVideoUrls)
          : roundWinner === "ai"
          ? pickRandom(aiCard.winVideoUrls, aiCard.winVideoUrl) ||
            pickRandom(playerCard.loseVideoUrls)
          : "";

      const fallbackEndVideo =
        matchWinner === "player"
          ? pickRandom(playerCard.winVideoUrls, playerCard.winVideoUrl)
          : pickRandom(aiCard.winVideoUrls, aiCard.winVideoUrl);
      const endVideoUrl =
        (matchWinner === "player" ? bot.loseVideoUrl : bot.winVideoUrl) ||
        fallbackEndVideo;

      const playerDeckCardsForPower = isComplete
        ? await CardModel.find({ _id: { $in: battle.playerDeckCardIds } }).select("overall")
        : [];
      const deckPower = playerDeckCardsForPower.length
        ? Math.round(
            playerDeckCardsForPower.reduce((s, c) => s + c.overall, 0) /
              playerDeckCardsForPower.length
          )
        : undefined;
      const recommendedPower =
        isComplete && aiDeckCards.length
          ? Math.round(
              aiDeckCards.reduce((s, c) => s + c.overall, 0) / aiDeckCards.length
            )
          : undefined;

      let unlockedScene: {
        sceneId: string;
        name: string;
        cardId: string;
        category: string;
        assetUrl: string;
      } | null = null;
      if (isComplete && (matchWinner === "player" || matchWinner === "ai")) {
        const targetCategory = matchWinner === "player" ? "victory" : "defeat";
        const [progCfg, invRows] = await Promise.all([
          getProgressionConfig(),
          InventoryModel.find({
            userId,
            cardId: { $in: updatedBattle.playerDeckCardIds },
          }).select("cardId unlockedSceneIds"),
        ]);
        const unlockedIds = new Set(invRows.flatMap((r) => r.unlockedSceneIds ?? []));
        const candidates = progCfg.scenes.filter(
          (s) =>
            s.enabled &&
            s.category === targetCategory &&
            unlockedIds.has(s.sceneId)
        );
        if (candidates.length > 0) {
          unlockedScene =
            candidates[Math.floor(Math.random() * candidates.length)];
        }
      }

      res.json({
        roundResult: {
          ...roundRecord,
          playerCard: formatCard(playerCard),
          aiCard: formatCard(aiCard),
          winnerVideoUrl,
        },
        battle: {
          id: updatedBattle._id.toString(),
          mode: updatedBattle.mode,
          status: updatedBattle.status,
          currentRound: updatedBattle.currentRound,
          currentRoundModifier: updatedBattle.currentRoundModifier ?? "normal",
          maxRounds: updatedBattle.maxRounds,
          playerScore: updatedBattle.playerScore,
          aiScore: updatedBattle.aiScore,
          stakeCoins: updatedBattle.stakeCoins ?? 0,
          stakePayoutCoins: updatedBattle.stakePayoutCoins ?? 0,
          playerCardHp,
          aiCardHp,
          playerCooldowns,
          playerAbilityCooldowns,
          playerPower: nextPlayerPower,
          aiPower: nextAiPower,
          playerSpecialCooldowns,
          specialAbilitiesEnabled: specialGlobalCfg.enabled,
          playerDebuffUntilRound: nextPlayerDebuffUntilRound,
          aiDebuffUntilRound: nextAiDebuffUntilRound,
          playerDoubleDownUsed: Boolean(updatedBattle.playerDoubleDownUsed),
          usedAttributes: nextUsedAttrs,
          turnOwner: nextTurnOwner,
          pendingAiMove: nextPendingAiMove,
          usedPlayerCardIds: [],
          narrativeLog: updatedBattle.narrativeLog,
          winner: updatedBattle.winner,
          rewardCoins,
          rewardExp,
          rewardShards,
          deckPower,
          recommendedPower,
          endStoryDialogue,
          endVideoUrl,
          seasonVictoryScene,
          unlockedScene,
        },
        user: sanitizeUser(finalUser),
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post("/:id/forfeit", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const battle = await BattleModel.findOneAndUpdate(
      { _id: req.params.id, userId, status: "active" },
      {
        $set: { status: "completed", winner: "ai", rewardAwarded: true },
        $push: { narrativeLog: "Player forfeited the match." },
      },
      { new: true }
    );
    if (!battle) {
      res.json({ ok: true });
      return;
    }
    const user = await UserModel.findByIdAndUpdate(
      userId,
      {
        $inc: { "stats.battlesPlayed": 1, "stats.losses": 1 },
        $set: { winStreak: 0 },
      },
      { new: true }
    );
    res.json({ ok: true, user: user ? sanitizeUser(user) : undefined });
  } catch (err) {
    next(err);
  }
});

export const battlesRouter = router;
