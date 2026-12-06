import { Router } from "express";
import { CardModel, formatCard } from "./card.model.js";

const router = Router();

router.get("/", async (_req, res, next) => {
  try {
    const cards = await CardModel.find({ active: true }).sort({ overall: -1 });
    res.json({ cards: cards.map(formatCard) });
  } catch (err) {
    next(err);
  }
});

export const cardsRouter = router;
