import { Router } from "express";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import {
  claimContractReward,
  claimDailyBonus,
  formatAssignment,
  getDailyContractHistory,
  getOrAssignDailyContracts,
} from "./dailyContracts.service.js";

const router = Router();
router.use(requireAuth);

router.get("/", async (req: AuthedRequest, res, next) => {
  try {
    const doc = await getOrAssignDailyContracts(req.auth!.userId);
    res.json({ assignment: formatAssignment(doc) });
  } catch (err) {
    next(err);
  }
});

router.get("/history", async (req: AuthedRequest, res, next) => {
  try {
    const limit = Number(req.query.limit ?? 14);
    const history = await getDailyContractHistory(
      req.auth!.userId,
      Number.isFinite(limit) ? limit : 14
    );
    res.json({ history });
  } catch (err) {
    next(err);
  }
});

router.post("/bonus/claim", async (req: AuthedRequest, res, next) => {
  try {
    const result = await claimDailyBonus(req.auth!.userId);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post("/:contractId/claim", async (req: AuthedRequest, res, next) => {
  try {
    const result = await claimContractReward(
      req.auth!.userId,
      String(req.params.contractId)
    );
    res.json(result);
  } catch (err) {
    next(err);
  }
});

export const dailyContractsRouter = router;
