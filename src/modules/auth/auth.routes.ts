import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { AuthedRequest, requireAuth, signAuthToken } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { CardModel } from "../cards/card.model.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { sanitizeUser, UserModel } from "../users/user.model.js";
import {
  buildProgressionSummary,
  syncUserEnergyAndProgression,
} from "../progression/progression.service.js";
import { AvatarModel, AvatarOwnershipModel } from "../users/avatar.model.js";

const router = Router();

const registerSchema = z.object({
  username: z.string().min(2).max(32).trim(),
  email: z.string().email().toLowerCase().trim(),
  password: z.string().min(6).max(100),
});

const loginSchema = z.object({
  email: z.string().min(1).trim(),
  password: z.string().min(1),
});

async function grantStarterCards(userId: any, session?: any): Promise<number> {
  const existing = await InventoryModel.countDocuments({ userId, quantity: { $gt: 0 } }).session(session ?? null);
  if (existing > 0) return 0;
  const commonCards = await CardModel.find({ active: true, rarity: "Common" }).session(session ?? null);
  if (commonCards.length < 3) return 0;
  const pool = [...commonCards];
  // Fisher-Yates sampling without replacement guarantees three distinct cards.
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const selected = pool.slice(0, 3);
  await InventoryModel.bulkWrite(selected.map((card) => ({
    updateOne: {
      filter: { userId, cardId: card._id },
      update: { $setOnInsert: { userId, cardId: card._id, quantity: 1 } },
      upsert: true,
    },
  })), session ? { session } : undefined);
  return selected.length;
}

async function ensureStarterCardsForUser(user: any): Promise<void> {
  if (user.starterCardsGranted) return;
  const existingInventory = await InventoryModel.countDocuments({ userId: user._id, quantity: { $gt: 0 } });
  if (existingInventory > 0) {
    user.starterCardsGranted = true;
    await user.save();
    return;
  }
  const granted = await grantStarterCards(user._id);
  if (granted === 3) {
    user.starterCardsGranted = true;
    await user.save();
  }
}

router.post(
  "/register",
  validateBody(registerSchema),
  async (req, res, next) => {
    try {
      const { username, email, password } = req.body as z.infer<typeof registerSchema>;

      const existing = await UserModel.findOne({ email });
      if (existing) {
        throw new AppError("An account with this email already exists", 409);
      }

      const availableCommonCards = await CardModel.countDocuments({ active: true, rarity: "Common" });
      if (availableCommonCards < 3) {
        throw new AppError("At least three active Common cards are required before new players can register.", 409);
      }
      const passwordHash = await bcrypt.hash(password, 10);

      const createdUser = await withOptionalTransaction(async (session) => {
        const [user] = await UserModel.create(
          [
            {
              username,
              email,
              passwordHash,
              role: "player",
              coins: 100,
              exp: 100,
              level: 1,
              gems: 10,
            },
          ],
          session ? { session } : undefined
        );

        // New accounts receive exactly three distinct random Common cards.
        const starterCount = await grantStarterCards(user._id, session ?? undefined);
        if (starterCount !== 3) {
          throw new AppError("At least three active Common cards are required before new players can register.", 409);
        }
        user.starterCardsGranted = true;
        await user.save({ session: session ?? undefined });

        const defaultAvatar = await AvatarModel.findOne({ active: true, price: 0 }).sort({ featured: -1, createdAt: 1 }).session(session ?? null);
        if (defaultAvatar) {
          user.avatarId = defaultAvatar._id;
          await user.save({ session: session ?? undefined });
          await AvatarOwnershipModel.updateOne(
            { userId: user._id, avatarId: defaultAvatar._id },
            { $setOnInsert: { userId: user._id, avatarId: defaultAvatar._id } },
            { upsert: true, session: session ?? undefined }
          );
        }

        await EconomyTransactionModel.create(
          [
            {
              userId: user._id,
              type: "initial_grant",
              amount: 100,
              balanceAfter: 100,
              description: "Welcome bonus: 100G & 100 EXP",
            },
          ],
          session ? { session } : undefined
        );

        return user;
      });

      const token = signAuthToken({
        userId: createdUser._id.toString(),
        role: createdUser.role,
      });

      res.status(201).json({
        token,
        user: sanitizeUser(createdUser),
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post("/login", validateBody(loginSchema), async (req, res, next) => {
  try {
    const { email, password } = req.body as z.infer<typeof loginSchema>;
    const identifier = email.trim();
    const user = await UserModel.findOne({
      $or: [{ email: identifier.toLowerCase() }, { username: identifier }],
    });
    if (!user) {
      throw new AppError("Invalid username/email or password", 401);
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      throw new AppError("Invalid username/email or password", 401);
    }

    await ensureStarterCardsForUser(user);

    const token = signAuthToken({
      userId: user._id.toString(),
      role: user.role,
    });

    res.json({
      token,
      user: sanitizeUser(user),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/me", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const existing = await UserModel.findById(req.auth!.userId);
    if (!existing) throw new AppError("User not found", 404);
    await ensureStarterCardsForUser(existing);
    const { user, config, nextRegenInSeconds } = await syncUserEnergyAndProgression(
      req.auth!.userId
    );
    const summary = buildProgressionSummary(user, config, nextRegenInSeconds);
    res.json(summary);
  } catch (err) {
    next(err);
  }
});

export const authRouter = router;
