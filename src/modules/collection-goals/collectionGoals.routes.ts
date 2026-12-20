import { Router } from "express";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { CardModel } from "../cards/card.model.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { sanitizeUser, UserModel } from "../users/user.model.js";

const router = Router();
router.use(requireAuth);

interface GoalDef {
  id: string;
  title: string;
  description: string;
  category: "milestone" | "rarity" | "series";
  target: number;
  rewardCoins: number;
  rewardShards: number;
  badge?: string;
}

const STATIC_GOALS: GoalDef[] = [
  { id: "own-5", title: "Starter Collector", description: "Own 5 unique cards in your Vault.", category: "milestone", target: 5, rewardCoins: 250, rewardShards: 5, badge: "Starter" },
  { id: "own-15", title: "Vault Curator", description: "Own 15 unique cards in your Vault.", category: "milestone", target: 15, rewardCoins: 600, rewardShards: 15, badge: "Curator" },
  { id: "own-30", title: "Elite Archivist", description: "Own 30 unique cards in your Vault.", category: "milestone", target: 30, rewardCoins: 1200, rewardShards: 35, badge: "Archivist" },
  { id: "epic-3", title: "Epic Hunter", description: "Collect 3 Epic rarity cards.", category: "rarity", target: 3, rewardCoins: 750, rewardShards: 20, badge: "Epic Hunter" },
  { id: "legend-1", title: "Mythic Pull", description: "Collect 1 Legendary card.", category: "rarity", target: 1, rewardCoins: 1000, rewardShards: 30, badge: "Legend" },
];

async function computeUserGoals(userId: string) {
  const [user, allCards, invItems] = await Promise.all([
    UserModel.findById(userId).select("claimedCollectionGoalIds wishlistCardIds"),
    CardModel.find({ active: true }).select("_id series rarity name").lean(),
    InventoryModel.find({ userId, quantity: { $gt: 0 } }).select("cardId").lean(),
  ]);
  if (!user) throw new AppError("User not found", 404);

  const ownedSet = new Set(invItems.map((i) => i.cardId.toString()));
  const claimedSet = new Set(user.claimedCollectionGoalIds ?? []);

  const ownedCards = allCards.filter((c) => ownedSet.has(c._id.toString()));
  const epicCount = ownedCards.filter((c) => c.rarity === "Epic").length;
  const legendCount = ownedCards.filter((c) => c.rarity === "Legendary").length;

  const seriesTotals = new Map<string, number>();
  const seriesOwned = new Map<string, number>();
  for (const c of allCards) {
    const s = (c.series || "Independent").trim();
    seriesTotals.set(s, (seriesTotals.get(s) ?? 0) + 1);
    if (ownedSet.has(c._id.toString())) {
      seriesOwned.set(s, (seriesOwned.get(s) ?? 0) + 1);
    }
  }

  const seriesGoals = Array.from(seriesTotals.entries())
    .filter(([, total]) => total >= 2)
    .map(([series, total]) => {
      const owned = seriesOwned.get(series) ?? 0;
      const slug = series.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      const id = `series-${slug}`;
      return {
        id,
        title: `${series} Set`,
        description: `Collect all ${total} cards in the ${series} series.`,
        category: "series" as const,
        progress: owned,
        target: total,
        completed: owned >= total,
        claimed: claimedSet.has(id),
        rewardCoins: total * 150,
        rewardShards: Math.max(5, total * 4),
        badge: `${series} Master`,
      };
    });

  const milestoneGoals = STATIC_GOALS.map((g) => {
    const progress =
      g.id === "epic-3"
        ? epicCount
        : g.id === "legend-1"
        ? legendCount
        : ownedCards.length;
    return {
      ...g,
      progress: Math.min(progress, g.target),
      completed: progress >= g.target,
      claimed: claimedSet.has(g.id),
    };
  });

  return {
    goals: [...milestoneGoals, ...seriesGoals],
    totalOwned: ownedCards.length,
    totalCatalog: allCards.length,
    wishlistCount: (user.wishlistCardIds ?? []).length,
  };
}

router.get("/", async (req: AuthedRequest, res, next) => {
  try {
    const data = await computeUserGoals(req.auth!.userId);
    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.post("/:goalId/claim", async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const { goalId } = req.params;
    const data = await computeUserGoals(userId);
    const goal = data.goals.find((g) => g.id === goalId);
    if (!goal) throw new AppError("Collection goal not found", 404);
    if (!goal.completed) throw new AppError("Goal is not completed yet", 400);
    if (goal.claimed) throw new AppError("Goal reward already claimed", 400);

    const updatedUser = await withOptionalTransaction(async (session) => {
      const user = await UserModel.findOneAndUpdate(
        { _id: userId, claimedCollectionGoalIds: { $ne: goalId } },
        {
          $addToSet: { claimedCollectionGoalIds: goalId },
          $inc: { coins: goal.rewardCoins, shards: goal.rewardShards },
        },
        { new: true, session: session ?? undefined }
      );
      if (!user) throw new AppError("Goal reward already claimed", 400);

      if (goal.rewardCoins > 0) {
        await EconomyTransactionModel.create(
          [
            {
              userId,
              type: "battle_reward",
              amount: goal.rewardCoins,
              balanceAfter: user.coins,
              description: `Collection Goal: ${goal.title}`,
              referenceId: goalId,
            },
          ],
          session ? { session } : undefined
        );
      }
      return user;
    });

    res.json({
      goal: { ...goal, claimed: true },
      user: sanitizeUser(updatedUser),
    });
  } catch (err) {
    next(err);
  }
});

export const collectionGoalsRouter = router;
