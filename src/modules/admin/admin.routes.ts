import express, { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { requireAdmin, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import {
  calculatePerformerStats,
  computeCardPrice,
  computeOverall,
  DEFAULT_PRICING_FORMULA,
  DEFAULT_RARITY_PRICES,
} from "../../utils/statCalculator.js";
import { classifyCardFromTags } from "../../utils/typeClassifier.js";
import { BotModel, formatBot } from "../bots/bot.model.js";
import { CardModel, formatCard } from "../cards/card.model.js";
import {
  OBJECTIVE_EVENT_TYPES,
  ObjectiveTemplateModel,
} from "../daily-contracts/objectiveTemplate.model.js";
import { DialogueTemplateModel } from "../dialogue/dialogue.model.js";
import { PersonalityModel } from "../dialogue/personality.model.js";
import { StoryModel } from "../stories/story.model.js";
import { FetishModel } from "../users/fetish.model.js";
import { AvatarModel } from "../users/avatar.model.js";
import { CardPackModel } from "../marketplace/pack.model.js";
import { SeasonModel } from "../seasons/season.model.js";
import {
  GangCardConfigModel,
  GangEnemyModel,
  GangStageModel,
} from "../gang/gang.model.js";
import { ProgressionConfigModel } from "../progression/progression.model.js";
import {
  deleteBackblazeFileVersion,
  deleteMediaFromBackblazeByUrl,
  listBackblazeMedia,
  uploadMediaToBackblaze,
} from "./backblaze.service.js";
import { extractBackblazeObjectKey } from "./media-url.js";

const router = Router();
router.use(requireAuth, requireAdmin);

const cardSchema = z.object({
  name: z.string().min(1),
  series: z.string().min(1),
  year: z.coerce.number().int().min(1970).max(2035),
  countryCode: z.string().min(2).max(4),
  rarity: z.enum(["Common", "Rare", "Epic", "Legendary"]),
  limitedOnly: z.boolean().optional().default(false),
  cardType: z
    .enum(["MILF", "BRAT", "SLUT", "CUMSLUT", "UNCLASSIFIED"])
    .optional(),
  classification: z
    .object({
      source: z.string().optional(),
      matchedTags: z.array(z.string()).optional(),
      classifiedAt: z.union([z.string(), z.date()]).optional(),
    })
    .optional(),
  overall: z.coerce.number().int().min(1).max(100),
  price: z.coerce.number().int().min(10),
  attributes: z.object({
    face: z.coerce.number().int().min(1).max(100),
    ass: z.coerce.number().int().min(1).max(100),
    kink: z.coerce.number().int().min(1).max(100),
    breasts: z.coerce.number().int().min(1).max(100),
    nasty: z.coerce.number().int().min(1).max(100),
    pop: z.coerce.number().int().min(1).max(100).default(80),
  }),
  portraitUrl: z.string().default(""),
  levelPortraits: z
    .array(
      z.object({
        level: z.coerce.number().int().min(2).max(20),
        imageUrl: z.string().trim().min(1),
      })
    )
    .optional()
    .default([]),
  winVideoUrl: z.string().optional().default(""),
  loseVideoUrl: z.string().optional().default(""),
  winVideoUrls: z.array(z.string()).optional().default([]),
  loseVideoUrls: z.array(z.string()).optional().default([]),
  bio: z
    .object({
      tpdbId: z.string().optional(),
      nationality: z.string().optional(),
      eyeColor: z.string().optional(),
      hairColor: z.string().optional(),
      height: z.string().optional(),
      measurements: z.string().optional(),
      cupSize: z.string().optional(),
      tattoos: z.string().optional(),
      piercings: z.string().optional(),
      traits: z.array(z.string()).optional(),
    })
    .optional(),
  specialAbility: z
    .object({
      enabled: z.boolean().default(false),
      name: z.string().max(60).default(""),
      description: z.string().max(240).default(""),
      category: z
        .enum(["power_strike", "critical_strike", "stat_disruption", "comeback", "shield_breaker"])
        .default("power_strike"),
      powerRequired: z.coerce.number().int().min(50).max(100).default(100),
      bonusDamage: z.coerce.number().int().min(0).max(10).default(2),
      critChancePct: z.coerce.number().int().min(0).max(100).optional(),
      critMultiplier: z.coerce.number().min(1).max(3).optional(),
      statDebuffAmount: z.coerce.number().int().min(0).max(25).optional(),
      comebackHpThreshold: z.coerce.number().int().min(1).max(10).optional(),
      shieldBypassPct: z.coerce.number().int().min(0).max(100).optional(),
      cooldownRounds: z.coerce.number().int().min(0).max(5).optional(),
    })
    .optional(),
});

const calculateStatsSchema = z.object({
  rating: z.number().nullable().optional(),
  measurements: z.string().nullable().optional(),
  cupSize: z.string().nullable().optional(),
  tattoos: z.union([z.string(), z.boolean()]).nullable().optional(),
  piercings: z.union([z.string(), z.boolean()]).nullable().optional(),
  totalScenes: z.coerce.number().int().min(0).default(0),
  sceneCorpus: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  classificationSource: z.string().optional(),
  fetchFailed: z.boolean().optional(),
  previousNasty: z.number().optional(),
});

router.post(
  "/calculate-stats",
  validateBody(calculateStatsSchema),
  async (req, res, next) => {
    try {
      const cfg = await ProgressionConfigModel.findOne(
        { configKey: "default" },
        "rarityBasePrices pricingFormula"
      ).lean();
      const result = calculatePerformerStats(
        req.body,
        cfg?.rarityBasePrices,
        cfg?.pricingFormula
      );
      const classification = classifyCardFromTags(
        req.body.tags,
        req.body.classificationSource ?? "tpdb"
      );
      res.json({
        ...result,
        cardType: classification.cardType,
        classification: {
          source: classification.source,
          matchedTags: classification.matchedTags,
          classifiedAt: classification.classifiedAt.toISOString(),
          scores: classification.scores,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);


// Admin-only direct binary upload to Backblaze B2. The browser never receives B2 credentials.
router.post("/media/upload", express.raw({ type: "application/octet-stream", limit: "100mb" }), async (req, res, next) => {
  try {
    if (!Buffer.isBuffer(req.body)) throw new AppError("Upload body is missing", 400);
    const kind = String(req.header("x-media-kind") ?? "");
    const contentType = String(req.header("x-file-content-type") ?? "application/octet-stream").split(";")[0].trim().toLowerCase();
    const originalName = decodeURIComponent(String(req.header("x-file-name") ?? "upload"));
    const uploaded = await uploadMediaToBackblaze({ buffer: req.body, originalName, contentType, kind });
    res.status(201).json({ media: uploaded });
  } catch (err) { next(err); }
});

// Cards CRUD
router.post("/cards", validateBody(cardSchema), async (req, res, next) => {
  try {
    const overall = computeOverall(req.body.attributes);
    let cardType = req.body.cardType;
    let classification = req.body.classification;
    if (!cardType) {
      const classified = classifyCardFromTags(
        req.body.bio?.traits ?? [],
        req.body.bio?.tpdbId ? "tpdb" : "manual"
      );
      cardType = classified.cardType;
      classification = {
        source: classified.source,
        matchedTags: classified.matchedTags,
        classifiedAt: classified.classifiedAt,
      };
    }
    const card = await CardModel.create({
      ...req.body,
      cardType,
      classification,
      overall,
      active: true,
    });
    res.status(201).json({ card: formatCard(card) });
  } catch (err) {
    next(err);
  }
});

async function cleanupReplacedMediaUrls(
  oldUrls: Array<string | undefined | null>,
  newUrls: Array<string | undefined | null>
): Promise<void> {
  const newKeys = new Set(
    newUrls
      .map((u) => (u ? extractBackblazeObjectKey(u) : null))
      .filter((k): k is string => Boolean(k))
  );
  const candidateUrls = oldUrls.filter((u): u is string => {
    if (!u) return false;
    const key = extractBackblazeObjectKey(u);
    return Boolean(key && !newKeys.has(key));
  });
  if (candidateUrls.length === 0) return;

  // Avoid deleting if another active/inactive card or bot still references the same B2 key
  const [allCards, allBots] = await Promise.all([
    CardModel.find({}, "portraitUrl winVideoUrl loseVideoUrl winVideoUrls loseVideoUrls").lean(),
    BotModel.find({}, "avatarUrl bannerUrl winVideoUrl loseVideoUrl").lean(),
  ]);
  const stillReferencedKeys = new Set<string>();
  const addRef = (u?: string | null) => {
    const k = u ? extractBackblazeObjectKey(u) : null;
    if (k) stillReferencedKeys.add(k);
  };
  for (const c of allCards) {
    addRef(c.portraitUrl);
    addRef(c.winVideoUrl);
    addRef(c.loseVideoUrl);
    (c.winVideoUrls ?? []).forEach(addRef);
    (c.loseVideoUrls ?? []).forEach(addRef);
  }
  for (const b of allBots) {
    addRef(b.avatarUrl);
    addRef(b.bannerUrl);
    addRef(b.winVideoUrl);
    addRef(b.loseVideoUrl);
  }

  const seenKeys = new Set<string>();
  for (const url of candidateUrls) {
    const key = extractBackblazeObjectKey(url);
    if (!key || seenKeys.has(key) || stillReferencedKeys.has(key)) continue;
    seenKeys.add(key);
    await deleteMediaFromBackblazeByUrl(url);
  }
}

router.patch(
  "/cards/:id",
  validateBody(cardSchema.partial()),
  async (req, res, next) => {
    try {
      const existing = await CardModel.findById(req.params.id);
      if (!existing) throw new AppError("Card not found", 404);

      const updatePayload = { ...req.body };
      if (updatePayload.attributes) {
        updatePayload.overall = computeOverall(updatePayload.attributes);
      }
      const card = await CardModel.findByIdAndUpdate(
        req.params.id,
        updatePayload,
        { new: true }
      );
      if (!card) throw new AppError("Card not found", 404);

      void cleanupReplacedMediaUrls(
        [
          existing.portraitUrl,
          existing.winVideoUrl,
          existing.loseVideoUrl,
          ...(existing.winVideoUrls ?? []),
          ...(existing.loseVideoUrls ?? []),
        ],
        [
          card.portraitUrl,
          card.winVideoUrl,
          card.loseVideoUrl,
          ...(card.winVideoUrls ?? []),
          ...(card.loseVideoUrls ?? []),
        ]
      );

      res.json({ card: formatCard(card) });
    } catch (err) {
      next(err);
    }
  }
);

router.delete("/cards/:id", async (req, res, next) => {
  try {
    const card = await CardModel.findByIdAndUpdate(
      req.params.id,
      { active: false },
      { new: true }
    );
    if (!card) throw new AppError("Card not found", 404);
    res.json({ deleted: true, id: req.params.id });
  } catch (err) {
    next(err);
  }
});

const bulkPriceSchema = z.object({
  operation: z.enum(["increase", "decrease"]),
  mode: z.enum(["fixed", "percent"]),
  amount: z.coerce.number().positive(),
  rarity: z.enum(["Common", "Rare", "Epic", "Legendary"]).optional(),
  minOverall: z.coerce.number().int().min(1).max(100).optional(),
  maxOverall: z.coerce.number().int().min(1).max(100).optional(),
  rounding: z.enum(["nearest", "up", "down"]).optional().default("nearest"),
});

router.post(
  "/cards/bulk-price",
  validateBody(bulkPriceSchema),
  async (req, res, next) => {
    try {
      const { operation, mode, amount, rarity, minOverall, maxOverall, rounding } =
        req.body as z.infer<typeof bulkPriceSchema>;

      const filter: Record<string, unknown> = { active: true };
      if (rarity) filter.rarity = rarity;
      if (minOverall !== undefined || maxOverall !== undefined) {
        filter.overall = {
          ...(minOverall !== undefined ? { $gte: minOverall } : {}),
          ...(maxOverall !== undefined ? { $lte: maxOverall } : {}),
        };
      }

      const cards = await CardModel.find(filter, "_id price").lean();
      const roundFn =
        rounding === "up"
          ? Math.ceil
          : rounding === "down"
          ? Math.floor
          : Math.round;

      const ops: Array<{
        updateOne: { filter: { _id: unknown }; update: { $set: { price: number } } };
      }> = [];
      const preview: Array<{ id: string; oldPrice: number; newPrice: number }> = [];

      for (const card of cards) {
        const oldPrice = Number(card.price ?? 10);
        const delta = mode === "percent" ? (oldPrice * amount) / 100 : amount;
        const raw = operation === "increase" ? oldPrice + delta : oldPrice - delta;
        const newPrice = Math.max(10, roundFn(raw));
        if (newPrice !== oldPrice) {
          ops.push({
            updateOne: {
              filter: { _id: card._id },
              update: { $set: { price: newPrice } },
            },
          });
          preview.push({ id: String(card._id), oldPrice, newPrice });
        }
      }

      if (ops.length > 0) {
        await CardModel.bulkWrite(ops);
      }

      res.json({
        matched: cards.length,
        modified: ops.length,
        preview: preview.slice(0, 25),
      });
    } catch (err) {
      next(err);
    }
  }
);

const rarityPricesSchema = z.object({
  Common: z.coerce.number().int().min(10),
  Rare: z.coerce.number().int().min(10),
  Epic: z.coerce.number().int().min(10),
  Legendary: z.coerce.number().int().min(10),
  applyToExisting: z.boolean().optional().default(false),
});

router.get("/cards/rarity-prices", async (_req, res, next) => {
  try {
    const cfg = await ProgressionConfigModel.findOne(
      { configKey: "default" },
      "rarityBasePrices"
    ).lean();
    res.json({
      prices: {
        ...DEFAULT_RARITY_PRICES,
        ...(cfg?.rarityBasePrices ?? {}),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.put(
  "/cards/rarity-prices",
  validateBody(rarityPricesSchema),
  async (req, res, next) => {
    try {
      const { Common, Rare, Epic, Legendary, applyToExisting } =
        req.body as z.infer<typeof rarityPricesSchema>;
      const prices = { Common, Rare, Epic, Legendary };

      await ProgressionConfigModel.findOneAndUpdate(
        { configKey: "default" },
        { $set: { rarityBasePrices: prices } },
        { upsert: true, new: true }
      );

      let modified = 0;
      if (applyToExisting) {
        const result = await CardModel.bulkWrite([
          {
            updateMany: {
              filter: { active: true, rarity: "Common" },
              update: { $set: { price: Common } },
            },
          },
          {
            updateMany: {
              filter: { active: true, rarity: "Rare" },
              update: { $set: { price: Rare } },
            },
          },
          {
            updateMany: {
              filter: { active: true, rarity: "Epic" },
              update: { $set: { price: Epic } },
            },
          },
          {
            updateMany: {
              filter: { active: true, rarity: "Legendary" },
              update: { $set: { price: Legendary } },
            },
          },
        ]);
        modified = result.modifiedCount ?? 0;
      }

      res.json({ prices, modified });
    } catch (err) {
      next(err);
    }
  }
);

const pricingFormulaSchema = z.object({
  ovrReference: z.coerce.number().min(1).max(100),
  ovrExponent: z.coerce.number().min(0).max(5),
  ovrMinMult: z.coerce.number().min(0.1).max(5),
  ovrMaxMult: z.coerce.number().min(0.1).max(10),
  maxStatWeight: z.coerce.number().min(0).max(1),
  top2Weight: z.coerce.number().min(0).max(1),
  specRatePerPoint: z.coerce.number().min(0).max(1),
  maxSpecPremium: z.coerce.number().min(0).max(5),
  minPrice: z.coerce.number().int().min(1),
});

const pricingConfigUpdateSchema = z.object({
  prices: z.object({
    Common: z.coerce.number().int().min(10),
    Rare: z.coerce.number().int().min(10),
    Epic: z.coerce.number().int().min(10),
    Legendary: z.coerce.number().int().min(10),
  }),
  formula: pricingFormulaSchema,
  applyMode: z.enum(["none", "rarity_base", "formula"]).optional().default("none"),
});

router.get("/cards/pricing-config", async (_req, res, next) => {
  try {
    const cfg = await ProgressionConfigModel.findOne(
      { configKey: "default" },
      "rarityBasePrices pricingFormula"
    ).lean();
    res.json({
      prices: { ...DEFAULT_RARITY_PRICES, ...(cfg?.rarityBasePrices ?? {}) },
      formula: { ...DEFAULT_PRICING_FORMULA, ...(cfg?.pricingFormula ?? {}) },
    });
  } catch (err) {
    next(err);
  }
});

router.put(
  "/cards/pricing-config",
  validateBody(pricingConfigUpdateSchema),
  async (req, res, next) => {
    try {
      const { prices, formula, applyMode } = req.body as z.infer<
        typeof pricingConfigUpdateSchema
      >;
      if (formula.ovrMinMult > formula.ovrMaxMult) {
        throw new AppError("OVR min multiplier cannot exceed OVR max multiplier", 400);
      }

      await ProgressionConfigModel.findOneAndUpdate(
        { configKey: "default" },
        { $set: { rarityBasePrices: prices, pricingFormula: formula } },
        { upsert: true, new: true }
      );

      let modified = 0;
      if (applyMode === "rarity_base") {
        const result = await CardModel.bulkWrite([
          { updateMany: { filter: { active: true, rarity: "Common" }, update: { $set: { price: prices.Common } } } },
          { updateMany: { filter: { active: true, rarity: "Rare" }, update: { $set: { price: prices.Rare } } } },
          { updateMany: { filter: { active: true, rarity: "Epic" }, update: { $set: { price: prices.Epic } } } },
          { updateMany: { filter: { active: true, rarity: "Legendary" }, update: { $set: { price: prices.Legendary } } } },
        ]);
        modified = result.modifiedCount ?? 0;
      } else if (applyMode === "formula") {
        const cards = await CardModel.find(
          { active: true },
          "_id rarity overall attributes price"
        ).lean();
        const ops = [];
        for (const c of cards) {
          const nextPrice = computeCardPrice({
            rarity: c.rarity,
            overall: c.overall,
            attributes: c.attributes,
            rarityPrices: prices,
            formula,
          });
          if (nextPrice !== c.price) {
            ops.push({
              updateOne: {
                filter: { _id: c._id },
                update: { $set: { price: nextPrice } },
              },
            });
          }
        }
        if (ops.length > 0) {
          const result = await CardModel.bulkWrite(ops);
          modified = result.modifiedCount ?? ops.length;
        }
      }

      res.json({ prices, formula, modified });
    } catch (err) {
      next(err);
    }
  }
);

// Bots CRUD
const botSchema = z.object({
  kind: z.enum(["bot", "villain"]).optional().default("bot"),
  bannerUrl: z.string().optional().default(""),
  bio: z.string().optional().default(""),
  name: z.string().min(1),
  title: z.string().min(1),
  avatarUrl: z.string().default(""),
  difficulty: z.string().trim().min(1).max(40),
  personality: z.string().min(1).max(60),
  preferredAttribute: z.enum(["face", "ass", "kink", "breasts", "nasty", "pop"]),
  deckCardIds: z.array(z.string()).default([]),
  rewardCoins: z.number().int().min(10),
  rewardExp: z.number().int().min(10),
  maxStakeCoins: z.coerce.number().int().min(0).optional().default(0),
  dialogue: z.object({
    intro: z.string().min(1),
    onWin: z.string().min(1),
    onLose: z.string().min(1),
  }),
});

const generateBotDeckSchema = z.object({
  targetOvr: z.number().int().min(1).max(100),
  cardCount: z.number().int().min(1).max(6).default(5),
  rarities: z.array(z.enum(["Common", "Rare", "Epic", "Legendary"])).optional(),
  minOvr: z.number().int().min(1).max(100).optional(),
  maxOvr: z.number().int().min(1).max(100).optional(),
});

router.post("/bots/generate-deck", validateBody(generateBotDeckSchema), async (req, res, next) => {
  try {
    const input = req.body as z.infer<typeof generateBotDeckSchema>;
    const minOvr = input.minOvr ?? 1;
    const maxOvr = input.maxOvr ?? 100;
    if (minOvr > maxOvr) throw new AppError("Minimum OVR cannot exceed maximum OVR.", 400);
    const query: any = { active: true, overall: { $gte: minOvr, $lte: maxOvr } };
    if (input.rarities?.length) query.rarity = { $in: input.rarities };
    const pool = await CardModel.find(query).select("_id overall rarity name").lean();
    if (pool.length < input.cardCount) throw new AppError(`Only ${pool.length} eligible cards are available; ${input.cardCount} are required.`, 400);

    let best: typeof pool = [];
    let bestDifference = Number.POSITIVE_INFINITY;
    // Randomized candidate sampling gives a varied deck while keeping generation bounded.
    for (let attempt = 0; attempt < 5000; attempt += 1) {
      const shuffled = [...pool];
      for (let i = shuffled.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const candidate = shuffled.slice(0, input.cardCount);
      const average = candidate.reduce((sum, card) => sum + card.overall, 0) / candidate.length;
      const difference = Math.abs(average - input.targetOvr);
      if (difference < bestDifference) {
        best = candidate;
        bestDifference = difference;
        if (difference === 0) break;
      }
    }
    const averageOvr = Math.round(best.reduce((sum, card) => sum + card.overall, 0) / best.length);
    res.json({ deckCardIds: best.map((card) => card._id.toString()), cards: best.map((card) => ({ id: card._id.toString(), name: card.name, overall: card.overall, rarity: card.rarity })), averageOvr, difference: Number((averageOvr - input.targetOvr).toFixed(2)) });
  } catch (err) {
    next(err);
  }
});

router.post("/bots", validateBody(botSchema), async (req, res, next) => {
  try {
    const bot = await BotModel.create({ ...req.body, active: true });
    res.status(201).json({ bot: formatBot(bot) });
  } catch (err) {
    next(err);
  }
});

router.patch(
  "/bots/:id",
  validateBody(botSchema.partial()),
  async (req, res, next) => {
    try {
      const existing = await BotModel.findById(req.params.id);
      if (!existing) throw new AppError("Bot not found", 404);

      const bot = await BotModel.findByIdAndUpdate(req.params.id, req.body, {
        new: true,
      });
      if (!bot) throw new AppError("Bot not found", 404);

      void cleanupReplacedMediaUrls(
        [
          existing.avatarUrl,
          existing.bannerUrl,
          existing.winVideoUrl,
          existing.loseVideoUrl,
        ],
        [
          bot.avatarUrl,
          bot.bannerUrl,
          bot.winVideoUrl,
          bot.loseVideoUrl,
        ]
      );

      res.json({ bot: formatBot(bot) });
    } catch (err) {
      next(err);
    }
  }
);

router.delete("/bots/:id", async (req, res, next) => {
  try {
    const bot = await BotModel.findByIdAndUpdate(
      req.params.id,
      { active: false },
      { new: true }
    );
    if (!bot) throw new AppError("Bot not found", 404);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// Stories CRUD (Admin Story & Dialogue Builder)
const storySchema = z.object({
  chapterNumber: z.number().int().min(1),
  title: z.string().min(1),
  subtitle: z.string().min(1),
  thumbnailUrl: z.string().optional().default(""),
  backgroundUrl: z.string().optional().default(""),
  botId: z.string().min(1),
  unlockLevel: z.number().int().min(1).default(1),
  rewardCoins: z.number().int().min(0),
  rewardExp: z.number().int().min(0),
  rewardCardId: z.string().optional(),
  nodes: z
    .array(
      z.object({
        id: z.string().min(1),
        type: z.enum(["dialogue", "battle", "end"]).optional().default("dialogue"),
        speaker: z.string().min(1),
        mood: z.string().default("confident"),
        text: z.string().min(1),
        sceneImageUrl: z.string().optional().default(""),
        autoNextNodeId: z.string().optional().default(""),
        choices: z
          .array(
            z.object({
              label: z.string().min(1),
              nextNodeId: z.string().min(1),
              fetish: z.string().optional().default("any"),
            })
          )
          .default([]),
      })
    )
    .min(1),
  specialDialogues: z
    .array(
      z.object({
        fetish: z.string().default("any"),
        personality: z.string().default("any"),
        text: z.string().min(1),
      })
    )
    .optional()
    .default([]),
  published: z.boolean().default(true),
});

router.get("/stories", async (_req, res, next) => {
  try {
    const stories = await StoryModel.find().sort({ chapterNumber: 1 });
    res.json({
      stories: stories.map((s) => ({
        id: s._id.toString(),
        chapterNumber: s.chapterNumber,
        title: s.title,
        subtitle: s.subtitle,
        thumbnailUrl: s.thumbnailUrl ?? "",
        backgroundUrl: s.backgroundUrl ?? "",
        botId: s.botId.toString(),
        unlockLevel: s.unlockLevel,
        rewardCoins: s.rewardCoins,
        rewardExp: s.rewardExp,
        nodes: s.nodes,
        specialDialogues: s.specialDialogues ?? [],
        published: s.published,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post("/stories", validateBody(storySchema), async (req, res, next) => {
  try {
    const story = await StoryModel.create(req.body);
    res.status(201).json({
      story: {
        id: story._id.toString(),
        chapterNumber: story.chapterNumber,
        title: story.title,
        subtitle: story.subtitle,
        thumbnailUrl: story.thumbnailUrl ?? "",
        backgroundUrl: story.backgroundUrl ?? "",
        botId: story.botId.toString(),
        unlockLevel: story.unlockLevel,
        rewardCoins: story.rewardCoins,
        rewardExp: story.rewardExp,
        nodes: story.nodes,
        specialDialogues: story.specialDialogues ?? [],
        published: story.published,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.patch(
  "/stories/:id",
  validateBody(storySchema.partial()),
  async (req, res, next) => {
    try {
      const story = await StoryModel.findByIdAndUpdate(req.params.id, req.body, {
        new: true,
      });
      if (!story) throw new AppError("Story not found", 404);
      res.json({
        story: {
          id: story._id.toString(),
          chapterNumber: story.chapterNumber,
          title: story.title,
          subtitle: story.subtitle,
          thumbnailUrl: story.thumbnailUrl ?? "",
          backgroundUrl: story.backgroundUrl ?? "",
          botId: story.botId.toString(),
          unlockLevel: story.unlockLevel,
          rewardCoins: story.rewardCoins,
          rewardExp: story.rewardExp,
          nodes: story.nodes,
          specialDialogues: story.specialDialogues ?? [],
          published: story.published,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.delete("/stories/:id", async (req, res, next) => {
  try {
    await StoryModel.findByIdAndDelete(req.params.id);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// Dialogue Templates CRUD
const dialogueTemplateSchema = z.object({
  trigger: z.enum([
    "match_start",
    "round_win",
    "round_loss",
    "round_draw",
    "card_destroyed",
    "match_win",
    "match_loss",
    "end_story_win",
    "end_story_loss",
  ]),
  personality: z.string().default("any"),
  attribute: z.enum(["any", "face", "ass", "kink", "breasts", "nasty", "pop"]),
  fetish: z.string().default("any"),
  templateText: z.string().min(3),
});

router.post(
  "/dialogue",
  validateBody(dialogueTemplateSchema),
  async (req, res, next) => {
    try {
      const t = await DialogueTemplateModel.create(req.body);
      res.status(201).json({
        template: {
          id: t._id.toString(),
          trigger: t.trigger,
          personality: t.personality,
          attribute: t.attribute,
          fetish: t.fetish ?? "any",
          templateText: t.templateText,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  "/dialogue/:id",
  validateBody(dialogueTemplateSchema.partial()),
  async (req, res, next) => {
    try {
      const t = await DialogueTemplateModel.findByIdAndUpdate(
        req.params.id,
        req.body,
        { new: true }
      );
      if (!t) throw new AppError("Dialogue template not found", 404);
      res.json({
        template: {
          id: t._id.toString(),
          trigger: t.trigger,
          personality: t.personality,
          attribute: t.attribute,
          fetish: t.fetish ?? "any",
          templateText: t.templateText,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// Fetishes CRUD
const fetishSchema = z.object({
  name: z.string().min(1).max(60).trim(),
  description: z.string().min(1).max(200).trim(),
});

router.post(
  "/fetishes",
  validateBody(fetishSchema),
  async (req, res, next) => {
    try {
      const f = await FetishModel.create({ ...req.body, active: true });
      res.status(201).json({
        fetish: { id: f._id.toString(), name: f.name, description: f.description },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  "/fetishes/:id",
  validateBody(fetishSchema.partial()),
  async (req, res, next) => {
    try {
      const f = await FetishModel.findByIdAndUpdate(req.params.id, req.body, {
        new: true,
      });
      if (!f) throw new AppError("Fetish not found", 404);
      res.json({
        fetish: { id: f._id.toString(), name: f.name, description: f.description },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.delete("/fetishes/:id", async (req, res, next) => {
  try {
    await FetishModel.findByIdAndDelete(req.params.id);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

router.delete("/dialogue/:id", async (req, res, next) => {
  try {
    await DialogueTemplateModel.findByIdAndDelete(req.params.id);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// Personalities CRUD
const personalitySchema = z.object({
  name: z.string().min(1).max(60).trim(),
  description: z.string().max(200).trim().optional().default(""),
});

router.post(
  "/personalities",
  validateBody(personalitySchema),
  async (req, res, next) => {
    try {
      const p = await PersonalityModel.create({
        name: req.body.name.toLowerCase(),
        description: req.body.description,
        active: true,
      });
      res.status(201).json({
        personality: {
          id: p._id.toString(),
          name: p.name,
          description: p.description,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  "/personalities/:id",
  validateBody(personalitySchema.partial()),
  async (req, res, next) => {
    try {
      const update = { ...req.body };
      if (typeof update.name === "string") update.name = update.name.toLowerCase();
      const p = await PersonalityModel.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true });
      if (!p) throw new AppError("Personality not found", 404);
      res.json({ personality: { id: p._id.toString(), name: p.name, description: p.description } });
    } catch (err) { next(err); }
  }
);

router.delete("/personalities/:id", async (req, res, next) => {
  try {
    await PersonalityModel.findByIdAndDelete(req.params.id);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// Daily Contracts Objective Templates CRUD
const objectiveTemplateSchema = z.object({
  title: z.string().min(1).max(120).trim(),
  description: z.string().min(1).max(300).trim(),
  type: z.enum(OBJECTIVE_EVENT_TYPES),
  difficulty: z.enum(["easy", "medium", "hard"]),
  target: z.coerce.number().int().min(1).max(100),
  reward: z.object({
    gold: z.coerce.number().int().min(0).max(10000),
    exp: z.coerce.number().int().min(0).max(10000),
  }),
  active: z.boolean().optional().default(true),
  conditions: z
    .object({
      uniqueCards: z.boolean().optional(),
      minRarity: z.enum(["Rare", "Epic", "Legendary"]).optional(),
      exactRarity: z.enum(["Common"]).optional(),
      battleMode: z.string().optional(),
      uniqueModes: z.boolean().optional(),
    })
    .optional(),
});

router.get("/daily-contracts/templates", async (_req, res, next) => {
  try {
    const templates = await ObjectiveTemplateModel.find().sort({
      difficulty: 1,
      createdAt: 1,
    });
    res.json({
      templates: templates.map((t) => ({
        id: t._id.toString(),
        title: t.title,
        description: t.description,
        type: t.type,
        difficulty: t.difficulty,
        target: t.target,
        reward: t.reward,
        active: t.active,
        conditions: t.conditions,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/daily-contracts/templates",
  validateBody(objectiveTemplateSchema),
  async (req, res, next) => {
    try {
      const t = await ObjectiveTemplateModel.create(req.body);
      res.status(201).json({
        template: {
          id: t._id.toString(),
          title: t.title,
          description: t.description,
          type: t.type,
          difficulty: t.difficulty,
          target: t.target,
          reward: t.reward,
          active: t.active,
          conditions: t.conditions,
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.patch(
  "/daily-contracts/templates/:id",
  validateBody(objectiveTemplateSchema.partial()),
  async (req, res, next) => {
    try {
      const t = await ObjectiveTemplateModel.findByIdAndUpdate(
        req.params.id,
        req.body,
        { new: true }
      );
      if (!t) throw new AppError("Objective template not found", 404);
      res.json({
        template: {
          id: t._id.toString(),
          title: t.title,
          description: t.description,
          type: t.type,
          difficulty: t.difficulty,
          target: t.target,
          reward: t.reward,
          active: t.active,
          conditions: t.conditions,
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.delete("/daily-contracts/templates/:id", async (req, res, next) => {
  try {
    const deleted = await ObjectiveTemplateModel.findByIdAndDelete(
      req.params.id
    );
    if (!deleted) throw new AppError("Objective template not found", 404);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});


// Avatar catalogue management
const avatarSchema = z.object({
  name: z.string().min(1).max(80).trim(),
  imageUrl: z.string().min(1).max(2000),
  description: z.string().max(240).optional().default(""),
  price: z.coerce.number().int().min(0).default(0),
  featured: z.boolean().optional().default(false),
  active: z.boolean().optional().default(true),
});
router.get("/avatars", async (_req, res, next) => {
  try {
    const avatars = await AvatarModel.find().sort({ createdAt: -1 });
    res.json({ avatars: avatars.map((a) => ({ id: a._id.toString(), name: a.name, imageUrl: a.imageUrl, description: a.description, price: a.price, featured: a.featured, active: a.active })) });
  } catch (err) { next(err); }
});
router.post("/avatars", validateBody(avatarSchema), async (req, res, next) => {
  try {
    const avatar = await AvatarModel.create(req.body);
    res.status(201).json({ avatar: { id: avatar._id.toString(), name: avatar.name, imageUrl: avatar.imageUrl, description: avatar.description, price: avatar.price, featured: avatar.featured, active: avatar.active } });
  } catch (err) { next(err); }
});
router.patch("/avatars/:id", validateBody(avatarSchema.partial()), async (req, res, next) => {
  try {
    const avatar = await AvatarModel.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });
    if (!avatar) throw new AppError("Avatar not found", 404);
    res.json({ avatar: { id: avatar._id.toString(), name: avatar.name, imageUrl: avatar.imageUrl, description: avatar.description, price: avatar.price, featured: avatar.featured, active: avatar.active } });
  } catch (err) { next(err); }
});
router.delete("/avatars/:id", async (req, res, next) => {
  try {
    const avatar = await AvatarModel.findByIdAndUpdate(req.params.id, { active: false }, { new: true });
    if (!avatar) throw new AppError("Avatar not found", 404);
    res.json({ deleted: true });
  } catch (err) { next(err); }
});

// Card pack management
const packSchema = z.object({
  name: z.string().min(1).max(80).trim(),
  tier: z.enum(["Common", "Rare", "Epic", "Legendary"]),
  description: z.string().max(240).optional().default(""),
  imageUrl: z.string().max(2000).optional().default(""),
  price: z.coerce.number().int().min(0),
  active: z.boolean().optional().default(true),
  cardPoolIds: z.array(z.string()).optional().default([]),
});
router.get("/packs", async (_req, res, next) => {
  try {
    const packs = await CardPackModel.find().sort({ price: 1 });
    res.json({ packs: packs.map((p) => ({ id: p._id.toString(), name: p.name, tier: p.tier, description: p.description, imageUrl: p.imageUrl, price: p.price, active: p.active, cardPoolIds: p.cardPoolIds.map(String) })) });
  } catch (err) { next(err); }
});
router.post("/packs", validateBody(packSchema), async (req, res, next) => {
  try {
    const pack = await CardPackModel.create({ ...req.body, cardPoolIds: req.body.cardPoolIds });
    res.status(201).json({ pack: { id: pack._id.toString(), name: pack.name, tier: pack.tier, description: pack.description, imageUrl: pack.imageUrl, price: pack.price, active: pack.active, cardPoolIds: pack.cardPoolIds.map(String) } });
  } catch (err) { next(err); }
});
router.patch("/packs/:id", validateBody(packSchema.partial()), async (req, res, next) => {
  try {
    const pack = await CardPackModel.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });
    if (!pack) throw new AppError("Pack not found", 404);
    res.json({ pack: { id: pack._id.toString(), name: pack.name, tier: pack.tier, description: pack.description, imageUrl: pack.imageUrl, price: pack.price, active: pack.active, cardPoolIds: pack.cardPoolIds.map(String) } });
  } catch (err) { next(err); }
});
router.delete("/packs/:id", async (req, res, next) => {
  try {
    const pack = await CardPackModel.findByIdAndUpdate(req.params.id, { active: false }, { new: true });
    if (!pack) throw new AppError("Pack not found", 404);
    res.json({ deleted: true });
  } catch (err) { next(err); }
});

type UsedAssetEntry = {
  url: string;
  source: string;
  entityName: string;
  entityId: string;
  field: string;
  mediaKind: "image" | "video" | "audio" | "other";
  isBackblaze: boolean;
  b2Key: string | null;
};

function guessMediaKind(url: string, field: string): "image" | "video" | "audio" | "other" {
  const lower = url.toLowerCase().split("?")[0];
  if (/\.(mp4|webm|mov|m4v)$/.test(lower) || /video/i.test(field)) return "video";
  if (/\.(mp3|wav|ogg|m4a|aac)$/.test(lower) || /music|sound|audio/i.test(field)) return "audio";
  if (/\.(jpg|jpeg|png|webp|gif|avif|svg)$/.test(lower) || /portrait|avatar|banner|icon|image|background|thumbnail|animation/i.test(field)) {
    return "image";
  }
  return "other";
}

router.get("/assets", async (_req, res, next) => {
  try {
    const [
      b2Result,
      cards,
      bots,
      stories,
      avatars,
      packs,
      seasons,
      gangStages,
      gangEnemies,
      gangCards,
      progression,
    ] = await Promise.all([
      listBackblazeMedia()
        .then((files) => ({ files, error: null as string | null }))
        .catch((err: unknown) => ({
          files: [],
          error: err instanceof Error ? err.message : "Failed to list Backblaze files",
        })),
      CardModel.find({}, "name portraitUrl winVideoUrl loseVideoUrl winVideoUrls loseVideoUrls").lean(),
      BotModel.find({}, "name avatarUrl bannerUrl winVideoUrl loseVideoUrl").lean(),
      StoryModel.find({}, "title thumbnailUrl backgroundUrl nodes.id nodes.sceneImageUrl").lean(),
      AvatarModel.find({}, "name imageUrl").lean(),
      CardPackModel.find({}, "name imageUrl").lean(),
      SeasonModel.find({}, "name bannerUrl iconUrl encounters").lean(),
      GangStageModel.find({}, "name backgroundUrl").lean(),
      GangEnemyModel.find({}, "name animations").lean(),
      GangCardConfigModel.find({}, "cardId animations").populate("cardId", "name").lean(),
      ProgressionConfigModel.findOne({ configKey: "default" }, "scenes").lean(),
    ]);

    const usedAssets: UsedAssetEntry[] = [];
    const pushAsset = (
      rawUrl: unknown,
      source: string,
      entityName: string,
      entityId: string,
      field: string
    ) => {
      if (typeof rawUrl !== "string") return;
      const url = rawUrl.trim();
      if (!url) return;
      const b2Key = extractBackblazeObjectKey(url);
      usedAssets.push({
        url,
        source,
        entityName: entityName || entityId,
        entityId,
        field,
        mediaKind: guessMediaKind(url, field),
        isBackblaze: Boolean(b2Key),
        b2Key,
      });
    };

    for (const c of cards) {
      const id = String(c._id);
      pushAsset(c.portraitUrl, "Cards", c.name, id, "portraitUrl");
      pushAsset(c.winVideoUrl, "Cards", c.name, id, "winVideoUrl");
      pushAsset(c.loseVideoUrl, "Cards", c.name, id, "loseVideoUrl");
      (c.winVideoUrls ?? []).forEach((u, i) => pushAsset(u, "Cards", c.name, id, `winVideoUrls[${i}]`));
      (c.loseVideoUrls ?? []).forEach((u, i) => pushAsset(u, "Cards", c.name, id, `loseVideoUrls[${i}]`));
    }

    for (const b of bots) {
      const id = String(b._id);
      pushAsset(b.avatarUrl, "Bots", b.name, id, "avatarUrl");
      pushAsset(b.bannerUrl, "Bots", b.name, id, "bannerUrl");
      pushAsset(b.winVideoUrl, "Bots", b.name, id, "winVideoUrl");
      pushAsset(b.loseVideoUrl, "Bots", b.name, id, "loseVideoUrl");
    }

    for (const s of stories) {
      const id = String(s._id);
      pushAsset(s.thumbnailUrl, "Stories", s.title, id, "thumbnailUrl");
      pushAsset(s.backgroundUrl, "Stories", s.title, id, "backgroundUrl");
      for (const n of s.nodes ?? []) {
        pushAsset(n.sceneImageUrl, "Stories", s.title, id, `node:${n.id}.sceneImageUrl`);
      }
    }

    for (const a of avatars) {
      pushAsset(a.imageUrl, "Avatars", a.name, String(a._id), "imageUrl");
    }

    for (const p of packs) {
      pushAsset(p.imageUrl, "Packs", p.name, String(p._id), "imageUrl");
    }

    for (const se of seasons) {
      const id = String(se._id);
      pushAsset(se.bannerUrl, "Seasons", se.name, id, "bannerUrl");
      pushAsset(se.iconUrl, "Seasons", se.name, id, "iconUrl");
      for (const enc of se.encounters ?? []) {
        const scenes = enc.storyScenes;
        if (!scenes) continue;
        for (const key of ["firstEncounter", "firstLoss", "firstVictory"] as const) {
          const sc = scenes[key];
          if (!sc) continue;
          const prefix = `${enc.name} (${key})`;
          pushAsset(sc.backgroundUrl, "Seasons", se.name, id, `${prefix}.backgroundUrl`);
          pushAsset(sc.portraitUrl, "Seasons", se.name, id, `${prefix}.portraitUrl`);
          pushAsset(sc.musicUrl, "Seasons", se.name, id, `${prefix}.musicUrl`);
          pushAsset(sc.soundUrl, "Seasons", se.name, id, `${prefix}.soundUrl`);
          for (const n of sc.nodes ?? []) {
            pushAsset(n.portraitUrl, "Seasons", se.name, id, `${prefix}.node:${n.id}.portraitUrl`);
          }
        }
      }
    }

    for (const st of gangStages) {
      pushAsset(st.backgroundUrl, "Gang Stages", st.name, String(st._id), "backgroundUrl");
    }

    for (const en of gangEnemies) {
      const id = String(en._id);
      pushAsset(en.animations?.walk, "Gang Enemies", en.name, id, "animations.walk");
      pushAsset(en.animations?.attack, "Gang Enemies", en.name, id, "animations.attack");
      pushAsset(en.animations?.hit, "Gang Enemies", en.name, id, "animations.hit");
      pushAsset(en.animations?.special, "Gang Enemies", en.name, id, "animations.special");
    }

    for (const gc of gangCards) {
      const populatedCard = gc.cardId as unknown as { _id?: unknown; name?: string } | null;
      const cardName = populatedCard?.name || String(gc.cardId);
      const id = String(gc._id);
      pushAsset(gc.animations?.idle, "Gang Cards", cardName, id, "animations.idle");
      pushAsset(gc.animations?.attack, "Gang Cards", cardName, id, "animations.attack");
    }

    for (const sc of progression?.scenes ?? []) {
      pushAsset(sc.assetUrl, "Progression Scenes", sc.name, sc.sceneId, `${sc.category} (Lv ${sc.requiredCardLevel})`);
    }

    const usedB2Keys = new Set(usedAssets.map((a) => a.b2Key).filter((k): k is string => Boolean(k)));
    const b2Files = b2Result.files.map((f) => ({
      ...f,
      inUse: usedB2Keys.has(f.fileName),
    }));

    res.json({
      b2Files,
      b2Error: b2Result.error,
      usedAssets,
    });
  } catch (err) {
    next(err);
  }
});

const deleteB2FileSchema = z.object({
  fileName: z.string().min(1),
  fileId: z.string().min(1),
});

router.delete("/assets/b2", validateBody(deleteB2FileSchema), async (req, res, next) => {
  try {
    const { fileName, fileId } = req.body as z.infer<typeof deleteB2FileSchema>;
    await deleteBackblazeFileVersion(fileName, fileId);
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// ── TPDB Proxy (keeps TPDB API key & requests on the backend) ──
const TPDB_BASE_URL = "https://api.theporndb.net";

function resolveTpdbToken(req: express.Request): string {
  const headerToken = typeof req.headers["x-tpdb-token"] === "string"
    ? req.headers["x-tpdb-token"].trim()
    : "";
  const serverKey = (
    env.tpdbApiKey ||
    process.env.TPDB_API_KEY ||
    process.env.TPDB_TOKEN ||
    ""
  ).trim();
  return serverKey || headerToken;
}

async function proxyTpdbRequest(
  token: string,
  path: string,
  method: "GET" | "POST" = "GET",
  body?: unknown
) {
  if (!token) {
    throw new AppError(
      "TPDB_API_KEY is not configured on the backend (and no fallback token was provided).",
      400
    );
  }
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
    },
    ...(method === "POST" && body !== undefined
      ? { body: typeof body === "string" ? body : JSON.stringify(body) }
      : {}),
  };
  const resp = await fetch(`${TPDB_BASE_URL}${normalizedPath}`, init);
  const text = await resp.text();
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: resp.status, ok: resp.ok, statusText: resp.statusText, data };
}

router.get("/tpdb/status", (_req, res) => {
  res.json({ configured: Boolean(env.tpdbApiKey.trim()) });
});

router.get("/tpdb/performers", async (req, res, next) => {
  try {
    const q = String(req.query.q ?? "").trim();
    if (!q) throw new AppError("Search query 'q' is required", 400);
    const perPage = Math.min(50, Math.max(1, Number(req.query.per_page ?? 10) || 10));
    const result = await proxyTpdbRequest(
      resolveTpdbToken(req),
      `/performers?q=${encodeURIComponent(q)}&per_page=${perPage}`
    );
    if (!result.ok) {
      throw new AppError(`TPDB API returned ${result.status}`, result.status);
    }
    res.json(result.data);
  } catch (err) {
    next(err);
  }
});

router.get("/tpdb/performers/:id", async (req, res, next) => {
  try {
    const id = encodeURIComponent(String(req.params.id ?? "").trim());
    const result = await proxyTpdbRequest(resolveTpdbToken(req), `/performers/${id}`);
    if (!result.ok) {
      throw new AppError(`TPDB API returned ${result.status}`, result.status);
    }
    res.json(result.data);
  } catch (err) {
    next(err);
  }
});

router.get("/tpdb/scenes", async (req, res, next) => {
  try {
    const q = String(req.query.q ?? "").trim();
    if (!q) throw new AppError("Search query 'q' is required", 400);
    const perPage = Math.min(50, Math.max(1, Number(req.query.per_page ?? 25) || 25));
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const result = await proxyTpdbRequest(
      resolveTpdbToken(req),
      `/scenes?q=${encodeURIComponent(q)}&per_page=${perPage}&page=${page}`
    );
    if (!result.ok) {
      throw new AppError(`TPDB API returned ${result.status}`, result.status);
    }
    res.json(result.data);
  } catch (err) {
    next(err);
  }
});

const tpdbProxySchema = z.object({
  method: z.enum(["GET", "POST"]).default("GET"),
  path: z.string().min(1),
  body: z.unknown().optional(),
});

router.post("/tpdb/request", validateBody(tpdbProxySchema), async (req, res, next) => {
  try {
    const { method, path, body } = req.body as z.infer<typeof tpdbProxySchema>;
    const trimmed = path.trim();
    if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("://")) {
      throw new AppError("Invalid TPDB relative path", 400);
    }
    const result = await proxyTpdbRequest(resolveTpdbToken(req), trimmed, method, body);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export const adminRouter = router;
