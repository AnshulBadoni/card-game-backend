import { Router } from "express";
import { DialogueTemplateModel } from "./dialogue.model.js";
import { PersonalityModel } from "./personality.model.js";

const router = Router();

const DEFAULT_PERSONALITIES = [
  { name: "aggressive", description: "Bold, dominant, picks highest stats." },
  { name: "balanced", description: "Adaptive mix of steady and risky plays." },
  { name: "tactical", description: "Calculated, counters with minimal waste." },
];

router.get("/", async (_req, res, next) => {
  try {
    const templates = await DialogueTemplateModel.find().sort({ trigger: 1 });
    res.json({
      templates: templates.map((t) => ({
        id: t._id.toString(),
        trigger: t.trigger,
        personality: t.personality,
        attribute: t.attribute,
        fetish: t.fetish ?? "any",
        templateText: t.templateText,
      })),
    });
  } catch (err) {
    next(err);
  }
});

router.get("/personalities", async (_req, res, next) => {
  try {
    let list = await PersonalityModel.find({ active: true }).sort({ name: 1 });
    if (list.length === 0) {
      await PersonalityModel.insertMany(DEFAULT_PERSONALITIES);
      list = await PersonalityModel.find({ active: true }).sort({ name: 1 });
    }
    res.json({
      personalities: list.map((p) => ({
        id: p._id.toString(),
        name: p.name,
        description: p.description,
      })),
    });
  } catch (err) {
    next(err);
  }
});

export const dialogueRouter = router;
