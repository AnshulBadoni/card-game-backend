import { Router } from "express";
import { z } from "zod";
import { AuthedRequest, requireAdmin, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { SeasonModel, UserSeasonProgressModel } from "./season.model.js";
import { BotModel } from "../bots/bot.model.js";
import { UserModel, sanitizeUser } from "../users/user.model.js";
import { getProgressionConfig, grantExpWithLevelRewards } from "../progression/progression.service.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { CardModel } from "../cards/card.model.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { processSeasonStartNotifications } from "../inbox/inbox.service.js";

const router = Router();
const rewardSchema = z.object({ type: z.enum(["gold", "exp", "card"]), quantity: z.number().int().min(1), cardId: z.string().optional() }).refine(v => v.type !== "card" || Boolean(v.cardId), { message: "Card rewards require a cardId" });
const conditionSchema = z.object({ type: z.enum(["wins", "defeat_encounter", "defeat_all_group"]), target: z.string().optional(), value: z.number().int().min(1).optional() }).refine(v => v.type === "wins" ? Boolean(v.value) : Boolean(v.target?.trim()), { message: "Win conditions need a value; defeat conditions need a target" });
const encounterSchema = z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), name: z.string().min(1), description: z.string().optional().default(""), botId: z.string().min(1), type: z.enum(["minion", "elite", "final_boss"]), group: z.string().default("Minions"), order: z.number().int().default(0), requiredWins: z.number().int().min(1).max(100).default(1), unlockOperator: z.enum(["all", "any"]).default("all"), unlockConditions: z.array(conditionSchema).default([]), points: z.number().int().min(0).default(100), firstWinRewards: z.array(rewardSchema).default([]), repeatWinRewards: z.array(rewardSchema).default([]), victoryDialogue: z.string().optional().default(""), specialDialogues: z.array(z.object({ fetish: z.string().default("any"), personality: z.string().default("any"), text: z.string().min(1) })).optional().default([]), storyScenes: z.object({ firstEncounter: z.object({ dialogue: z.string().optional().default(""), backgroundUrl: z.string().optional().default(""), portraitUrl: z.string().optional().default(""), musicUrl: z.string().optional().default(""), soundUrl: z.string().optional().default(""), nodes: z.array(z.object({ id: z.string().min(1), speaker: z.string().optional(), text: z.string(), portraitUrl: z.string().optional(), choices: z.array(z.object({ label: z.string(), nextNodeId: z.string(), fetish: z.string().optional().default("any") })).optional().default([]) })).optional().default([]) }).optional(), firstLoss: z.object({ dialogue: z.string().optional().default(""), backgroundUrl: z.string().optional().default(""), portraitUrl: z.string().optional().default(""), musicUrl: z.string().optional().default(""), soundUrl: z.string().optional().default(""), nodes: z.array(z.object({ id: z.string().min(1), speaker: z.string().optional(), text: z.string(), portraitUrl: z.string().optional(), choices: z.array(z.object({ label: z.string(), nextNodeId: z.string(), fetish: z.string().optional().default("any") })).optional().default([]) })).optional().default([]) }).optional(), firstVictory: z.object({ dialogue: z.string().optional().default(""), backgroundUrl: z.string().optional().default(""), portraitUrl: z.string().optional().default(""), musicUrl: z.string().optional().default(""), soundUrl: z.string().optional().default(""), nodes: z.array(z.object({ id: z.string().min(1), speaker: z.string().optional(), text: z.string(), portraitUrl: z.string().optional(), choices: z.array(z.object({ label: z.string(), nextNodeId: z.string(), fetish: z.string().optional().default("any") })).optional().default([]) })).optional().default([]) }).optional() }).optional().default({}) });
const seasonBaseSchema = z.object({ name: z.string().min(1), description: z.string().optional().default(""), bannerUrl: z.string().optional().default(""), iconUrl: z.string().optional().default(""), startAt: z.coerce.date(), endAt: z.coerce.date(), status: z.enum(["draft", "scheduled", "active", "completed", "archived"]).default("draft"), encounters: z.array(encounterSchema).default([]), milestones: z.array(z.object({ id: z.string().min(1), metric: z.enum(["points", "gold_earned", "wins", "encounters_defeated"]).default("points"), pointsRequired: z.number().int().min(1), rewards: z.array(rewardSchema) })).default([]), claimGraceDays: z.number().int().min(0).max(90).default(7), launchGift: z.array(rewardSchema).default([]) });
const seasonSchema = seasonBaseSchema.refine((v) => v.endAt > v.startAt, { message: "Season end must be after its start date", path: ["endAt"] }).refine((v) => v.encounters.some(e => e.type === "minion"), { message: "A season needs at least one minion encounter", path: ["encounters"] }).refine((v) => v.encounters.filter(e => e.type === "final_boss").every(e => e.unlockConditions.length > 0), { message: "Every final boss must have at least one unlock condition", path: ["encounters"] }).refine((v) => v.encounters.every(e => e.unlockConditions.every(c => c.type === "defeat_encounter" ? v.encounters.some(target => target.id === c.target) : c.type === "defeat_all_group" ? v.encounters.some(target => target.group === c.target) : true)), { message: "Unlock conditions must reference an encounter or group in this season", path: ["encounters"] });

function seasonState(season: any) {
  const now = Date.now();
  if (season.status === "archived" || season.status === "draft" || season.status === "completed") return season.status;
  if (now < new Date(season.startAt).getTime()) return "scheduled";
  if (now >= new Date(season.endAt).getTime()) return "completed";
  return "active";
}
function isUnlocked(encounter: any, season: any, progress: any) {
  const conditions = encounter.unlockConditions ?? [];
  if (!conditions.length) return true;
  const results = conditions.map((c: any) => {
    if (c.type === "wins") return (progress?.wins ?? 0) >= (c.value ?? 1);
    if (c.type === "defeat_encounter") { const target = season.encounters.find((e: any) => e.id === c.target); const needed = target?.requiredWins ?? 1; return (progress?.encounterWins?.[c.target] ?? ((progress?.defeatedEncounterIds ?? []).includes(c.target) ? 1 : 0)) >= needed; }
    if (c.type === "defeat_all_group") {
      const ids = season.encounters.filter((e: any) => e.group === c.target).map((e: any) => e.id);
      return ids.length > 0 && ids.every((id: string) => { const target = season.encounters.find((e: any) => e.id === id); const needed = target?.requiredWins ?? 1; return (progress?.encounterWins?.[id] ?? ((progress?.defeatedEncounterIds ?? []).includes(id) ? 1 : 0)) >= needed; });
    }
    return false;
  });
  return encounter.unlockOperator === "any" ? results.some(Boolean) : results.every(Boolean);
}
function milestoneProgress(milestone: any, progress: any, goldEarnedOverride?: number) {
  const metric = milestone.metric ?? "points";
  const target = milestone.pointsRequired ?? 1;
  let current = 0;
  if (metric === "gold_earned") current = goldEarnedOverride ?? progress?.goldEarned ?? 0;
  else if (metric === "wins") current = progress?.wins ?? 0;
  else if (metric === "encounters_defeated") current = (progress?.defeatedEncounterIds ?? []).length;
  else current = progress?.points ?? 0;
  return { ...(milestone.toObject?.() ?? milestone), metric, current: Math.min(current, target), rawCurrent: current, target, percentage: Math.min(100, Math.round((current / Math.max(1, target)) * 100)), completed: current >= target };
}
function presentSeason(season: any, progress: any, goldEarnedOverride?: number) {
  const state = seasonState(season);
  const encounters = [...season.encounters].sort((a: any, b: any) => a.order - b.order).map((e: any) => {
    const wins = progress?.encounterWins?.[e.id] ?? ((progress?.defeatedEncounterIds ?? []).includes(e.id) ? 1 : 0);
    const requiredWins = e.requiredWins ?? 1;
    const unlockProgress = (e.unlockConditions ?? []).map((c: any) => {
      let current = 0, target = 1, label = "";
      if (c.type === "wins") { current = progress?.wins ?? 0; target = c.value ?? 1; label = "Season victories"; }
      else if (c.type === "defeat_encounter") { const targetEncounter = season.encounters.find((x: any) => x.id === c.target); target = targetEncounter?.requiredWins ?? 1; current = progress?.encounterWins?.[c.target] ?? ((progress?.defeatedEncounterIds ?? []).includes(c.target) ? 1 : 0); label = targetEncounter?.name ?? "Required encounter"; }
      else { const groupEncounters = season.encounters.filter((x: any) => x.group === c.target); target = groupEncounters.length; current = groupEncounters.filter((x: any) => (progress?.encounterWins?.[x.id] ?? ((progress?.defeatedEncounterIds ?? []).includes(x.id) ? 1 : 0)) >= (x.requiredWins ?? 1)).length; label = c.target ?? "Encounter group"; }
      return { type: c.type, label, current: Math.min(current, target), target, completed: current >= target };
    });
    return { id: e.id, name: e.name, description: e.description, botId: e.botId.toString(), type: e.type, group: e.group, order: e.order, requiredWins, points: e.points, unlocked: isUnlocked(e, season, progress), defeated: wins >= requiredWins, wins, unlockOperator: e.unlockOperator, unlockConditions: e.unlockConditions, unlockProgress, progressPercentage: Math.min(100, Math.round((wins / requiredWins) * 100)) };
  });
  return { id: season._id.toString(), name: season.name, description: season.description, bannerUrl: season.bannerUrl, iconUrl: season.iconUrl, startAt: season.startAt, endAt: season.endAt, status: state, claimGraceDays: season.claimGraceDays,
    encounters,
    milestones: season.milestones.map((m: any) => milestoneProgress(m, progress, goldEarnedOverride)),
    progress: { points: progress?.points ?? 0, goldEarned: goldEarnedOverride ?? progress?.goldEarned ?? 0, wins: progress?.wins ?? 0, defeatedEncounterIds: progress?.defeatedEncounterIds ?? [], claimedRewardIds: progress?.claimedRewardIds ?? [] } };
}

async function getSeasonGoldEarned(userId: string, seasonId: string, progress: any, startAt: Date, endAt: Date) {
  // Count positive currency earnings during this season (battles, stories,
  // contracts, sales and seasonal encounter rewards). The date window makes
  // the objective independent of the player's starting wallet balance.
  const legacy = await EconomyTransactionModel.find({
    userId,
    type: { $in: ["battle_reward", "story_reward", "daily_contract_reward", "daily_bonus_reward", "season_reward", "sell"] },
    amount: { $gt: 0 },
    createdAt: { $gte: startAt, $lte: endAt },
  }).select("amount").lean();
  const historicalTotal = legacy.reduce((sum, tx: any) => sum + Math.max(0, tx.amount ?? 0), 0);
  if (historicalTotal > (progress?.goldEarned ?? 0)) {
    await UserSeasonProgressModel.updateOne({ userId, seasonId }, { $max: { goldEarned: historicalTotal } }, { upsert: true });
  }
  return Math.max(progress?.goldEarned ?? 0, historicalTotal);
}

router.use(requireAuth);
router.get("/", async (req: AuthedRequest, res, next) => {
  try {
    const seasons = await SeasonModel.find({ status: { $nin: ["draft", "archived"] } }).sort({ startAt: -1 });
    const userId = req.auth!.userId;
    const progressRows = await UserSeasonProgressModel.find({ userId, seasonId: { $in: seasons.map(s => s._id) } });
    const map = new Map(progressRows.map(p => [p.seasonId.toString(), p]));
    const presented = await Promise.all(seasons.map(async (s) => {
      const progress = map.get(s._id.toString());
      const goldEarned = await getSeasonGoldEarned(userId, s._id.toString(), progress, s.startAt, s.endAt);
      return presentSeason(s, progress, goldEarned);
    }));
    res.json({ seasons: presented });
  } catch (err) { next(err); }
});
router.get("/:seasonId", async (req: AuthedRequest, res, next) => {
  try {
    const season = await SeasonModel.findById(req.params.seasonId);
    if (!season) throw new AppError("Season not found", 404);
    const progress = await UserSeasonProgressModel.findOne({ userId: req.auth!.userId, seasonId: season._id });
    const goldEarned = await getSeasonGoldEarned(req.auth!.userId, season._id.toString(), progress, season.startAt, season.endAt);
    res.json({ season: presentSeason(season, progress, goldEarned) });
  } catch (err) { next(err); }
});
router.post("/:seasonId/rewards/:rewardId/claim", async (req: AuthedRequest, res, next) => {
  try {
    const season = await SeasonModel.findById(req.params.seasonId);
    if (!season) throw new AppError("Season not found", 404);
    const state = seasonState(season);
    if (state === "draft" || state === "scheduled" || state === "archived") throw new AppError("Season rewards are not available", 400);
    if (Date.now() > (season.endedAt ?? season.endAt).getTime() + season.claimGraceDays * 86400000) throw new AppError("The reward claim window has expired", 400);
    const milestone = season.milestones.find(m => m.id === req.params.rewardId);
    if (!milestone) throw new AppError("Reward milestone not found", 404);
    if ((milestone.metric ?? "points") === "gold_earned") {
      const existingProgress = await UserSeasonProgressModel.findOne({ userId: req.auth!.userId, seasonId: season._id });
      await getSeasonGoldEarned(req.auth!.userId, season._id.toString(), existingProgress, season.startAt, season.endAt);
    }
    const metric = milestone.metric ?? "points";
    const metricFilter: any = metric === "gold_earned"
      ? { goldEarned: { $gte: milestone.pointsRequired } }
      : metric === "wins"
        ? { wins: { $gte: milestone.pointsRequired } }
        : metric === "encounters_defeated"
          ? { $expr: { $gte: [{ $size: { $ifNull: ["$defeatedEncounterIds", []] } }, milestone.pointsRequired] } }
          : { points: { $gte: milestone.pointsRequired } };
    const progress = await UserSeasonProgressModel.findOneAndUpdate(
      { userId: req.auth!.userId, seasonId: season._id, claimedRewardIds: { $ne: milestone.id }, ...metricFilter },
      { $addToSet: { claimedRewardIds: milestone.id } },
      { new: true }
    );
    if (!progress) {
      const existing = await UserSeasonProgressModel.findOne({ userId: req.auth!.userId, seasonId: season._id });
      if (existing?.claimedRewardIds.includes(milestone.id)) throw new AppError("Reward already claimed", 409);
      throw new AppError("Milestone has not been reached", 400);
    }
    const user = await UserModel.findById(req.auth!.userId);
    if (!user) throw new AppError("User not found", 404);
    let gold = 0, exp = 0;
    for (const reward of milestone.rewards) {
      if (reward.type === "gold") gold += reward.quantity;
      if (reward.type === "exp") exp += reward.quantity;
      if (reward.type === "card" && reward.cardId) {
        const card = await CardModel.findById(reward.cardId);
        if (!card) throw new AppError("A reward card no longer exists", 409);
        await InventoryModel.findOneAndUpdate({ userId: user._id, cardId: card._id }, { $inc: { quantity: reward.quantity }, $setOnInsert: { userId: user._id, cardId: card._id } }, { upsert: true, new: true });
      }
    }
    user.coins += gold;
    const progressionConfig = await getProgressionConfig();
    await grantExpWithLevelRewards({ user, expGain: exp, config: progressionConfig, referenceId: `${season._id}:${milestone.id}` });
    await user.save();
    if (gold) await EconomyTransactionModel.create({ userId: user._id, type: "season_reward", amount: gold, balanceAfter: user.coins, description: `Season reward: ${season.name}`, referenceId: `${season._id}:${milestone.id}` });
    res.json({ claimed: true, user: sanitizeUser(user), progress: { points: progress.points, goldEarned: progress.goldEarned ?? 0, claimedRewardIds: progress.claimedRewardIds } });
  } catch (err) { next(err); }
});

// Admin-only season management endpoints share this router so player reads remain authenticated.
router.get("/admin/manage/list", requireAdmin, async (_req, res, next) => { try { const seasons = await SeasonModel.find({ status: { $ne: "archived" } }).sort({ updatedAt: -1 }); res.json({ seasons: seasons.map(s => ({ id: s._id.toString(), name: s.name, description: s.description, bannerUrl: s.bannerUrl, iconUrl: s.iconUrl, startAt: s.startAt, endAt: s.endAt, status: seasonState(s), claimGraceDays: s.claimGraceDays, launchGift: s.launchGift ?? [], encounters: s.encounters, milestones: s.milestones })) }); } catch (e) { next(e); } });
router.post("/admin/manage", requireAdmin, validateBody(seasonSchema), async (req, res, next) => { try { for (const e of req.body.encounters) if (!(await BotModel.exists({ _id: e.botId, active: true }))) throw new AppError(`Encounter bot ${e.botId} was not found`, 400); if (req.body.status === "active" && Date.now() < new Date(req.body.startAt).getTime()) throw new AppError("A season cannot be published active before its start date", 400); if (req.body.status !== "draft" && await SeasonModel.exists({ status: { $in: ["active", "scheduled"] }, startAt: { $lt: req.body.endAt }, endAt: { $gt: req.body.startAt } })) throw new AppError("Another published season overlaps this date range", 409); const season = await SeasonModel.create(req.body); if (season.status === "active" || season.status === "scheduled") await processSeasonStartNotifications(); res.status(201).json({ season }); } catch (e) { next(e); } });
router.patch("/admin/manage/:id", requireAdmin, validateBody(seasonBaseSchema.partial()), async (req, res, next) => { try { if (req.body.encounters) for (const e of req.body.encounters) if (!(await BotModel.exists({ _id: e.botId, active: true }))) throw new AppError(`Encounter bot ${e.botId} was not found`, 400); const current = await SeasonModel.findById(req.params.id); if (!current) throw new AppError("Season not found", 404);  if (req.body.encounters && (!req.body.encounters.some((e: any) => e.type === "minion") || req.body.encounters.some((e: any) => e.type === "final_boss" && e.unlockConditions.length === 0) || req.body.encounters.some((e: any) => e.unlockConditions.some((c: any) => c.type === "defeat_encounter" ? !req.body.encounters.some((target: any) => target.id === c.target) : c.type === "defeat_all_group" ? !req.body.encounters.some((target: any) => target.group === c.target) : false)))) throw new AppError("A season needs a minion, final bosses need unlock conditions, and defeat conditions must reference this season", 400); const startAt = req.body.startAt ?? current.startAt; const endAt = req.body.endAt ?? current.endAt; const status = req.body.status ?? current.status; if (status === "active" && Date.now() < new Date(startAt).getTime()) throw new AppError("A season cannot be published active before its start date", 400); if (status !== "draft" && await SeasonModel.exists({ _id: { $ne: current._id }, status: { $in: ["active", "scheduled"] }, startAt: { $lt: endAt }, endAt: { $gt: startAt } })) throw new AppError("Another published season overlaps this date range", 409); const season = await SeasonModel.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true }); if (season && (season.status === "active" || season.status === "scheduled")) await processSeasonStartNotifications(); res.json({ season }); } catch (e) { next(e); } });
router.post("/admin/manage/:id/end", requireAdmin, async (req, res, next) => { try { const season = await SeasonModel.findById(req.params.id); if (!season) throw new AppError("Season not found", 404); if (seasonState(season) !== "active") throw new AppError("Only an active season can be ended", 400); season.status = "completed"; season.endedAt = new Date(); await season.save(); res.json({ seasonEnded: true, endedAt: season.endedAt }); } catch (e) { next(e); } });
router.delete("/admin/manage/:id", requireAdmin, async (req, res, next) => { try { const season = await SeasonModel.findById(req.params.id); if (!season) throw new AppError("Season not found", 404); await SeasonModel.findByIdAndUpdate(req.params.id, { status: "archived" }); res.json({ archived: true }); } catch (e) { next(e); } });
router.get("/admin/manage/bots", requireAdmin, async (_req, res, next) => { try { const bots = await BotModel.find({ active: true }).sort({ name: 1 }); res.json({ bots: bots.map(b => ({ id: b._id.toString(), name: b.name, title: b.title, difficulty: b.difficulty, avatarUrl: b.avatarUrl, kind: b.kind, bannerUrl: b.bannerUrl, bio: b.bio })) }); } catch (e) { next(e); } });
export const seasonsRouter = router;
