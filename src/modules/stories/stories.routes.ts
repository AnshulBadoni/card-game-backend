import { Router } from "express";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { formatBot, IBot } from "../bots/bot.model.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { sanitizeUser, UserModel } from "../users/user.model.js";
import { getProgressionConfig, grantExpWithLevelRewards } from "../progression/progression.service.js";
import { StoryModel } from "./story.model.js";
import { CardModel } from "../cards/card.model.js";

const router = Router();

router.get("/", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const user = await UserModel.findById(req.auth!.userId);
    const completedSet = new Set(
      (user?.completedStoryIds ?? []).map((id) => id.toString())
    );

    const stories = await StoryModel.find({ published: true })
      .sort({ chapterNumber: 1 })
      .populate<{ botId: IBot | null }>("botId");

    const userFetish = (user?.selectedFetish ?? "any").toLowerCase();
    const relationshipSlots = user?.relationshipSlots ?? [];
    const relationCardIds = relationshipSlots.map((slot: any) => slot.cardId).filter(Boolean);
    const relationCards = relationCardIds.length ? await CardModel.find({ _id: { $in: relationCardIds } }).select("_id name") : [];
    const relationNames: Record<string, string> = {};
    for (const slot of relationshipSlots as any[]) {
      const card = relationCards.find((item) => item._id.toString() === slot.cardId?.toString());
      relationNames[`relation_${slot.slot}`] = card?.name ?? (String(slot.role ?? "").trim() || "someone important");
      relationNames[`relation_${slot.slot}_role`] = String(slot.role ?? "").trim() || "someone important";
    }
    const resolveRelations = (value: string) => value.replace(/\b(relation_[1-3](?:_role)?)\b/gi, (token) => relationNames[token.toLowerCase()] ?? "someone important");

    res.json({
      stories: stories.map((s) => {
        const bot = s.botId ? formatBot(s.botId) : null;
        const botPersonality = (bot?.personality ?? "any").toLowerCase();
        const specials = s.specialDialogues ?? [];
        const matched =
          specials.find(
            (d) =>
              d.fetish.toLowerCase() === userFetish &&
              d.personality.toLowerCase() === botPersonality
          ) ??
          specials.find(
            (d) =>
              d.fetish.toLowerCase() === userFetish &&
              d.personality.toLowerCase() === "any"
          ) ??
          specials.find(
            (d) =>
              d.fetish.toLowerCase() === "any" &&
              d.personality.toLowerCase() === botPersonality
          ) ??
          specials.find(
            (d) =>
              d.fetish.toLowerCase() === "any" &&
              d.personality.toLowerCase() === "any"
          ) ??
          null;

        return {
          id: s._id.toString(),
          chapterNumber: s.chapterNumber,
          title: s.title,
          subtitle: s.subtitle,
          thumbnailUrl: s.thumbnailUrl ?? "",
          backgroundUrl: s.backgroundUrl ?? "",
          bot,
          unlockLevel: s.unlockLevel,
          rewardCoins: s.rewardCoins,
          rewardExp: s.rewardExp,
          rewardCardId: s.rewardCardId?.toString() ?? null,
          nodes: JSON.parse(JSON.stringify(s.nodes)).map((node: any) => ({
            ...node,
            speaker: resolveRelations(String(node.speaker ?? "")),
            text: resolveRelations(String(node.text ?? "")),
            choices: (node.choices ?? []).map((choice: any) => ({ ...choice, label: resolveRelations(String(choice.label ?? "")) })),
          })),
          specialDialogues: specials,
          activeSpecialDialogue: resolveRelations(matched?.text ?? ""),
          completed: completedSet.has(s._id.toString()),
        };
      }),
    });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/complete", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const storyId = req.params.id;
    const userId = req.auth!.userId;

    const story = await StoryModel.findOne({ _id: storyId, published: true });
    if (!story) throw new AppError("Story chapter not found", 404);

    const result = await withOptionalTransaction(async (session) => {
      const user = await UserModel.findById(userId).session(session ?? null);
      if (!user) throw new AppError("User not found", 404);

      const alreadyCompleted = user.completedStoryIds.some(
        (id) => id.toString() === story._id.toString()
      );

      if (alreadyCompleted) {
        return { user, firstClear: false };
      }

      const updatedUser = await UserModel.findOneAndUpdate(
        {
          _id: userId,
          completedStoryIds: { $ne: story._id },
        },
        {
          $addToSet: { completedStoryIds: story._id },
          $inc: { coins: story.rewardCoins },
        },
        { new: true, session: session ?? undefined }
      );

      if (!updatedUser) {
        return { user, firstClear: false };
      }

      const progressionConfig = await getProgressionConfig(session);
      await grantExpWithLevelRewards({ user: updatedUser, expGain: story.rewardExp, config: progressionConfig, session, referenceId: story._id.toString() });
      await updatedUser.save({ session: session ?? undefined });

      if (story.rewardCardId) {
        await InventoryModel.findOneAndUpdate(
          { userId, cardId: story.rewardCardId },
          { $inc: { quantity: 1 } },
          { upsert: true, new: true, session: session ?? undefined }
        );
      }

      await EconomyTransactionModel.create(
        [
          {
            userId,
            type: "story_reward",
            amount: story.rewardCoins,
            balanceAfter: updatedUser.coins,
            description: `Story Clear: ${story.title} (+${story.rewardCoins}G, +${story.rewardExp} EXP)`,
            referenceId: story._id.toString(),
          },
        ],
        session ? { session } : undefined
      );

      return { user: updatedUser, firstClear: true };
    });

    res.json({
      firstClear: result.firstClear,
      rewardCoins: result.firstClear ? story.rewardCoins : 0,
      rewardExp: result.firstClear ? story.rewardExp : 0,
      user: sanitizeUser(result.user),
    });
  } catch (err) {
    next(err);
  }
});

export const storiesRouter = router;
