import { Router } from "express";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { AppError } from "../../utils/errors.js";
import { UserModel, computeLevelFromExp, sanitizeUser } from "../users/user.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { CardModel } from "../cards/card.model.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { NotificationModel } from "./notification.model.js";
import { processSeasonStartNotifications } from "./inbox.service.js";

const router = Router();
router.use(requireAuth);
const present = (n: any) => ({
  id: n._id.toString(), kind: n.kind, title: n.title, message: n.message,
  rewards: (n.rewards ?? []).map((r: any) => ({ type: r.type, quantity: r.quantity, cardId: r.cardId?.toString() })),
  readAt: n.readAt ?? null, claimedAt: n.claimedAt ?? null, createdAt: n.createdAt,
});
router.get("/", async (req: AuthedRequest, res, next) => {
  try {
    await processSeasonStartNotifications();
    const notifications = await NotificationModel.find({ userId: req.auth!.userId }).sort({ createdAt: -1 }).limit(100).lean();
    res.json({ notifications: notifications.map(present), unreadCount: notifications.filter((n: any) => !n.readAt).length });
  } catch (e) { next(e); }
});
router.patch("/:id/read", async (req: AuthedRequest, res, next) => {
  try {
    const notification = await NotificationModel.findOneAndUpdate({ _id: req.params.id, userId: req.auth!.userId, readAt: null }, { $set: { readAt: new Date() } }, { new: true });
    if (!notification && !(await NotificationModel.exists({ _id: req.params.id, userId: req.auth!.userId }))) throw new AppError("Inbox item not found", 404);
    res.json({ updated: true });
  } catch (e) { next(e); }
});
router.post("/:id/claim", async (req: AuthedRequest, res, next) => {
  try {
    const pending = await NotificationModel.findOne({ _id: req.params.id, userId: req.auth!.userId });
    if (!pending) throw new AppError("Inbox item not found", 404);
    for (const reward of pending.rewards ?? []) {
      if (reward.type === "card" && reward.cardId && !(await CardModel.exists({ _id: reward.cardId, active: true }))) {
        throw new AppError("A gift card is no longer available", 409);
      }
    }
    const notification = await NotificationModel.findOneAndUpdate(
      { _id: req.params.id, userId: req.auth!.userId, claimedAt: null },
      { $set: { claimedAt: new Date(), readAt: new Date() } }, { new: true }
    );
    if (!notification) {
      const existing = await NotificationModel.findOne({ _id: req.params.id, userId: req.auth!.userId });
      if (!existing) throw new AppError("Inbox item not found", 404);
      throw new AppError("This gift has already been claimed", 409);
    }
    const user = await UserModel.findById(req.auth!.userId);
    if (!user) throw new AppError("User not found", 404);
    let gold = 0, exp = 0;
    for (const reward of notification.rewards ?? []) {
      if (reward.type === "gold") gold += reward.quantity;
      if (reward.type === "exp") exp += reward.quantity;
      if (reward.type === "card" && reward.cardId) {
        await InventoryModel.findOneAndUpdate({ userId: user._id, cardId: reward.cardId }, { $inc: { quantity: reward.quantity }, $setOnInsert: { userId: user._id, cardId: reward.cardId } }, { upsert: true, new: true });
      }
    }
    user.coins += gold; user.exp += exp; user.level = computeLevelFromExp(user.exp).level; await user.save();
    if (gold) await EconomyTransactionModel.create({ userId: user._id, type: "season_reward", amount: gold, balanceAfter: user.coins, description: `Inbox gift: ${notification.title}`, referenceId: `inbox:${notification._id}` });
    res.json({ claimed: true, user: sanitizeUser(user), notification: present(notification) });
  } catch (e) { next(e); }
});
export const inboxRouter = router;
