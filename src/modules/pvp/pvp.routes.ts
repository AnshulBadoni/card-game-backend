import crypto from "node:crypto";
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
import { resolveStakeTier } from "../../utils/battleStakes.js";
import {
  clampPower,
  computePowerCharge,
  DEFAULT_SPECIAL_ABILITIES_CONFIG,
  resolveSpecialAbility,
} from "../../utils/specialAbilityEngine.js";
import type { RoundModifier } from "../../utils/typeBattleMechanics.js";
import type { CardType } from "../../utils/typeClassifier.js";
import { BattleAttribute } from "../bots/bot.model.js";
import {
  CardModel,
  computeCardHp,
  formatCard,
  getCardUpgradeBonuses,
  getRarityStatCap,
  ICard,
} from "../cards/card.model.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import {
  getProgressionConfig,
  grantExpWithLevelRewards,
} from "../progression/progression.service.js";
import { sanitizeUser, UserModel } from "../users/user.model.js";
import {
  IPvpMatch,
  PvpBattleMode,
  PvpMatchModel,
  PvpPlayerRole,
} from "./pvp.model.js";

const router = Router();

const TURN_TIMEOUT_MS = 45_000;
const QUEUE_STALE_MS = 2 * 60_000;

const MODE_REWARDS: Record<PvpBattleMode, { winCoins: number; winExp: number }> = {
  quick_duel: { winCoins: 240, winExp: 120 },
  team: { winCoins: 280, winExp: 140 },
  best_of_five: { winCoins: 320, winExp: 160 },
  draft: { winCoins: 320, winExp: 160 },
};

const FORFEIT_EXP_PENALTY = 25;

const createOrQueueSchema = z.object({
  mode: z.enum(["quick_duel", "best_of_five", "draft", "team"]),
  playerCardIds: z.array(z.string()).optional(),
  stakeCoins: z.coerce.number().int().min(0).optional().default(0),
});

const joinRoomSchema = z.object({
  roomCode: z.string().trim().min(4).max(12),
  playerCardIds: z.array(z.string()).optional(),
  stakeCoins: z.coerce.number().int().min(0).optional().default(0),
});

const playMoveSchema = z.object({
  cardId: z.string().min(1),
  attribute: z.enum(["face", "ass", "kink", "breasts", "nasty", "pop"]).optional(),
  useAbility: z.boolean().optional().default(false),
  activateSpecial: z.boolean().optional().default(false),
  doubleDown: z.boolean().optional().default(false),
  idempotencyKey: z.string().max(80).optional(),
});

function getMaxRounds(mode: PvpBattleMode): number {
  return mode === "team" ? 10 : 12;
}

function computeStrikeDamage(diff: number): number {
  if (diff >= 15) return 4;
  if (diff >= 8) return 3;
  if (diff >= 3) return 2;
  return 1;
}

function generateRoomCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += alphabet[crypto.randomInt(0, alphabet.length)];
  }
  return code;
}

async function resolvePlayerDeck(
  userId: string,
  mode: PvpBattleMode,
  playerCardIds?: string[]
): Promise<ICard[]> {
  if (mode === "draft") {
    let deck: ICard[] = [];
    if (playerCardIds && playerCardIds.length > 0) {
      if (playerCardIds.length !== 5) {
        throw new AppError("Draft mode requires 5 cards", 400);
      }
      deck = await CardModel.find({ _id: { $in: playerCardIds }, active: true });
      if (deck.length !== 5) {
        throw new AppError("One or more drafted cards are unavailable", 400);
      }
    } else {
      deck = await CardModel.aggregate([
        { $match: { active: true } },
        { $sample: { size: 5 } },
      ]);
      if (deck.length === 0) {
        throw new AppError("No active cards available in catalog", 400);
      }
    }
    return deck;
  }

  const invItems = await InventoryModel.find({
    userId,
    quantity: { $gt: 0 },
  }).populate<{ cardId: ICard | null }>("cardId");
  const ownedCards = invItems
    .map((i) => i.cardId)
    .filter((c): c is ICard => Boolean(c && c.active));

  if (ownedCards.length === 0) {
    throw new AppError("You need at least 1 owned card to play PvP", 400);
  }

  const requiredCount = mode === "best_of_five" ? 5 : mode === "team" ? 3 : 0;
  if (requiredCount > 0 && ownedCards.length < requiredCount) {
    throw new AppError(
      `${mode === "team" ? "Team Battle" : "Best of Five"} requires at least ${requiredCount} owned cards`,
      400
    );
  }

  if (playerCardIds && playerCardIds.length > 0) {
    if (requiredCount > 0 && playerCardIds.length !== requiredCount) {
      throw new AppError(`Select exactly ${requiredCount} cards`, 400);
    }
    const ownedMap = new Map(ownedCards.map((c) => [c._id.toString(), c]));
    const selected = playerCardIds
      .map((id) => ownedMap.get(id))
      .filter((c): c is ICard => Boolean(c));
    if (selected.length !== playerCardIds.length) {
      throw new AppError("One or more selected cards are not owned", 403);
    }
    return selected;
  }

  const shuffled = [...ownedCards].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, requiredCount > 0 ? requiredCount : Math.min(5, shuffled.length));
}

function buildHpMap(deck: ICard[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const c of deck) {
    map[c._id.toString()] = computeCardHp(c.overall);
  }
  return map;
}

function getActiveMover(match: IPvpMatch): PvpPlayerRole {
  if (match.turnPhase === "pick_lead") return match.turnOwner;
  return match.turnOwner === "player1" ? "player2" : "player1";
}

function computePvpRewards(
  mode: PvpBattleMode,
  winner: "player1" | "player2" | "draw",
  forfeitedBy?: PvpPlayerRole,
  p1DoubleDown = false,
  p2DoubleDown = false
) {
  const base = MODE_REWARDS[mode];
  const calcFor = (role: PvpPlayerRole) => {
    if (winner === "draw") {
      return {
        coins: Math.round(base.winCoins * 0.5),
        exp: Math.round(base.winExp * 0.55),
        shards: 3,
      };
    }
    if (winner === role) {
      const dd = role === "player1" ? p1DoubleDown : p2DoubleDown;
      return {
        coins: dd ? Math.round(base.winCoins * 1.5) : base.winCoins,
        exp: base.winExp,
        shards: 6,
      };
    }
    if (forfeitedBy === role) {
      return { coins: 0, exp: -FORFEIT_EXP_PENALTY, shards: 0 };
    }
    return {
      coins: Math.round(base.winCoins * 0.25),
      exp: Math.round(base.winExp * 0.35),
      shards: 2,
    };
  };
  return { p1: calcFor("player1"), p2: calcFor("player2") };
}

async function awardPvpMatchRewards(matchId: string): Promise<IPvpMatch | null> {
  return withOptionalTransaction(async (session) => {
    const match = await PvpMatchModel.findOneAndUpdate(
      { _id: matchId, status: "completed", rewardAwarded: false },
      { $set: { rewardAwarded: true } },
      { new: true, session: session ?? undefined }
    );
    if (!match || !match.winner || !match.player2Id) return null;

    const rewards = computePvpRewards(
      match.mode,
      match.winner,
      match.forfeitedBy,
      match.player1DoubleDownUsed,
      match.player2DoubleDownUsed
    );
    const progCfg = await getProgressionConfig(session);
    const rankedCfg = progCfg.rankedConfig;
    const baseRating = rankedCfg?.baseRating ?? 1000;
    const kFactor = rankedCfg?.kFactor ?? 32;
    const ratingFloor = rankedCfg?.ratingFloor ?? 600;

    const [p1Doc, p2Doc] = await Promise.all([
      UserModel.findById(match.player1Id).select("rating peakRating").session(session ?? null),
      UserModel.findById(match.player2Id).select("rating peakRating").session(session ?? null),
    ]);
    const r1 = p1Doc?.rating ?? baseRating;
    const r2 = p2Doc?.rating ?? baseRating;
    const expected1 = 1 / (1 + Math.pow(10, (r2 - r1) / 400));
    const score1 = match.winner === "player1" ? 1 : match.winner === "player2" ? 0 : 0.5;
    const rawDelta1 = Math.round(kFactor * (score1 - expected1));
    const delta1 = match.winner === "draw" ? rawDelta1 : match.winner === "player1" ? Math.max(4, rawDelta1) : Math.min(-4, rawDelta1);
    const delta2 = -delta1;

    const entries: Array<{
      uid: string;
      role: PvpPlayerRole;
      reward: { coins: number; exp: number; shards: number };
      opponentName: string;
    }> = [
      {
        uid: match.player1Id.toString(),
        role: "player1",
        reward: rewards.p1,
        opponentName: match.player2Name || "Opponent",
      },
      {
        uid: match.player2Id.toString(),
        role: "player2",
        reward: rewards.p2,
        opponentName: match.player1Name || "Opponent",
      },
    ];

    for (const entry of entries) {
      const won = match.winner === entry.role;
      const lost = match.winner !== "draw" && !won;
      const existingUser = await UserModel.findById(entry.uid).session(session ?? null);
      if (!existingUser) continue;

      const prevStreak = existingUser.winStreak ?? 0;
      const nextWinStreak = won ? prevStreak + 1 : lost ? 0 : prevStreak;
      const nextBestStreak = Math.max(existingUser.bestWinStreak ?? 0, nextWinStreak);
      const streakBonus = won
        ? getWinStreakMultiplier(nextWinStreak)
        : { coinMultiplier: 1, bonusShards: 0 };
      const myStake =
        entry.role === "player1" ? match.player1StakeCoins ?? 0 : match.player2StakeCoins ?? 0;
      const stakeBonus =
        match.winner === entry.role
          ? entry.role === "player1"
            ? match.player1StakePayout ?? 0
            : match.player2StakePayout ?? 0
          : match.winner === "draw"
          ? myStake
          : 0;
      const finalCoins =
        lost && myStake > 0
          ? 0
          : Math.round(entry.reward.coins * streakBonus.coinMultiplier) + stakeBonus;
      const finalShards = entry.reward.shards + streakBonus.bonusShards;
      entry.reward.coins = finalCoins;
      entry.reward.shards = finalShards;

      const prevRating = existingUser.rating ?? baseRating;
      const ratingDelta = entry.role === "player1" ? delta1 : delta2;
      const nextRating = Math.max(ratingFloor, prevRating + ratingDelta);
      const nextPeakRating = Math.max(existingUser.peakRating ?? baseRating, nextRating);

      const updatedUser = await UserModel.findByIdAndUpdate(
        entry.uid,
        {
          $inc: {
            coins: finalCoins,
            shards: finalShards,
            "stats.battlesPlayed": 1,
            "stats.wins": won ? 1 : 0,
            "stats.losses": lost ? 1 : 0,
          },
          $set: {
            winStreak: nextWinStreak,
            bestWinStreak: nextBestStreak,
            rating: nextRating,
            peakRating: nextPeakRating,
          },
        },
        { new: true, session: session ?? undefined }
      );
      if (!updatedUser) continue;

      if (entry.reward.exp > 0) {
        await grantExpWithLevelRewards({
          user: updatedUser,
          expGain: entry.reward.exp,
          config: progCfg,
          session,
          referenceId: match._id.toString(),
        });
        await updatedUser.save({ session: session ?? undefined });
      } else if (entry.reward.exp < 0) {
        updatedUser.exp = Math.max(100, (updatedUser.exp ?? 100) + entry.reward.exp);
        await updatedUser.save({ session: session ?? undefined });
      }

      if (entry.reward.coins > 0) {
        await EconomyTransactionModel.create(
          [
            {
              userId: entry.uid,
              type: "battle_reward",
              amount: entry.reward.coins,
              balanceAfter: updatedUser.coins,
              description: `PvP vs ${entry.opponentName} (${won ? "WIN" : lost ? "LOSS" : "DRAW"})`,
              referenceId: match._id.toString(),
            },
          ],
          session ? { session } : undefined
        );
      }
    }

    match.player1RewardCoins = rewards.p1.coins;
    match.player1RewardExp = rewards.p1.exp;
    match.player2RewardCoins = rewards.p2.coins;
    match.player2RewardExp = rewards.p2.exp;
    match.player1RatingDelta = delta1;
    match.player2RatingDelta = delta2;
    await match.save({ session: session ?? undefined });
    return match;
  });
}

async function checkAndApplyTimeout(match: IPvpMatch): Promise<IPvpMatch> {
  if (
    match.status !== "active" ||
    !match.turnDeadline ||
    Date.now() <= match.turnDeadline.getTime()
  ) {
    return match;
  }

  const timedOutRole = getActiveMover(match);
  const winnerRole: PvpPlayerRole = timedOutRole === "player1" ? "player2" : "player1";
  const timedOutName =
    timedOutRole === "player1" ? match.player1Name : match.player2Name || "Opponent";

  const updated = await PvpMatchModel.findOneAndUpdate(
    { _id: match._id, status: "active", version: match.version },
    {
      $set: {
        status: "completed",
        winner: winnerRole,
        forfeitedBy: timedOutRole,
        pendingLeadMove: null,
        turnDeadline: null,
      },
      $push: {
        narrativeLog: `${timedOutName} ran out of time and forfeited the match.`,
      },
      $inc: { version: 1 },
    },
    { new: true }
  );

  if (!updated) {
    const fresh = await PvpMatchModel.findById(match._id);
    return fresh ?? match;
  }

  const rewarded = await awardPvpMatchRewards(updated._id.toString());
  return rewarded ?? updated;
}

async function formatPvpMatchForUser(match: IPvpMatch, userId: string) {
  const isP1 = match.player1Id.toString() === userId;
  const role: PvpPlayerRole = isP1 ? "player1" : "player2";
  const otherRole: PvpPlayerRole = isP1 ? "player2" : "player1";

  const allCardIds = [
    ...match.player1DeckCardIds,
    ...match.player2DeckCardIds,
  ];
  const cardDocs = allCardIds.length
    ? await CardModel.find({ _id: { $in: allCardIds } })
    : [];
  const cardMap = new Map(cardDocs.map((c) => [c._id.toString(), formatCard(c)]));

  const myDeckIds = isP1 ? match.player1DeckCardIds : match.player2DeckCardIds;
  const oppDeckIds = isP1 ? match.player2DeckCardIds : match.player1DeckCardIds;

  const myDeck = myDeckIds
    .map((id) => cardMap.get(id.toString()))
    .filter((c): c is ReturnType<typeof formatCard> => Boolean(c));
  const oppDeck = oppDeckIds
    .map((id) => cardMap.get(id.toString()))
    .filter((c): c is ReturnType<typeof formatCard> => Boolean(c));

  const activeMover = getActiveMover(match);
  const isMyTurn = match.status === "active" && activeMover === role;

  const lastRound = match.rounds[match.rounds.length - 1];
  let latestRoundResult: Record<string, unknown> | null = null;
  if (lastRound) {
    const myCardId = (isP1 ? lastRound.player1CardId : lastRound.player2CardId).toString();
    const oppCardId = (isP1 ? lastRound.player2CardId : lastRound.player1CardId).toString();
    const myCard = cardMap.get(myCardId);
    const oppCard = cardMap.get(oppCardId);
    if (myCard && oppCard) {
      const winRawCard =
        lastRound.winner === role ? myCard : lastRound.winner !== "draw" ? oppCard : null;
      const loseRawCard =
        lastRound.winner === role ? oppCard : lastRound.winner !== "draw" ? myCard : null;
      const winnerVideoUrl = winRawCard
        ? winRawCard.winVideoUrls?.[0] ||
          winRawCard.winVideoUrl ||
          loseRawCard?.loseVideoUrls?.[0] ||
          loseRawCard?.loseVideoUrl ||
          null
        : null;
      const p1HpMap = match.player1CardHp ?? {};
      const p2HpMap = match.player2CardHp ?? {};
      latestRoundResult = {
        roundNumber: lastRound.roundNumber,
        attribute: lastRound.attribute,
        playerValue: isP1 ? lastRound.player1Value : lastRound.player2Value,
        opponentValue: isP1 ? lastRound.player2Value : lastRound.player1Value,
        damage: lastRound.damage,
        destroyedCardName: lastRound.destroyedCardName,
        winner:
          lastRound.winner === "draw"
            ? "draw"
            : lastRound.winner === role
            ? "player"
            : "opponent",
        narrative: lastRound.narrative,
        playerCard: myCard,
        opponentCard: oppCard,
        playerType: isP1 ? lastRound.player1Type : lastRound.player2Type,
        opponentType: isP1 ? lastRound.player2Type : lastRound.player1Type,
        playerAbilityUsed: isP1
          ? lastRound.player1AbilityUsed
          : lastRound.player2AbilityUsed,
        opponentAbilityUsed: isP1
          ? lastRound.player2AbilityUsed
          : lastRound.player1AbilityUsed,
        specialDamage: lastRound.specialDamage ?? 0,
        playerSpecialUsed: isP1
          ? lastRound.player1SpecialUsed ?? null
          : lastRound.player2SpecialUsed ?? null,
        opponentSpecialUsed: isP1
          ? lastRound.player2SpecialUsed ?? null
          : lastRound.player1SpecialUsed ?? null,
        playerSpecialCrit: isP1
          ? Boolean(lastRound.player1SpecialCrit)
          : Boolean(lastRound.player2SpecialCrit),
        opponentSpecialCrit: isP1
          ? Boolean(lastRound.player2SpecialCrit)
          : Boolean(lastRound.player1SpecialCrit),
        typeAdvantage:
          lastRound.typeAdvantage === "none" || !lastRound.typeAdvantage
            ? "none"
            : lastRound.typeAdvantage === role
            ? "player"
            : "opponent",
        debuffAppliedTo: !lastRound.debuffAppliedTo
          ? null
          : lastRound.debuffAppliedTo === role
          ? "player"
          : "opponent",
        modifier: lastRound.modifier ?? "normal",
        winnerVideoUrl,
        playerHpAfter: (isP1 ? p1HpMap[myCardId] : p2HpMap[myCardId]) ?? 0,
        opponentHpAfter: (isP1 ? p2HpMap[oppCardId] : p1HpMap[oppCardId]) ?? 0,
      };
    }
  }

  return {
    id: match._id.toString(),
    mode: match.mode,
    isPrivate: match.isPrivate,
    roomCode: match.roomCode ?? null,
    status: match.status,
    version: match.version,
    role,
    isMyTurn,
    turnPhase: match.turnPhase,
    turnDeadline: match.turnDeadline ? match.turnDeadline.toISOString() : null,
    pendingAttribute:
      match.turnPhase === "pick_counter" && match.pendingLeadMove
        ? match.pendingLeadMove.attribute
        : null,
    currentRound: match.currentRound,
    currentRoundModifier: match.currentRoundModifier ?? "normal",
    maxRounds: match.maxRounds,
    playerScore: isP1 ? match.player1Score : match.player2Score,
    opponentScore: isP1 ? match.player2Score : match.player1Score,
    playerName: isP1 ? match.player1Name : match.player2Name || "You",
    playerAvatarUrl: isP1 ? match.player1AvatarUrl : match.player2AvatarUrl,
    opponentName: isP1 ? match.player2Name || "Waiting..." : match.player1Name,
    opponentAvatarUrl: isP1 ? match.player2AvatarUrl : match.player1AvatarUrl,
    playerDeck: myDeck,
    opponentDeck: oppDeck,
    playerCardHp: isP1 ? match.player1CardHp : match.player2CardHp,
    opponentCardHp: isP1 ? match.player2CardHp : match.player1CardHp,
    playerCooldowns: isP1 ? match.player1Cooldowns : match.player2Cooldowns,
    playerAbilityCooldowns: isP1
      ? match.player1AbilityCooldowns
      : match.player2AbilityCooldowns,
    playerPower: isP1 ? match.player1Power ?? 0 : match.player2Power ?? 0,
    opponentPower: isP1 ? match.player2Power ?? 0 : match.player1Power ?? 0,
    playerSpecialCooldowns: isP1
      ? match.player1SpecialCooldowns ?? {}
      : match.player2SpecialCooldowns ?? {},
    playerDebuffUntilRound: isP1
      ? match.player1DebuffUntilRound
      : match.player2DebuffUntilRound,
    opponentDebuffUntilRound: isP1
      ? match.player2DebuffUntilRound
      : match.player1DebuffUntilRound,
    playerDoubleDownUsed: isP1
      ? Boolean(match.player1DoubleDownUsed)
      : Boolean(match.player2DoubleDownUsed),
    usedAttributes: match.usedAttributes,
    narrativeLog: match.narrativeLog,
    winner:
      !match.winner
        ? undefined
        : match.winner === "draw"
        ? "draw"
        : match.winner === role
        ? "player"
        : "opponent",
    forfeitedBy: !match.forfeitedBy
      ? undefined
      : match.forfeitedBy === role
      ? "player"
      : "opponent",
    rewardCoins: isP1 ? match.player1RewardCoins : match.player2RewardCoins,
    rewardExp: isP1 ? match.player1RewardExp : match.player2RewardExp,
    playerSynergies: isP1 ? match.player1Synergies ?? [] : match.player2Synergies ?? [],
    latestRoundResult,
    opponentJoined: Boolean(match.player2Id && otherRole),
  };
}

async function buildDeckSynergyAndHp(deck: ICard[], baseHpMap: Record<string, number>) {
  const progCfg = await getProgressionConfig();
  const syn = evaluateDeckSynergies(
    deck.map((c) => ({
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
  const hpMap = { ...baseHpMap };
  for (const c of deck) {
    const cid = c._id.toString();
    hpMap[cid] = (hpMap[cid] ?? 6) + (syn.perCardBonuses[cid]?.hp ?? 0);
  }
  return { hpMap, activeSynergies: syn.activeSynergies, perCardBonuses: syn.perCardBonuses };
}

async function deductPvpStake(
  userId: string,
  userExp: number,
  stakeCoins: number,
  label: string
): Promise<{ stakeAmount: number; stakePayout: number }> {
  if (!stakeCoins || stakeCoins <= 0) return { stakeAmount: 0, stakePayout: 0 };
  const progCfg = await getProgressionConfig();
  const level = Math.max(1, Math.floor((userExp ?? 100) / (progCfg.expPerLevel || 100)));
  let tier;
  try {
    tier = resolveStakeTier(stakeCoins, level);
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
  await EconomyTransactionModel.create({
    userId,
    type: "battle_reward",
    amount: -tier.amount,
    balanceAfter: stakedUser.coins,
    description: `PvP Stake (${tier.label}) — ${label}`,
    referenceId: label,
  });
  return { stakeAmount: tier.amount, stakePayout: tier.payout };
}

router.post(
  "/quick-match",
  requireAuth,
  validateBody(createOrQueueSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const userId = req.auth!.userId;
      const { mode, playerCardIds, stakeCoins = 0 } = req.body as z.infer<typeof createOrQueueSchema>;

      const user = await UserModel.findById(userId);
      if (!user) throw new AppError("User not found", 404);

      const { stakeAmount, stakePayout } = await deductPvpStake(
        userId,
        user.exp,
        stakeCoins,
        `PvP (${mode})`
      );

      const deck = await resolvePlayerDeck(userId, mode, playerCardIds);
      const { hpMap, activeSynergies, perCardBonuses } = await buildDeckSynergyAndHp(
        deck,
        buildHpMap(deck)
      );

      // Cancel any stale waiting quick-match created by this same user
      await PvpMatchModel.updateMany(
        { player1Id: userId, status: "waiting", isPrivate: false },
        { $set: { status: "cancelled" } }
      );

      const staleCutoff = new Date(Date.now() - QUEUE_STALE_MS);
      const matched = await PvpMatchModel.findOneAndUpdate(
        {
          status: "waiting",
          isPrivate: false,
          mode,
          player1Id: { $ne: user._id },
          updatedAt: { $gte: staleCutoff },
        },
        {
          $set: {
            player2Id: user._id,
            player2Name: user.username,
            player2AvatarUrl: "",
            player2DeckCardIds: deck.map((c) => c._id),
            player2CardHp: hpMap,
            player2Synergies: activeSynergies,
            player2SynergyBonuses: perCardBonuses,
            player2StakeCoins: stakeAmount,
            player2StakePayout: stakePayout,
            status: "active",
            turnDeadline: new Date(Date.now() + TURN_TIMEOUT_MS),
          },
          $push: {
            narrativeLog: `${user.username} joined the arena! Match begins.`,
          },
          $inc: { version: 1 },
        },
        { sort: { createdAt: 1 }, new: true }
      );

      if (matched) {
        res.json({ match: await formatPvpMatchForUser(matched, userId) });
        return;
      }

      const created = await PvpMatchModel.create({
        isPrivate: false,
        mode,
        status: "waiting",
        player1Id: user._id,
        player1Name: user.username,
        player1AvatarUrl: "",
        player1DeckCardIds: deck.map((c) => c._id),
        player1CardHp: hpMap,
        player1Synergies: activeSynergies,
        player1SynergyBonuses: perCardBonuses,
        player1StakeCoins: stakeAmount,
        player1StakePayout: stakePayout,
        maxRounds: getMaxRounds(mode),
        turnOwner: "player1",
        turnPhase: "pick_lead",
        narrativeLog: [`${user.username} entered the Quick Match queue...`],
      });

      res.status(201).json({ match: await formatPvpMatchForUser(created, userId) });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/room/create",
  requireAuth,
  validateBody(createOrQueueSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const userId = req.auth!.userId;
      const { mode, playerCardIds, stakeCoins = 0 } = req.body as z.infer<typeof createOrQueueSchema>;

      const user = await UserModel.findById(userId);
      if (!user) throw new AppError("User not found", 404);

      const { stakeAmount, stakePayout } = await deductPvpStake(
        userId,
        user.exp,
        stakeCoins,
        `PvP (${mode})`
      );

      const deck = await resolvePlayerDeck(userId, mode, playerCardIds);
      const { hpMap, activeSynergies, perCardBonuses } = await buildDeckSynergyAndHp(
        deck,
        buildHpMap(deck)
      );

      let roomCode = generateRoomCode();
      for (let attempt = 0; attempt < 5; attempt++) {
        const exists = await PvpMatchModel.exists({ roomCode, status: "waiting" });
        if (!exists) break;
        roomCode = generateRoomCode();
      }

      const created = await PvpMatchModel.create({
        roomCode,
        isPrivate: true,
        mode,
        status: "waiting",
        player1Id: user._id,
        player1Name: user.username,
        player1AvatarUrl: "",
        player1DeckCardIds: deck.map((c) => c._id),
        player1CardHp: hpMap,
        player1Synergies: activeSynergies,
        player1SynergyBonuses: perCardBonuses,
        player1StakeCoins: stakeAmount,
        player1StakePayout: stakePayout,
        maxRounds: getMaxRounds(mode),
        turnOwner: "player1",
        turnPhase: "pick_lead",
        narrativeLog: [`Private room ${roomCode} created by ${user.username}.`],
      });

      res.status(201).json({ match: await formatPvpMatchForUser(created, userId) });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/room/join",
  requireAuth,
  validateBody(joinRoomSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const userId = req.auth!.userId;
      const { roomCode, playerCardIds, stakeCoins = 0 } = req.body as z.infer<typeof joinRoomSchema>;
      const normalizedCode = roomCode.toUpperCase();

      const user = await UserModel.findById(userId);
      if (!user) throw new AppError("User not found", 404);

      const { stakeAmount, stakePayout } = await deductPvpStake(
        userId,
        user.exp,
        stakeCoins,
        `Join Room ${normalizedCode}`
      );

      const existing = await PvpMatchModel.findOne({
        roomCode: normalizedCode,
        status: "waiting",
      });
      if (!existing) {
        throw new AppError("Room not found or already started", 404);
      }
      if (existing.player1Id.toString() === userId) {
        throw new AppError("You cannot join your own room", 400);
      }

      const deck = await resolvePlayerDeck(userId, existing.mode, playerCardIds);
      const { hpMap, activeSynergies, perCardBonuses } = await buildDeckSynergyAndHp(
        deck,
        buildHpMap(deck)
      );

      const joined = await PvpMatchModel.findOneAndUpdate(
        { _id: existing._id, status: "waiting" },
        {
          $set: {
            player2Id: user._id,
            player2Name: user.username,
            player2AvatarUrl: "",
            player2DeckCardIds: deck.map((c) => c._id),
            player2CardHp: hpMap,
            player2Synergies: activeSynergies,
            player2SynergyBonuses: perCardBonuses,
            player2StakeCoins: stakeAmount,
            player2StakePayout: stakePayout,
            status: "active",
            turnDeadline: new Date(Date.now() + TURN_TIMEOUT_MS),
          },
          $push: {
            narrativeLog: `${user.username} joined room ${normalizedCode}! Match begins.`,
          },
          $inc: { version: 1 },
        },
        { new: true }
      );

      if (!joined) {
        throw new AppError("Room was already claimed by another player", 409);
      }

      res.json({ match: await formatPvpMatchForUser(joined, userId) });
    } catch (err) {
      next(err);
    }
  }
);

router.get("/active", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const staleCutoff = new Date(Date.now() - QUEUE_STALE_MS);
    await PvpMatchModel.updateMany(
      {
        status: "waiting",
        isPrivate: false,
        updatedAt: { $lt: staleCutoff },
      },
      { $set: { status: "cancelled" } }
    );

    const activeMatch = await PvpMatchModel.findOne({
      $or: [{ player1Id: userId }, { player2Id: userId }],
      status: { $in: ["waiting", "active"] },
    }).sort({ updatedAt: -1 });

    if (!activeMatch) {
      res.json({ match: null });
      return;
    }

    const checked = await checkAndApplyTimeout(activeMatch);
    if (checked.status !== "waiting" && checked.status !== "active") {
      res.json({ match: null });
      return;
    }
    res.json({ match: await formatPvpMatchForUser(checked, userId) });
  } catch (err) {
    next(err);
  }
});

router.get("/:id", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const match = await PvpMatchModel.findById(req.params.id);
    if (!match) throw new AppError("Match not found", 404);

    const isParticipant =
      match.player1Id.toString() === userId ||
      match.player2Id?.toString() === userId;
    if (!isParticipant) throw new AppError("Forbidden", 403);

    const checked = await checkAndApplyTimeout(match);
    const formatted = await formatPvpMatchForUser(checked, userId);

    if (checked.status === "completed") {
      const user = await UserModel.findById(userId);
      res.json({
        match: formatted,
        user: user ? sanitizeUser(user) : undefined,
      });
      return;
    }

    res.json({ match: formatted });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/:id/play",
  requireAuth,
  validateBody(playMoveSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const userId = req.auth!.userId;
      const {
        cardId,
        attribute: requestedAttribute,
        useAbility = false,
        activateSpecial = false,
        doubleDown = false,
        idempotencyKey,
      } = req.body as z.infer<typeof playMoveSchema>;

      const rawMatch = await PvpMatchModel.findById(req.params.id);
      if (!rawMatch) throw new AppError("Match not found", 404);

      if (idempotencyKey && rawMatch.processedMoveKeys?.includes(`${userId}:${idempotencyKey}`)) {
        const checked = await checkAndApplyTimeout(rawMatch);
        res.json({ match: await formatPvpMatchForUser(checked, userId) });
        return;
      }

      const isP1 = rawMatch.player1Id.toString() === userId;
      const isP2 = rawMatch.player2Id?.toString() === userId;
      if (!isP1 && !isP2) throw new AppError("Forbidden", 403);
      const callerRole: PvpPlayerRole = isP1 ? "player1" : "player2";

      const match = await checkAndApplyTimeout(rawMatch);
      if (match.status !== "active") {
        throw new AppError("Match is already completed", 400);
      }

      const activeMover = getActiveMover(match);
      if (activeMover !== callerRole) {
        throw new AppError("It is not your turn yet", 400);
      }
      const callerDoubleDownUsed = isP1
        ? match.player1DoubleDownUsed
        : match.player2DoubleDownUsed;
      if (doubleDown && callerDoubleDownUsed) {
        throw new AppError("Double Down can only be used once per match", 400);
      }

      const callerDeckIds = isP1 ? match.player1DeckCardIds : match.player2DeckCardIds;
      const callerHp = { ...(isP1 ? match.player1CardHp : match.player2CardHp) };
      const callerCooldowns = { ...(isP1 ? match.player1Cooldowns : match.player2Cooldowns) };

      if (!callerDeckIds.some((id) => id.toString() === cardId)) {
        throw new AppError("Selected card is not in your deck", 400);
      }
      if ((callerHp[cardId] ?? 0) <= 0) {
        throw new AppError("This card is already destroyed (0 HP)", 400);
      }

      const aliveIds = callerDeckIds
        .map((id) => id.toString())
        .filter((id) => (callerHp[id] ?? 0) > 0);
      const readyIds = aliveIds.filter(
        (id) => (callerCooldowns[id] ?? 0) < match.currentRound
      );
      if (readyIds.length > 0 && (callerCooldowns[cardId] ?? 0) >= match.currentRound) {
        throw new AppError(
          `Card is on cooldown until Round ${callerCooldowns[cardId] + 1}`,
          400
        );
      }

      if (match.turnPhase === "pick_lead") {
        if (!requestedAttribute) {
          throw new AppError("Attribute is required to lead a round", 400);
        }
        if (match.usedAttributes.includes(requestedAttribute)) {
          throw new AppError(
            `${requestedAttribute.toUpperCase()} was already used in this cycle`,
            400
          );
        }
        if (activateSpecial) {
          const [leadCard, progCfg] = await Promise.all([
            CardModel.findById(cardId),
            getProgressionConfig(),
          ]);
          const callerPower = isP1 ? match.player1Power ?? 0 : match.player2Power ?? 0;
          const callerHp = (isP1 ? match.player1CardHp?.[cardId] : match.player2CardHp?.[cardId]) ?? 1;
          const callerSpecCd = (isP1 ? match.player1SpecialCooldowns?.[cardId] : match.player2SpecialCooldowns?.[cardId]) ?? 0;
          const check = resolveSpecialAbility({
            ability: leadCard?.specialAbility,
            globalCfg: progCfg.specialAbilities ?? DEFAULT_SPECIAL_ABILITIES_CONFIG,
            currentPower: callerPower,
            casterHp: callerHp,
            currentRound: match.currentRound,
            cooldownUntilRound: callerSpecCd,
          });
          if (!check.activated) {
            throw new AppError(check.reason ?? "Special power is not ready", 400);
          }
        }

        const updated = await PvpMatchModel.findOneAndUpdate(
          { _id: match._id, status: "active", version: match.version },
          {
            $set: {
              turnPhase: "pick_counter",
              pendingLeadMove: {
                player: callerRole,
                cardId,
                attribute: requestedAttribute,
                useAbility,
                activateSpecial,
                doubleDown,
              },
              ...(isP1 && doubleDown ? { player1DoubleDownUsed: true } : {}),
              ...(!isP1 && doubleDown ? { player2DoubleDownUsed: true } : {}),
              turnDeadline: new Date(Date.now() + TURN_TIMEOUT_MS),
            },
            ...(idempotencyKey
              ? { $push: { processedMoveKeys: `${userId}:${idempotencyKey}` } }
              : {}),
            $inc: { version: 1 },
          },
          { new: true }
        );
        if (!updated) throw new AppError("Match state conflict, please retry", 409);

        res.json({ match: await formatPvpMatchForUser(updated, userId) });
        return;
      }

      // Phase: pick_counter — resolve the round!
      const lead = match.pendingLeadMove;
      if (!lead) throw new AppError("Missing lead move", 400);

      const p1CardId = lead.player === "player1" ? lead.cardId : cardId;
      const p2CardId = lead.player === "player2" ? lead.cardId : cardId;
      const p1UseAbility = lead.player === "player1" ? lead.useAbility : useAbility;
      const p2UseAbility = lead.player === "player2" ? lead.useAbility : useAbility;
      const p1ActivateSpecial = lead.player === "player1" ? Boolean(lead.activateSpecial) : activateSpecial;
      const p2ActivateSpecial = lead.player === "player2" ? Boolean(lead.activateSpecial) : activateSpecial;
      const effectiveAttribute = lead.attribute;

      const [p1Card, p2Card, p1Inv, p2Inv, progCfg] = await Promise.all([
        CardModel.findById(p1CardId),
        CardModel.findById(p2CardId),
        InventoryModel.findOne({ userId: match.player1Id, cardId: p1CardId, quantity: { $gt: 0 } }),
        InventoryModel.findOne({ userId: match.player2Id, cardId: p2CardId, quantity: { $gt: 0 } }),
        getProgressionConfig(),
      ]);
      if (!p1Card || !p2Card) throw new AppError("Card not found", 404);

      const p1StarBonus = getCardUpgradeBonuses(p1Inv?.stars ?? 1, p1Inv?.cardLevel ?? 1).statBonus;
      const p2StarBonus = getCardUpgradeBonuses(p2Inv?.stars ?? 1, p2Inv?.cardLevel ?? 1).statBonus;
      const p1SynBonus = getCardAttributeSynergyBonus(
        match.player1SynergyBonuses as any,
        p1CardId,
        effectiveAttribute
      );
      const p2SynBonus = getCardAttributeSynergyBonus(
        match.player2SynergyBonuses as any,
        p2CardId,
        effectiveAttribute
      );
      const p1Cap = getRarityStatCap(p1Card.rarity);
      const p2Cap = getRarityStatCap(p2Card.rarity);
      const p1Upgraded = Math.max(
        p1Card.attributes[effectiveAttribute],
        Math.min(p1Cap, p1Card.attributes[effectiveAttribute] + p1StarBonus)
      );
      const p2Upgraded = Math.max(
        p2Card.attributes[effectiveAttribute],
        Math.min(p2Cap, p2Card.attributes[effectiveAttribute] + p2StarBonus)
      );
      const p1Base = Math.max(1, Math.min(99, p1Upgraded + p1SynBonus - (match.player1StatDisruption ?? 0)));
      const p2Base = Math.max(1, Math.min(99, p2Upgraded + p2SynBonus - (match.player2StatDisruption ?? 0)));

      const p1Type: CardType = p1Card.cardType ?? "UNCLASSIFIED";
      const p2Type: CardType = p2Card.cardType ?? "UNCLASSIFIED";

      const p1AbilityCooldowns = { ...(match.player1AbilityCooldowns ?? {}) };
      const p2AbilityCooldowns = { ...(match.player2AbilityCooldowns ?? {}) };

      const clash = resolveTypeClash({
        playerType: p1Type,
        aiType: p2Type,
        playerBaseStat: p1Base,
        aiBaseStat: p2Base,
        playerDebuffedPct:
          (match.player1DebuffUntilRound ?? 0) >= match.currentRound
            ? TYPE_ABILITY_CONFIG.typeAdvantageDebuffPct
            : 0,
        aiDebuffedPct:
          (match.player2DebuffUntilRound ?? 0) >= match.currentRound
            ? TYPE_ABILITY_CONFIG.typeAdvantageDebuffPct
            : 0,
        playerUseAbility: p1UseAbility,
        aiUseAbility: p2UseAbility,
        playerAbilityOnCooldown: (p1AbilityCooldowns[p1CardId] ?? 0) >= match.currentRound,
        aiAbilityOnCooldown: (p2AbilityCooldowns[p2CardId] ?? 0) >= match.currentRound,
      });

      if (clash.playerAbilityUsed) {
        p1AbilityCooldowns[p1CardId] =
          match.currentRound + TYPE_ABILITY_CONFIG.abilityCooldownRounds;
      }
      if (clash.aiAbilityUsed) {
        p2AbilityCooldowns[p2CardId] =
          match.currentRound + TYPE_ABILITY_CONFIG.abilityCooldownRounds;
      }

      const activeModifier: RoundModifier = match.currentRoundModifier ?? "normal";
      let roundWinner: "player1" | "player2" | "draw" =
        clash.winner === "player" ? "player1" : clash.winner === "ai" ? "player2" : "draw";
      if (activeModifier === "reverse") {
        if (roundWinner === "player1") roundWinner = "player2";
        else if (roundWinner === "player2") roundWinner = "player1";
        else if (p1Card.overall < p2Card.overall) roundWinner = "player1";
        else if (p2Card.overall < p1Card.overall) roundWinner = "player2";
      } else if (roundWinner === "draw") {
        if (p1Card.overall > p2Card.overall) roundWinner = "player1";
        else if (p2Card.overall > p1Card.overall) roundWinner = "player2";
      }

      const specialGlobalCfg = progCfg.specialAbilities ?? DEFAULT_SPECIAL_ABILITIES_CONFIG;
      const p1SpecialCooldowns = { ...(match.player1SpecialCooldowns ?? {}) };
      const p2SpecialCooldowns = { ...(match.player2SpecialCooldowns ?? {}) };
      const p1Hp = { ...(match.player1CardHp ?? {}) };
      const p2Hp = { ...(match.player2CardHp ?? {}) };

      const p1SpecialResult = p1ActivateSpecial
        ? resolveSpecialAbility({
            ability: p1Card.specialAbility,
            globalCfg: specialGlobalCfg,
            currentPower: match.player1Power ?? 0,
            casterHp: p1Hp[p1CardId] ?? 1,
            currentRound: match.currentRound,
            cooldownUntilRound: p1SpecialCooldowns[p1CardId] ?? 0,
          })
        : null;
      const p2SpecialResult = p2ActivateSpecial
        ? resolveSpecialAbility({
            ability: p2Card.specialAbility,
            globalCfg: specialGlobalCfg,
            currentPower: match.player2Power ?? 0,
            casterHp: p2Hp[p2CardId] ?? 1,
            currentRound: match.currentRound,
            cooldownUntilRound: p2SpecialCooldowns[p2CardId] ?? 0,
          })
        : null;

      if (!isP1 && p2ActivateSpecial && p2SpecialResult && !p2SpecialResult.activated) {
        throw new AppError(p2SpecialResult.reason ?? "Special power is not ready", 400);
      }
      if (isP1 && p1ActivateSpecial && p1SpecialResult && !p1SpecialResult.activated) {
        throw new AppError(p1SpecialResult.reason ?? "Special power is not ready", 400);
      }
      if (p1SpecialResult?.activated) {
        p1SpecialCooldowns[p1CardId] = p1SpecialResult.nextCooldownUntilRound;
      }
      if (p2SpecialResult?.activated) {
        p2SpecialCooldowns[p2CardId] = p2SpecialResult.nextCooldownUntilRound;
      }

      const finalP1Val = clash.playerFinalStat;
      const finalP2Val = clash.aiFinalStat;
      const diff = Math.abs(finalP1Val - finalP2Val);
      const rawDamage = roundWinner === "draw" ? 0 : computeStrikeDamage(diff);
      const applyShieldedPvp = (dmg: number, defenderType: CardType, bypassPct: number) => {
        const reduced = applyTypeDamageReduction(dmg, defenderType);
        if (bypassPct <= 0 || reduced >= dmg) return reduced;
        return Math.round(reduced + ((dmg - reduced) * bypassPct) / 100);
      };
      const baseDamage =
        roundWinner === "player1"
          ? applyShieldedPvp(rawDamage, p2Type, p1SpecialResult?.activated ? p1SpecialResult.shieldBypassPct : 0)
          : roundWinner === "player2"
          ? applyShieldedPvp(rawDamage, p1Type, p2SpecialResult?.activated ? p2SpecialResult.shieldBypassPct : 0)
          : 0;
      const roundDoubleDown = Boolean(lead.doubleDown || doubleDown);
      const damage =
        (activeModifier === "double_damage" ? baseDamage * 2 : baseDamage) *
        (roundDoubleDown ? 2 : 1);

      const p1SpecialDmg = p1SpecialResult?.activated ? p1SpecialResult.bonusDamage : 0;
      const p2SpecialDmg = p2SpecialResult?.activated ? p2SpecialResult.bonusDamage : 0;
      const nextP1StatDisruption = p2SpecialResult?.activated ? p2SpecialResult.statDisruption : 0;
      const nextP2StatDisruption = p1SpecialResult?.activated ? p1SpecialResult.statDisruption : 0;

      const nextP1Power = clampPower(
        (p1SpecialResult?.activated ? 0 : match.player1Power ?? 0) +
          computePowerCharge(
            roundWinner === "player1" ? "win" : roundWinner === "player2" ? "loss" : "draw",
            diff,
            specialGlobalCfg
          )
      );
      const nextP2Power = clampPower(
        (p2SpecialResult?.activated ? 0 : match.player2Power ?? 0) +
          computePowerCharge(
            roundWinner === "player2" ? "win" : roundWinner === "player1" ? "loss" : "draw",
            diff,
            specialGlobalCfg
          )
      );

      let destroyedCardName: string | undefined;
      if (roundWinner === "player1") {
        const nextHp = Math.max(0, (p2Hp[p2CardId] ?? 0) - damage);
        p2Hp[p2CardId] = nextHp;
        if (nextHp === 0) destroyedCardName = p2Card.name;
      } else if (roundWinner === "player2") {
        const nextHp = Math.max(0, (p1Hp[p1CardId] ?? 0) - damage);
        p1Hp[p1CardId] = nextHp;
        if (nextHp === 0) destroyedCardName = p1Card.name;
      }
      if (p1SpecialDmg > 0) {
        const nextHp = Math.max(0, (p2Hp[p2CardId] ?? 0) - p1SpecialDmg);
        p2Hp[p2CardId] = nextHp;
        if (nextHp === 0 && !destroyedCardName) destroyedCardName = p2Card.name;
      }
      if (p2SpecialDmg > 0) {
        const nextHp = Math.max(0, (p1Hp[p1CardId] ?? 0) - p2SpecialDmg);
        p1Hp[p1CardId] = nextHp;
        if (nextHp === 0 && !destroyedCardName) destroyedCardName = p1Card.name;
      }

      const p1Cooldowns = { ...(match.player1Cooldowns ?? {}) };
      const p2Cooldowns = { ...(match.player2Cooldowns ?? {}) };
      p1Cooldowns[p1CardId] = match.currentRound + 2;
      p2Cooldowns[p2CardId] = match.currentRound + 2;

      const nextUsedRaw = match.usedAttributes.includes(effectiveAttribute)
        ? match.usedAttributes
        : [...match.usedAttributes, effectiveAttribute];
      const nextUsedAttrs = nextUsedRaw.length >= 6 ? [] : nextUsedRaw;

      const newP1Score = match.player1Score + (roundWinner === "player1" ? 1 : 0);
      const newP2Score = match.player2Score + (roundWinner === "player2" ? 1 : 0);

      const anyP1Alive = Object.values(p1Hp).some((hp) => hp > 0);
      const anyP2Alive = Object.values(p2Hp).some((hp) => hp > 0);
      const isComplete = !anyP1Alive || !anyP2Alive || match.currentRound >= match.maxRounds;

      let matchWinner: "player1" | "player2" | "draw" | undefined;
      if (isComplete) {
        if (!anyP2Alive && anyP1Alive) matchWinner = "player1";
        else if (!anyP1Alive && anyP2Alive) matchWinner = "player2";
        else if (newP1Score > newP2Score) matchWinner = "player1";
        else if (newP2Score > newP1Score) matchWinner = "player2";
        else matchWinner = "draw";
      }

      const winnerLabel =
        roundWinner === "player1"
          ? match.player1Name
          : roundWinner === "player2"
          ? match.player2Name || "Player 2"
          : null;
      const narrative = winnerLabel
        ? `Round ${match.currentRound} (${effectiveAttribute.toUpperCase()}): ${p1Card.name} (${finalP1Val}) vs ${p2Card.name} (${finalP2Val}) — ${winnerLabel} strikes for ${damage} DMG${destroyedCardName ? ` (${destroyedCardName} KO!)` : ""}.`
        : `Round ${match.currentRound} (${effectiveAttribute.toUpperCase()}): ${p1Card.name} vs ${p2Card.name} ended in a draw!`;

      const nextRound = isComplete ? match.currentRound : match.currentRound + 1;
      const nextRoundModifier: RoundModifier = isComplete
        ? "normal"
        : rollNextRoundModifier(nextRound);
      const nextTurnOwner: PvpPlayerRole =
        nextRound % 2 === 0 ? "player2" : "player1";

      const roundRecord = {
        roundNumber: match.currentRound,
        player1CardId: p1Card._id,
        player2CardId: p2Card._id,
        attribute: effectiveAttribute,
        player1Value: finalP1Val,
        player2Value: finalP2Val,
        damage,
        destroyedCardName,
        winner: roundWinner,
        narrative,
        player1Type: p1Type,
        player2Type: p2Type,
        player1AbilityUsed: clash.playerAbilityUsed,
        player2AbilityUsed: clash.aiAbilityUsed,
        specialDamage: p1SpecialDmg + p2SpecialDmg,
        player1SpecialUsed: p1SpecialResult?.activated ? p1SpecialResult.abilityName ?? null : null,
        player2SpecialUsed: p2SpecialResult?.activated ? p2SpecialResult.abilityName ?? null : null,
        player1SpecialCrit: Boolean(p1SpecialResult?.isCrit),
        player2SpecialCrit: Boolean(p2SpecialResult?.isCrit),
        typeAdvantage: clash.playerHasAdvantage
          ? ("player1" as const)
          : clash.aiHasAdvantage
          ? ("player2" as const)
          : ("none" as const),
        debuffAppliedTo: clash.applyDebuffToAi
          ? ("player2" as const)
          : clash.applyDebuffToPlayer
          ? ("player1" as const)
          : null,
        modifier: activeModifier,
        doubleDown: roundDoubleDown,
      };

      const updated = await PvpMatchModel.findOneAndUpdate(
        { _id: match._id, status: "active", version: match.version },
        {
          $push: {
            rounds: roundRecord,
            narrativeLog: narrative,
            ...(idempotencyKey ? { processedMoveKeys: `${userId}:${idempotencyKey}` } : {}),
          },
          $set: {
            player1CardHp: p1Hp,
            player2CardHp: p2Hp,
            player1Cooldowns: p1Cooldowns,
            player2Cooldowns: p2Cooldowns,
            player1AbilityCooldowns: p1AbilityCooldowns,
            player2AbilityCooldowns: p2AbilityCooldowns,
            player1Power: nextP1Power,
            player2Power: nextP2Power,
            player1SpecialCooldowns: p1SpecialCooldowns,
            player2SpecialCooldowns: p2SpecialCooldowns,
            player1StatDisruption: nextP1StatDisruption,
            player2StatDisruption: nextP2StatDisruption,
            player1DebuffUntilRound: clash.applyDebuffToPlayer
              ? match.currentRound + TYPE_ABILITY_CONFIG.typeAdvantageDebuffRounds
              : match.player1DebuffUntilRound ?? 0,
            player2DebuffUntilRound: clash.applyDebuffToAi
              ? match.currentRound + TYPE_ABILITY_CONFIG.typeAdvantageDebuffRounds
              : match.player2DebuffUntilRound ?? 0,
            ...(!isP1 && doubleDown ? { player2DoubleDownUsed: true } : {}),
            ...(isP1 && doubleDown ? { player1DoubleDownUsed: true } : {}),
            usedAttributes: nextUsedAttrs,
            turnOwner: nextTurnOwner,
            turnPhase: "pick_lead",
            pendingLeadMove: null,
            turnDeadline: isComplete ? null : new Date(Date.now() + TURN_TIMEOUT_MS),
            currentRound: nextRound,
            currentRoundModifier: nextRoundModifier,
            player1Score: newP1Score,
            player2Score: newP2Score,
            status: isComplete ? "completed" : "active",
            winner: matchWinner,
          },
          $inc: { version: 1 },
        },
        { new: true }
      );

      if (!updated) throw new AppError("Match state conflict, please retry", 409);

      let finalMatch: IPvpMatch = updated;
      let finalUser;
      if (isComplete) {
        const rewarded = await awardPvpMatchRewards(updated._id.toString());
        if (rewarded) finalMatch = rewarded;
        const u = await UserModel.findById(userId);
        if (u) finalUser = sanitizeUser(u);
      }

      res.json({
        match: await formatPvpMatchForUser(finalMatch, userId),
        user: finalUser,
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post("/:id/cancel", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const match = await PvpMatchModel.findById(req.params.id);
    if (!match) throw new AppError("Match not found", 404);

    const isP1 = match.player1Id.toString() === userId;
    const isP2 = match.player2Id?.toString() === userId;
    if (!isP1 && !isP2) throw new AppError("Forbidden", 403);

    if (match.status === "waiting" && isP1) {
      match.status = "cancelled";
      match.version += 1;
      await match.save();
      let refundedUser = null;
      if ((match.player1StakeCoins ?? 0) > 0) {
        refundedUser = await UserModel.findByIdAndUpdate(
          userId,
          { $inc: { coins: match.player1StakeCoins } },
          { new: true }
        );
      }
      res.json({
        match: await formatPvpMatchForUser(match, userId),
        user: refundedUser ? sanitizeUser(refundedUser) : undefined,
      });
      return;
    }

    if (match.status === "active") {
      const callerRole: PvpPlayerRole = isP1 ? "player1" : "player2";
      const winnerRole: PvpPlayerRole = isP1 ? "player2" : "player1";
      const callerName = isP1 ? match.player1Name : match.player2Name || "Opponent";

      const updated = await PvpMatchModel.findOneAndUpdate(
        { _id: match._id, status: "active" },
        {
          $set: {
            status: "completed",
            winner: winnerRole,
            forfeitedBy: callerRole,
            pendingLeadMove: null,
            turnDeadline: null,
          },
          $push: {
            narrativeLog: `${callerName} forfeited the match.`,
          },
          $inc: { version: 1 },
        },
        { new: true }
      );

      let finalMatch: IPvpMatch = updated ?? match;
      const rewarded = await awardPvpMatchRewards(finalMatch._id.toString());
      if (rewarded) finalMatch = rewarded;

      const u = await UserModel.findById(userId);
      res.json({
        match: await formatPvpMatchForUser(finalMatch, userId),
        user: u ? sanitizeUser(u) : undefined,
      });
      return;
    }

    res.json({ match: await formatPvpMatchForUser(match, userId) });
  } catch (err) {
    next(err);
  }
});

export { router as pvpRouter };
