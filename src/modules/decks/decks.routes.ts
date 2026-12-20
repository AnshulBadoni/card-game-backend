import { Router } from "express";
import { z } from "zod";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { evaluateDeckSynergies } from "../../utils/synergyEngine.js";
import { applyCardUpgradeBonuses, CardModel, formatCard } from "../cards/card.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { getProgressionConfig } from "../progression/progression.service.js";
import { DeckMode, DeckModel, IDeck } from "./deck.model.js";

const router = Router();
router.use(requireAuth);

const deckSchema = z.object({
  name: z.string().trim().min(1).max(40),
  mode: z.enum(["general", "quick_duel", "best_of_five", "team", "survival"]).default("general"),
  cardIds: z.array(z.string().min(1)).min(1).max(12),
  isDefault: z.boolean().optional().default(false),
});

const updateDeckSchema = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  mode: z.enum(["general", "quick_duel", "best_of_five", "team", "survival"]).optional(),
  cardIds: z.array(z.string().min(1)).min(1).max(12).optional(),
  isDefault: z.boolean().optional(),
});

const DEFAULT_DECK_RULES = {
  maxDecksPerPlayer: 8,
  modes: {
    general: { minCards: 3, maxCards: 8 },
    quick_duel: { minCards: 3, maxCards: 5 },
    best_of_five: { minCards: 5, maxCards: 5 },
    team: { minCards: 3, maxCards: 3 },
    survival: { minCards: 5, maxCards: 8 },
  },
};

function getModeRule(
  rules: typeof DEFAULT_DECK_RULES,
  mode: DeckMode
): { minCards: number; maxCards: number } {
  return rules.modes?.[mode] ?? DEFAULT_DECK_RULES.modes[mode] ?? { minCards: 3, maxCards: 8 };
}

function validateDeckAgainstRules(
  cardIds: string[],
  ownedSet: Set<string>,
  mode: DeckMode,
  rules: typeof DEFAULT_DECK_RULES
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];
  const rule = getModeRule(rules, mode);
  if (cardIds.length < rule.minCards) {
    issues.push(`Needs at least ${rule.minCards} cards for ${mode.replace(/_/g, " ")}.`);
  }
  if (cardIds.length > rule.maxCards) {
    issues.push(`Allows at most ${rule.maxCards} cards for ${mode.replace(/_/g, " ")}.`);
  }
  const unowned = cardIds.filter((id) => !ownedSet.has(id));
  if (unowned.length > 0) {
    issues.push(`${unowned.length} card(s) are no longer in your collection.`);
  }
  return { valid: issues.length === 0, issues };
}

async function formatDeckResponse(
  deck: IDeck,
  ownedMap: Map<string, { stars: number; cardLevel: number }>,
  cardMap: Map<string, ReturnType<typeof formatCard>>,
  deckRules: typeof DEFAULT_DECK_RULES,
  synergyRules: Record<string, unknown> | undefined
) {
  const cardIdStrings = deck.cardIds.map((id) => id.toString());
  const cards = cardIdStrings
    .map((id) => cardMap.get(id))
    .filter((c): c is ReturnType<typeof formatCard> => Boolean(c));

  const synergy = evaluateDeckSynergies(
    cards.map((c) => ({
      id: c.id,
      name: c.name,
      series: c.series,
      rarity: c.rarity,
      cardType: c.cardType,
      overall: c.overall,
      attributes: c.attributes,
    })),
    synergyRules as any
  );

  const ownedSet = new Set(ownedMap.keys());
  const validation = validateDeckAgainstRules(cardIdStrings, ownedSet, deck.mode, deckRules);

  return {
    id: deck._id.toString(),
    name: deck.name,
    mode: deck.mode,
    cardIds: cardIdStrings,
    isDefault: deck.isDefault,
    valid: validation.valid,
    issues: validation.issues,
    synergy,
    updatedAt: deck.updatedAt.toISOString(),
  };
}

async function buildUserCardContext(userId: string) {
  const [inventoryItems, config] = await Promise.all([
    InventoryModel.find({ userId }),
    getProgressionConfig(),
  ]);
  const ownedMap = new Map<string, { stars: number; cardLevel: number }>();
  for (const item of inventoryItems) {
    ownedMap.set(item.cardId.toString(), {
      stars: item.stars ?? 1,
      cardLevel: item.cardLevel ?? 1,
    });
  }

  const ownedCardIds = Array.from(ownedMap.keys());
  const cards = await CardModel.find({ _id: { $in: ownedCardIds }, active: true });
  const cardMap = new Map<string, ReturnType<typeof formatCard>>();
  for (const c of cards) {
    const id = c._id.toString();
    const inv = ownedMap.get(id);
    const formatted = formatCard(c);
    if (inv) {
      applyCardUpgradeBonuses(formatted, inv.stars, inv.cardLevel);
    }
    cardMap.set(id, formatted);
  }

  const deckRules = {
    maxDecksPerPlayer: config.deckRules?.maxDecksPerPlayer ?? DEFAULT_DECK_RULES.maxDecksPerPlayer,
    modes: {
      ...DEFAULT_DECK_RULES.modes,
      ...(config.deckRules?.modes ?? {}),
    },
  };

  return { ownedMap, cardMap, deckRules, synergyRules: config.synergyRules as any };
}

router.get("/", async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const [decks, ctx] = await Promise.all([
      DeckModel.find({ userId }).sort({ isDefault: -1, updatedAt: -1 }),
      buildUserCardContext(userId),
    ]);

    const formatted = await Promise.all(
      decks.map((d) =>
        formatDeckResponse(d, ctx.ownedMap, ctx.cardMap, ctx.deckRules, ctx.synergyRules)
      )
    );

    res.json({
      decks: formatted,
      deckRules: ctx.deckRules,
      synergyRules: ctx.synergyRules ?? {},
    });
  } catch (err) {
    next(err);
  }
});

router.post("/", validateBody(deckSchema), async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const { name, mode, cardIds, isDefault } = req.body as z.infer<typeof deckSchema>;
    const uniqueIds = Array.from(new Set(cardIds));
    if (uniqueIds.length !== cardIds.length) {
      throw new AppError("Duplicate cards are not allowed in a deck", 400);
    }

    const ctx = await buildUserCardContext(userId);
    const existingCount = await DeckModel.countDocuments({ userId });
    if (existingCount >= ctx.deckRules.maxDecksPerPlayer) {
      throw new AppError(`Maximum ${ctx.deckRules.maxDecksPerPlayer} saved decks reached`, 400);
    }

    for (const id of uniqueIds) {
      if (!ctx.ownedMap.has(id)) {
        throw new AppError("You can only include cards you own in a saved deck", 400);
      }
    }

    const makeDefault = isDefault || existingCount === 0;
    if (makeDefault) {
      await DeckModel.updateMany({ userId }, { $set: { isDefault: false } });
    }

    const deck = await DeckModel.create({
      userId,
      name,
      mode,
      cardIds: uniqueIds,
      isDefault: makeDefault,
    });

    res.status(201).json({
      deck: await formatDeckResponse(deck, ctx.ownedMap, ctx.cardMap, ctx.deckRules, ctx.synergyRules),
    });
  } catch (err) {
    next(err);
  }
});

router.patch("/:id", validateBody(updateDeckSchema), async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const deck = await DeckModel.findOne({ _id: req.params.id, userId });
    if (!deck) {
      throw new AppError("Deck not found", 404);
    }

    const updates = req.body as z.infer<typeof updateDeckSchema>;
    const ctx = await buildUserCardContext(userId);

    if (updates.cardIds) {
      const uniqueIds = Array.from(new Set(updates.cardIds));
      if (uniqueIds.length !== updates.cardIds.length) {
        throw new AppError("Duplicate cards are not allowed in a deck", 400);
      }
      for (const id of uniqueIds) {
        if (!ctx.ownedMap.has(id)) {
          throw new AppError("You can only include cards you own in a saved deck", 400);
        }
      }
      deck.cardIds = uniqueIds as any;
    }
    if (updates.name !== undefined) deck.name = updates.name;
    if (updates.mode !== undefined) deck.mode = updates.mode;
    if (updates.isDefault === true) {
      await DeckModel.updateMany({ userId, _id: { $ne: deck._id } }, { $set: { isDefault: false } });
      deck.isDefault = true;
    } else if (updates.isDefault === false) {
      deck.isDefault = false;
    }

    await deck.save();

    res.json({
      deck: await formatDeckResponse(deck, ctx.ownedMap, ctx.cardMap, ctx.deckRules, ctx.synergyRules),
    });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/default", async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const deck = await DeckModel.findOne({ _id: req.params.id, userId });
    if (!deck) {
      throw new AppError("Deck not found", 404);
    }
    await DeckModel.updateMany({ userId }, { $set: { isDefault: false } });
    deck.isDefault = true;
    await deck.save();

    const ctx = await buildUserCardContext(userId);
    res.json({
      deck: await formatDeckResponse(deck, ctx.ownedMap, ctx.cardMap, ctx.deckRules, ctx.synergyRules),
    });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id", async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const deleted = await DeckModel.findOneAndDelete({ _id: req.params.id, userId });
    if (!deleted) {
      throw new AppError("Deck not found", 404);
    }
    if (deleted.isDefault) {
      const nextDeck = await DeckModel.findOne({ userId }).sort({ updatedAt: -1 });
      if (nextDeck) {
        nextDeck.isDefault = true;
        await nextDeck.save();
      }
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

export const decksRouter = router;
