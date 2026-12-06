import { Router } from "express";
import { z } from "zod";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { sanitizeUser, UserModel } from "./user.model.js";
import { FetishModel } from "./fetish.model.js";
import { AvatarModel, AvatarOwnershipModel } from "./avatar.model.js";
import { CardModel } from "../cards/card.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";

const router = Router();

router.get("/profile", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const user = await UserModel.findById(req.auth!.userId);
    if (!user) throw new AppError("User not found", 404);
    res.json({ user: sanitizeUser(user) });
  } catch (err) {
    next(err);
  }
});

const updateProfileSchema = z.object({
  username: z.string().min(2).max(32).trim(),
});

router.patch(
  "/profile",
  requireAuth,
  validateBody(updateProfileSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const user = await UserModel.findByIdAndUpdate(
        req.auth!.userId,
        { username: req.body.username },
        { new: true }
      );
      if (!user) throw new AppError("User not found", 404);
      res.json({ user: sanitizeUser(user) });
    } catch (err) {
      next(err);
    }
  }
);


router.get("/avatars", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const owned = await AvatarOwnershipModel.find({ userId: req.auth!.userId }).select("avatarId");
    const ownedIds = owned.map((item) => item.avatarId);
    const avatars = await AvatarModel.find({ $or: [{ active: true }, { _id: { $in: ownedIds } }] }).sort({ featured: -1, price: 1, name: 1 });
    res.json({ avatars: avatars.map((a) => ({ id: a._id.toString(), name: a.name, imageUrl: a.imageUrl, description: a.description, price: a.price, featured: a.featured })) });
  } catch (err) { next(err); }
});

router.get("/avatar-ownership", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const owned = await AvatarOwnershipModel.find({ userId: req.auth!.userId }).select("avatarId");
    res.json({ ownedAvatarIds: owned.map((x) => x.avatarId.toString()) });
  } catch (err) { next(err); }
});

const onboardingSchema = z.object({
  avatarId: z.string().nullable().optional(),
  fetish: z.string().max(60).optional().default(""),
  relationshipSlots: z.array(z.object({
    slot: z.number().int().min(1).max(3),
    cardId: z.string().nullable().optional(),
    role: z.string().trim().max(40).default(""),
  })).max(3)
    .refine((slots) => new Set(slots.map((slot) => slot.slot)).size === slots.length, "Relationship slots must be unique")
    .refine((slots) => new Set(slots.map((slot) => slot.cardId).filter(Boolean)).size === slots.map((slot) => slot.cardId).filter(Boolean).length, "A character can only be assigned to one slot")
    .optional().default([]),
  completed: z.boolean().optional().default(true),
});

router.patch("/onboarding", requireAuth, validateBody(onboardingSchema), async (req: AuthedRequest, res, next) => {
  try {
    const payload = req.body as z.infer<typeof onboardingSchema>;
    const user = await UserModel.findById(req.auth!.userId);
    if (!user) throw new AppError("User not found", 404);
    if (payload.avatarId) {
      const avatar = await AvatarModel.findById(payload.avatarId);
      if (!avatar) throw new AppError("Avatar not found", 404);
      const owned = await AvatarOwnershipModel.exists({ userId: user._id, avatarId: avatar._id });
      if ((!avatar.active && !owned) || (avatar.price > 0 && !owned)) throw new AppError("You do not own this avatar", 403);
      user.avatarId = avatar._id;
      if (avatar.price === 0) await AvatarOwnershipModel.updateOne({ userId: user._id, avatarId: avatar._id }, { $setOnInsert: { userId: user._id, avatarId: avatar._id } }, { upsert: true });
    }
    if (payload.fetish !== undefined) user.selectedFetish = payload.fetish;
    if (payload.relationshipSlots !== undefined) {
      const slots = payload.relationshipSlots;
      if (!user.onboardingCompleted && payload.completed && slots.filter((slot) => Boolean(slot.cardId)).length !== 3) {
        throw new AppError("Choose three characters from your collection before completing onboarding.", 400);
      }
      const cardIds = slots.map((s) => s.cardId).filter((id): id is string => Boolean(id));
      if (cardIds.length) {
        const [validCards, ownedCards] = await Promise.all([
          CardModel.countDocuments({ _id: { $in: cardIds }, active: true }),
          InventoryModel.countDocuments({ userId: user._id, cardId: { $in: cardIds }, quantity: { $gt: 0 } }),
        ]);
        if (validCards !== new Set(cardIds).size || ownedCards !== new Set(cardIds).size) throw new AppError("Relationship slots can only use characters in your collection", 400);
      }
      user.relationshipSlots = slots.map((s) => ({ slot: s.slot, cardId: s.cardId || null, role: s.role.trim() })) as any;
    }
    if (payload.completed) user.onboardingCompleted = true;
    await user.save();
    res.json({ user: sanitizeUser(user) });
  } catch (err) { next(err); }
});

router.patch("/avatar", requireAuth, validateBody(z.object({ avatarId: z.string().min(1) })), async (req: AuthedRequest, res, next) => {
  try {
    const avatar = await AvatarModel.findById(req.body.avatarId);
    if (!avatar) throw new AppError("Avatar not found", 404);
    const userId = req.auth!.userId;
    const owned = await AvatarOwnershipModel.exists({ userId, avatarId: avatar._id });
    if ((!avatar.active && !owned) || (avatar.price > 0 && !owned)) throw new AppError("You do not own this avatar", 403);
    if (avatar.price === 0) await AvatarOwnershipModel.updateOne({ userId, avatarId: avatar._id }, { $setOnInsert: { userId, avatarId: avatar._id } }, { upsert: true });
    const user = await UserModel.findByIdAndUpdate(userId, { avatarId: avatar._id }, { new: true });
    if (!user) throw new AppError("User not found", 404);
    res.json({ user: sanitizeUser(user) });
  } catch (err) { next(err); }
});

router.get("/fetishes", async (_req, res, next) => {
  try {
    const fetishes = await FetishModel.find({ active: true }).sort({ name: 1 });
    res.json({
      fetishes: fetishes.map((f) => ({
        id: f._id.toString(),
        name: f.name,
        description: f.description,
      })),
    });
  } catch (err) {
    next(err);
  }
});

const selectFetishSchema = z.object({
  fetish: z.string().min(1).max(60),
});

router.patch(
  "/fetish",
  requireAuth,
  validateBody(selectFetishSchema),
  async (req: AuthedRequest, res, next) => {
    try {
      const user = await UserModel.findByIdAndUpdate(
        req.auth!.userId,
        { selectedFetish: req.body.fetish },
        { new: true }
      );
      if (!user) throw new AppError("User not found", 404);
      res.json({ user: sanitizeUser(user) });
    } catch (err) {
      next(err);
    }
  }
);

export const usersRouter = router;
