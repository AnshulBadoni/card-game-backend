import { Router } from "express";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { formatCard, ICard } from "../cards/card.model.js";
import { InventoryModel } from "./inventory.model.js";

const router = Router();

router.get("/", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const items = await InventoryModel.find({
      userId: req.auth!.userId,
      quantity: { $gt: 0 },
    }).populate<{ cardId: ICard | null }>("cardId");

    const owned = items
      .filter((item) => item.cardId && item.cardId.active)
      .map((item) => ({
        card: formatCard(item.cardId!),
        quantity: item.quantity,
      }));

    res.json({
      ownedIds: owned.map((o) => o.card.id),
      items: owned,
    });
  } catch (err) {
    next(err);
  }
});

export const inventoryRouter = router;
