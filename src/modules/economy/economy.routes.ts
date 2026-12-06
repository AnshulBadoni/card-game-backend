import { Router } from "express";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { EconomyTransactionModel } from "./transaction.model.js";

const router = Router();

router.get("/transactions", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const txs = await EconomyTransactionModel.find({ userId: req.auth!.userId })
      .sort({ createdAt: -1 })
      .limit(50);

    res.json({
      transactions: txs.map((tx) => ({
        id: tx._id.toString(),
        type: tx.type,
        cardName: tx.cardName ?? tx.description,
        description: tx.description,
        amount: Math.abs(tx.amount),
        signedAmount: tx.amount,
        balanceAfter: tx.balanceAfter,
        timestamp: tx.createdAt.toLocaleTimeString(),
        createdAt: tx.createdAt.toISOString(),
      })),
    });
  } catch (err) {
    next(err);
  }
});

export const economyRouter = router;
