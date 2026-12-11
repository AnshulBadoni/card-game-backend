import mongoose from "mongoose";
import { env } from "../../config/env.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { sanitizeUser, UserModel } from "../users/user.model.js";
import { getProgressionConfig, grantExpWithLevelRewards } from "../progression/progression.service.js";
import {
  ContractDifficulty,
  IObjectiveTemplate,
  ObjectiveEventType,
  ObjectiveTemplateModel,
} from "./objectiveTemplate.model.js";
import {
  IContractAssignment,
  IPlayerDailyContract,
  PlayerDailyContractModel,
} from "./playerDailyContract.model.js";

const RARITY_RANK: Record<string, number> = {
  Common: 1,
  Rare: 2,
  Epic: 3,
  Legendary: 4,
};

export interface DailyProgressEvent {
  eventKey: string;
  type: ObjectiveEventType;
  cardId?: string;
  cardRarity?: string;
  battleMode?: string;
}

export function getDailyDateString(
  date: Date = new Date(),
  timeZone: string = env.dailyResetTimezone
): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const y = parts.find((p) => p.type === "year")?.value ?? "1970";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
}

export function getNextResetIso(
  now: Date = new Date(),
  timeZone: string = env.dailyResetTimezone
): string {
  const todayStr = getDailyDateString(now, timeZone);
  // Step forward in 15-minute increments or compute exact midnight transition
  // Using UTC offset for the configured timezone ensures accuracy for Asia/Kolkata (+05:30) and any IANA zone
  const probe = new Date(now.getTime() + 60_000);
  const [y, m, d] = todayStr.split("-").map(Number);
  // Approximate next midnight in UTC then refine by 1-minute steps around boundary
  let candidate = new Date(Date.UTC(y, m - 1, d + 1, 0, 0, 0));
  for (let i = 0; i < 48; i++) {
    const test = new Date(candidate.getTime() - 18 * 3600_000 + i * 1800_000);
    if (getDailyDateString(test, timeZone) !== todayStr && test > probe) {
      // Binary/minute refine backwards to exact minute of rollover
      let exact = test.getTime();
      while (
        exact > now.getTime() &&
        getDailyDateString(new Date(exact - 60_000), timeZone) !== todayStr
      ) {
        exact -= 60_000;
      }
      return new Date(exact).toISOString();
    }
  }
  return new Date(now.getTime() + 24 * 3600_000).toISOString();
}

function pickTemplateForDifficulty(
  pool: IObjectiveTemplate[],
  avoidTemplateIds: Set<string>
): IObjectiveTemplate {
  const fresh = pool.filter((t) => !avoidTemplateIds.has(t._id.toString()));
  const candidates = fresh.length > 0 ? fresh : pool;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function toContractSnapshot(tpl: IObjectiveTemplate) {
  return {
    templateId: tpl._id,
    type: tpl.type,
    difficulty: tpl.difficulty,
    title: tpl.title,
    description: tpl.description,
    target: tpl.target,
    progress: 0,
    reward: {
      gold: tpl.reward.gold,
      exp: tpl.reward.exp,
    },
    conditions: tpl.conditions
      ? {
          uniqueCards: tpl.conditions.uniqueCards,
          minRarity: tpl.conditions.minRarity,
          exactRarity: tpl.conditions.exactRarity,
          battleMode: tpl.conditions.battleMode,
          uniqueModes: tpl.conditions.uniqueModes,
        }
      : undefined,
    completed: false,
    claimed: false,
    completedAt: null,
    claimedAt: null,
    metadata: {
      trackedCardIds: [],
      trackedModes: [],
    },
  };
}

export function formatAssignment(doc: IPlayerDailyContract) {
  return {
    id: doc._id.toString(),
    date: doc.date,
    nextResetAt: getNextResetIso(),
    timezone: env.dailyResetTimezone,
    contracts: doc.contracts.map((c) => ({
      id: c._id.toString(),
      templateId: c.templateId.toString(),
      type: c.type,
      difficulty: c.difficulty,
      title: c.title,
      description: c.description,
      target: c.target,
      progress: c.progress,
      reward: c.reward,
      completed: c.completed,
      claimed: c.claimed,
      completedAt: c.completedAt,
      claimedAt: c.claimedAt,
    })),
    dailyBonus: {
      reward: doc.dailyBonus.reward,
      unlocked: doc.dailyBonus.unlocked,
      claimed: doc.dailyBonus.claimed,
      claimedAt: doc.dailyBonus.claimedAt,
    },
  };
}

export async function getOrAssignDailyContracts(
  userId: string,
  dateStr: string = getDailyDateString()
): Promise<IPlayerDailyContract> {
  const existing = await PlayerDailyContractModel.findOne({
    userId,
    date: dateStr,
  });
  if (existing) return existing;

  const previous = await PlayerDailyContractModel.findOne({
    userId,
    date: { $lt: dateStr },
  }).sort({ date: -1 });

  const avoidIds = new Set<string>(
    (previous?.contracts ?? []).map((c) => c.templateId.toString())
  );

  const difficulties: ContractDifficulty[] = ["easy", "medium", "hard"];
  const selectedTemplates: IObjectiveTemplate[] = [];

  for (const diff of difficulties) {
    const pool = await ObjectiveTemplateModel.find({
      difficulty: diff,
      active: true,
    });
    if (pool.length === 0) {
      throw new AppError(
        `Insufficient active objective templates for difficulty: ${diff}`,
        500
      );
    }
    selectedTemplates.push(pickTemplateForDifficulty(pool, avoidIds));
  }

  try {
    const created = await PlayerDailyContractModel.create({
      userId,
      date: dateStr,
      contracts: selectedTemplates.map(toContractSnapshot),
      dailyBonus: {
        reward: {
          gold: env.dailyBonusGold,
          exp: env.dailyBonusExp,
        },
        unlocked: false,
        claimed: false,
        claimedAt: null,
      },
      processedEventKeys: [],
    });
    return created;
  } catch (err: unknown) {
    const mongoErr = err as { code?: number };
    if (mongoErr?.code === 11000) {
      const raced = await PlayerDailyContractModel.findOne({
        userId,
        date: dateStr,
      });
      if (raced) return raced;
    }
    throw err;
  }
}

function applyEventToContract(
  contract: IContractAssignment,
  ev: DailyProgressEvent
): boolean {
  if (contract.completed) return false;
  if (contract.type !== ev.type) return false;

  const cond = contract.conditions;
  let incremented = false;

  switch (ev.type) {
    case "BATTLE_COMPLETED":
    case "BATTLE_WON":
    case "CARD_PURCHASED":
    case "CARD_SOLD":
    case "BATTLE_WON_WITHOUT_CARD_LOSS": {
      if (cond?.uniqueCards && ev.cardId) {
        if (!contract.metadata.trackedCardIds.includes(ev.cardId)) {
          contract.metadata.trackedCardIds.push(ev.cardId);
          contract.progress += 1;
          incremented = true;
        }
      } else {
        contract.progress += 1;
        incremented = true;
      }
      break;
    }
    case "CARD_PLAYED": {
      if (cond?.uniqueCards) {
        if (ev.cardId && !contract.metadata.trackedCardIds.includes(ev.cardId)) {
          contract.metadata.trackedCardIds.push(ev.cardId);
          contract.progress += 1;
          incremented = true;
        }
      } else {
        contract.progress += 1;
        incremented = true;
      }
      break;
    }
    case "BATTLE_WON_WITH_RARITY": {
      const minRank = cond?.minRarity ? RARITY_RANK[cond.minRarity] ?? 1 : 1;
      const cardRank = ev.cardRarity ? RARITY_RANK[ev.cardRarity] ?? 0 : 0;
      if (cardRank >= minRank) {
        if (cond?.uniqueCards) {
          if (
            ev.cardId &&
            !contract.metadata.trackedCardIds.includes(ev.cardId)
          ) {
            contract.metadata.trackedCardIds.push(ev.cardId);
            contract.progress += 1;
            incremented = true;
          }
        } else {
          contract.progress += 1;
          incremented = true;
        }
      }
      break;
    }
    case "BATTLE_WON_WITH_COMMON": {
      if (ev.cardRarity === "Common") {
        contract.progress += 1;
        incremented = true;
      }
      break;
    }
    case "BATTLE_MODE_WON": {
      if (cond?.battleMode) {
        if (ev.battleMode === cond.battleMode) {
          contract.progress += 1;
          incremented = true;
        }
      } else if (cond?.uniqueModes) {
        if (
          ev.battleMode &&
          !contract.metadata.trackedModes.includes(ev.battleMode)
        ) {
          contract.metadata.trackedModes.push(ev.battleMode);
          contract.progress += 1;
          incremented = true;
        }
      } else {
        contract.progress += 1;
        incremented = true;
      }
      break;
    }
  }

  if (incremented) {
    contract.progress = Math.min(contract.target, contract.progress);
    if (contract.progress >= contract.target && !contract.completed) {
      contract.completed = true;
      contract.completedAt = new Date();
    }
  }

  return incremented;
}

export async function recordDailyContractEvents(
  userId: string,
  events: DailyProgressEvent[],
  dateStr: string = getDailyDateString()
): Promise<IPlayerDailyContract> {
  const doc = await getOrAssignDailyContracts(userId, dateStr);
  const processedSet = new Set(doc.processedEventKeys ?? []);

  let changed = false;
  for (const ev of events) {
    if (!ev.eventKey || processedSet.has(ev.eventKey)) continue;
    processedSet.add(ev.eventKey);
    doc.processedEventKeys.push(ev.eventKey);
    changed = true;

    for (const contract of doc.contracts) {
      applyEventToContract(contract, ev);
    }
  }

  if (changed) {
    doc.markModified("contracts");
    doc.markModified("processedEventKeys");
    await doc.save();
  }

  return doc;
}

export async function claimContractReward(
  userId: string,
  contractId: string,
  dateStr: string = getDailyDateString()
) {
  if (!mongoose.Types.ObjectId.isValid(contractId)) {
    throw new AppError("Invalid contract ID", 400);
  }

  const existing = await PlayerDailyContractModel.findOne({
    userId,
    date: dateStr,
    "contracts._id": contractId,
  });

  if (!existing) {
    throw new AppError(
      "Daily contract not found for today (expired contracts cannot be claimed)",
      404
    );
  }

  const targetContract = existing.contracts.find(
    (c) => c._id.toString() === contractId
  );
  if (!targetContract) {
    throw new AppError("Contract not found", 404);
  }
  if (!targetContract.completed) {
    throw new AppError("Contract is not completed yet", 400);
  }
  if (targetContract.claimed) {
    throw new AppError("Contract reward already claimed", 409);
  }

  const now = new Date();
  const result = await withOptionalTransaction(async (session) => {
    const claimedDoc = await PlayerDailyContractModel.findOneAndUpdate(
      {
        userId,
        date: dateStr,
        contracts: {
          $elemMatch: {
            _id: new mongoose.Types.ObjectId(contractId),
            completed: true,
            claimed: false,
          },
        },
      },
      {
        $set: {
          "contracts.$.claimed": true,
          "contracts.$.claimedAt": now,
        },
      },
      { new: true, session: session ?? undefined }
    );

    if (!claimedDoc) {
      throw new AppError("Contract reward already claimed or invalid", 409);
    }

    const allClaimed =
      claimedDoc.contracts.length > 0 &&
      claimedDoc.contracts.every((c) => c.claimed);

    let finalDoc = claimedDoc;
    if (allClaimed && !claimedDoc.dailyBonus.unlocked) {
      finalDoc = (await PlayerDailyContractModel.findOneAndUpdate(
        { _id: claimedDoc._id, "dailyBonus.unlocked": false },
        { $set: { "dailyBonus.unlocked": true } },
        { new: true, session: session ?? undefined }
      )) ?? claimedDoc;
    }

    const user = await UserModel.findById(userId).session(session ?? null);
    if (!user) throw new AppError("User not found", 404);

    const updatedUser = (await UserModel.findByIdAndUpdate(
      userId,
      { $inc: { coins: targetContract.reward.gold } },
      { new: true, session: session ?? undefined }
    ))!;
    const progressionConfig = await getProgressionConfig(session);
    await grantExpWithLevelRewards({ user: updatedUser, expGain: targetContract.reward.exp, config: progressionConfig, session, referenceId: contractId });
    await updatedUser.save({ session: session ?? undefined });

    await EconomyTransactionModel.create(
      [
        {
          userId,
          type: "daily_contract_reward",
          amount: targetContract.reward.gold,
          balanceAfter: updatedUser.coins,
          description: `Daily Contract: ${targetContract.title} (+${targetContract.reward.gold}G, +${targetContract.reward.exp} EXP)`,
          referenceId: contractId,
        },
      ],
      session ? { session } : undefined
    );

    return { doc: finalDoc, user: updatedUser };
  });

  return {
    assignment: formatAssignment(result.doc),
    user: sanitizeUser(result.user),
    reward: targetContract.reward,
  };
}

export async function claimDailyBonus(
  userId: string,
  dateStr: string = getDailyDateString()
) {
  const existing = await PlayerDailyContractModel.findOne({
    userId,
    date: dateStr,
  });
  if (!existing) {
    throw new AppError("No daily contracts assignment found for today", 404);
  }
  if (!existing.dailyBonus.unlocked) {
    throw new AppError(
      "Claim all 3 daily contracts first to unlock the daily bonus",
      400
    );
  }
  if (existing.dailyBonus.claimed) {
    throw new AppError("Daily bonus already claimed", 409);
  }

  const now = new Date();
  const result = await withOptionalTransaction(async (session) => {
    const updatedDoc = await PlayerDailyContractModel.findOneAndUpdate(
      {
        userId,
        date: dateStr,
        "dailyBonus.unlocked": true,
        "dailyBonus.claimed": false,
      },
      {
        $set: {
          "dailyBonus.claimed": true,
          "dailyBonus.claimedAt": now,
        },
      },
      { new: true, session: session ?? undefined }
    );

    if (!updatedDoc) {
      throw new AppError("Daily bonus already claimed or locked", 409);
    }

    const user = await UserModel.findById(userId).session(session ?? null);
    if (!user) throw new AppError("User not found", 404);

    const bonus = updatedDoc.dailyBonus.reward;
    const updatedUser = (await UserModel.findByIdAndUpdate(
      userId,
      { $inc: { coins: bonus.gold } },
      { new: true, session: session ?? undefined }
    ))!;
    const progressionConfig = await getProgressionConfig(session);
    await grantExpWithLevelRewards({ user: updatedUser, expGain: bonus.exp, config: progressionConfig, session, referenceId: `${dateStr}:bonus` });
    await updatedUser.save({ session: session ?? undefined });

    await EconomyTransactionModel.create(
      [
        {
          userId,
          type: "daily_bonus_reward",
          amount: bonus.gold,
          balanceAfter: updatedUser.coins,
          description: `Daily Contracts Completion Bonus (+${bonus.gold}G, +${bonus.exp} EXP)`,
          referenceId: `${dateStr}:bonus`,
        },
      ],
      session ? { session } : undefined
    );

    return { doc: updatedDoc, user: updatedUser };
  });

  return {
    assignment: formatAssignment(result.doc),
    user: sanitizeUser(result.user),
    reward: result.doc.dailyBonus.reward,
  };
}

export async function getDailyContractHistory(
  userId: string,
  limit = 14
) {
  const safeLimit = Math.min(30, Math.max(1, limit));
  const docs = await PlayerDailyContractModel.find({ userId })
    .sort({ date: -1 })
    .limit(safeLimit);

  return docs.map((d) => ({
    date: d.date,
    contracts: d.contracts.map((c) => ({
      id: c._id.toString(),
      title: c.title,
      difficulty: c.difficulty,
      target: c.target,
      progress: c.progress,
      completed: c.completed,
      claimed: c.claimed,
      reward: c.reward,
    })),
    dailyBonus: d.dailyBonus,
  }));
}
