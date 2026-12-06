import { Router } from "express";
import { BotModel, formatBot } from "./bot.model.js";

const router = Router();

router.get("/", async (_req, res, next) => {
  try {
    const bots = await BotModel.find({ active: true }).sort({ rewardCoins: 1 });
    res.json({ bots: bots.map(formatBot) });
  } catch (err) {
    next(err);
  }
});

export const botsRouter = router;
