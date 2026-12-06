import express, { Router } from "express";
import { z } from "zod";
import { requireAdmin, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import {
  calculatePerformerStats,
  computeOverall,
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
import {
  deleteMediaFromBackblazeByUrl,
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
  async (req, res) => {
    const result = calculatePerformerStats(req.body);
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

// Bots CRUD
const botSchema = z.object({
  kind: z.enum(["bot", "villain"]).optional().default("bot"),
  bannerUrl: z.string().optional().default(""),
  bio: z.string().optional().default(""),
  name: z.string().min(1),
  title: z.string().min(1),
  avatarUrl: z.string().default(""),
  difficulty: z.enum(["rookie", "pro", "boss"]),
  personality: z.string().min(1).max(60),
  preferredAttribute: z.enum(["face", "ass", "kink", "breasts", "nasty", "pop"]),
  deckCardIds: z.array(z.string()).default([]),
  rewardCoins: z.number().int().min(10),
  rewardExp: z.number().int().min(10),
  dialogue: z.object({
    intro: z.string().min(1),
    onWin: z.string().min(1),
    onLose: z.string().min(1),
  }),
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
        speaker: z.string().min(1),
        mood: z.string().default("confident"),
        text: z.string().min(1),
        sceneImageUrl: z.string().optional().default(""),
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

export const adminRouter = router;
