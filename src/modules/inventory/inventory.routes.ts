import { Router } from "express";
import { z } from "zod";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { applyCardUpgradeBonuses, formatCard, ICard } from "../cards/card.model.js";
import { sanitizeUser, UserModel } from "../users/user.model.js";
import {
  computeLevelWithConfig,
  getCardUpgradeShardCost,
  getMaxCardLevelForAccount,
  getProgressionConfig,
} from "../progression/progression.service.js";
import { InventoryModel } from "./inventory.model.js";

const router = Router();

export const UPGRADE_SHARD_COST: Record<number, number> = {
  1: 15, // 1★ -> 2★
  2: 30, // 2★ -> 3★
  3: 60, // 3★ -> 4★
  4: 100, // 4★ -> 5★
};

router.get("/", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const [items, user, progCfg] = await Promise.all([
      InventoryModel.find({
        userId: req.auth!.userId,
        quantity: { $gt: 0 },
      }).populate<{ cardId: ICard | null }>("cardId"),
      UserModel.findById(req.auth!.userId),
      getProgressionConfig(),
    ]);
    const accountLevel = user
      ? computeLevelWithConfig(user.exp, progCfg.expPerLevel).level
      : 1;
    const maxCardLevel = getMaxCardLevelForAccount(
      accountLevel,
      progCfg.cardUpgrades.thresholds
    );

    const owned = items
      .filter((item) => item.cardId && item.cardId.active)
      .map((item) => {
        const cardLevel = item.cardLevel ?? 1;
        const stars = item.stars ?? 1;
        return {
          card: {
            ...applyCardUpgradeBonuses(formatCard(item.cardId!), stars, cardLevel),
            stars,
            cardLevel,
            maxCardLevel,
            nextUpgradeCost:
              cardLevel < maxCardLevel
                ? getCardUpgradeShardCost(cardLevel + 1, progCfg.cardUpgrades)
                : null,
            unlockedSceneIds: item.unlockedSceneIds ?? [],
          },
          quantity: item.quantity,
          stars: item.stars ?? 1,
          cardLevel,
          unlockedSceneIds: item.unlockedSceneIds ?? [],
        };
      });

    res.json({
      ownedIds: owned.map((o) => o.card.id),
      items: owned,
    });
  } catch (err) {
    next(err);
  }
});

const upgradeSchema = z.object({
  cardId: z.string().min(1),
});

router.post(
  "/upgrade",
  requireAuth,
  validateBody(upgradeSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const { cardId } = req.body as z.infer<typeof upgradeSchema>;
      const userId = req.auth!.userId;

      const inv = await InventoryModel.findOne({
        userId,
        cardId,
        quantity: { $gt: 0 },
      });
      if (!inv) {
        throw new AppError("You do not own this card", 404);
      }
      const currentStars = inv.stars ?? 1;
      if (currentStars >= 5) {
        throw new AppError("This card is already at maximum 5★ rank", 400);
      }
      const cost = UPGRADE_SHARD_COST[currentStars] ?? 100;

      const result = await withOptionalTransaction(async (session) => {
        const updatedUser = await UserModel.findOneAndUpdate(
          { _id: userId, shards: { $gte: cost } },
          { $inc: { shards: -cost } },
          { new: true, session: session ?? undefined }
        );
        if (!updatedUser) {
          throw new AppError(
            `Not enough shards (${cost} shards required)`,
            400
          );
        }

        const updatedInv = await InventoryModel.findOneAndUpdate(
          { _id: inv._id, stars: currentStars },
          { $inc: { stars: 1 } },
          { new: true, session: session ?? undefined }
        );
        if (!updatedInv) {
          throw new AppError("Upgrade conflict, please try again", 409);
        }
        return { updatedUser, stars: updatedInv.stars };
      });

      res.json({
        user: sanitizeUser(result.updatedUser),
        cardId,
        stars: result.stars,
        bonusPerStat: (result.stars - 1) * 2,
      });
    } catch (err) {
      next(err);
    }
  }
);

export const inventoryRouter = router;
