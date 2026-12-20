import { Router } from "express";
import { z } from "zod";
import { AuthedRequest, requireAdmin, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { withOptionalTransaction } from "../../utils/transaction.js";
import { CardModel } from "../cards/card.model.js";
import { EconomyTransactionModel } from "../economy/transaction.model.js";
import { InventoryModel } from "../inventory/inventory.model.js";
import { computeLevelFromExp, sanitizeUser, UserModel } from "../users/user.model.js";
import { PvpMatchModel } from "../pvp/pvp.model.js";
import { ITournament, ITournamentMatch, TournamentModel } from "./tournament.model.js";

const router = Router();
router.use(requireAuth);

const createTournamentSchema = z.object({
  title: z.string().trim().min(2).max(80),
  description: z.string().max(240).optional().default(""),
  format: z.enum(["bo1", "bo3", "bo5"]).default("bo1"),
  mode: z.enum(["quick_duel", "best_of_five", "team"]).default("quick_duel"),
  maxParticipants: z.union([z.literal(4), z.literal(8), z.literal(16)]).default(8),
  minLevel: z.coerce.number().int().min(1).default(1),
  entryFeeCoins: z.coerce.number().int().min(0).default(100),
  prizePoolCoins: z.coerce.number().int().min(0).default(1000),
  prizePoolShards: z.coerce.number().int().min(0).default(30),
  startsAt: z.string().optional(),
});

function buildInitialBracket(tournament: ITournament): ITournamentMatch[] {
  const sorted = [...tournament.participants].sort((a, b) => b.rating - a.rating);
  sorted.forEach((p, i) => {
    p.seed = i + 1;
  });

  const size = tournament.maxParticipants;
  const totalRounds = Math.log2(size);
  const bracket: ITournamentMatch[] = [];

  for (let i = 0; i < size / 2; i++) {
    const p1 = sorted[i * 2];
    const p2 = sorted[i * 2 + 1];
    if (p1 && p2) {
      bracket.push({
        round: 1,
        matchIndex: i,
        player1Id: p1.userId,
        player2Id: p2.userId,
        player1Name: p1.username,
        player2Name: p2.username,
        status: "pending",
      });
    } else if (p1 && !p2) {
      bracket.push({
        round: 1,
        matchIndex: i,
        player1Id: p1.userId,
        player2Id: null,
        player1Name: p1.username,
        player2Name: "BYE",
        winnerId: p1.userId,
        status: "bye",
      });
    } else {
      bracket.push({
        round: 1,
        matchIndex: i,
        status: "bye",
      });
    }
  }

  for (let r = 2; r <= totalRounds; r++) {
    const count = size / Math.pow(2, r);
    for (let i = 0; i < count; i++) {
      bracket.push({
        round: r,
        matchIndex: i,
        status: "pending",
      });
    }
  }

  return bracket;
}

async function syncTournamentBracket(tournament: ITournament): Promise<ITournament> {
  if (tournament.status !== "active") return tournament;

  let changed = false;
  const pvpIds = tournament.bracket
    .map((m) => m.pvpMatchId)
    .filter((id): id is NonNullable<typeof id> => Boolean(id));

  if (pvpIds.length > 0) {
    const pvpMatches = await PvpMatchModel.find({
      _id: { $in: pvpIds },
      status: "completed",
    });
    const pvpMap = new Map(pvpMatches.map((m) => [m._id.toString(), m]));

    for (const m of tournament.bracket) {
      if (m.status === "active" && m.pvpMatchId) {
        const pvp = pvpMap.get(m.pvpMatchId.toString());
        if (pvp && pvp.winner) {
          const winnerId =
            pvp.winner === "player2" ? m.player2Id : m.player1Id;
          const loserId =
            pvp.winner === "player2" ? m.player1Id : m.player2Id;
          m.winnerId = winnerId ?? m.player1Id;
          m.status = "completed";
          changed = true;
          for (const p of tournament.participants) {
            if (winnerId && p.userId.toString() === winnerId.toString()) p.wins += 1;
            if (loserId && p.userId.toString() === loserId.toString()) p.eliminated = true;
          }
        }
      }
    }
  }

  // Advance completed/bye winners to next round
  const totalRounds = Math.log2(tournament.maxParticipants);
  for (let r = 1; r < totalRounds; r++) {
    const roundMatches = tournament.bracket.filter((m) => m.round === r);
    for (const m of roundMatches) {
      if ((m.status === "completed" || m.status === "bye") && m.winnerId) {
        const nextIdx = Math.floor(m.matchIndex / 2);
        const nextMatch = tournament.bracket.find(
          (nm) => nm.round === r + 1 && nm.matchIndex === nextIdx
        );
        if (nextMatch) {
          const winnerParticipant = tournament.participants.find(
            (p) => p.userId.toString() === m.winnerId!.toString()
          );
          if (m.matchIndex % 2 === 0 && !nextMatch.player1Id) {
            nextMatch.player1Id = m.winnerId;
            nextMatch.player1Name = winnerParticipant?.username ?? "";
            changed = true;
          } else if (m.matchIndex % 2 === 1 && !nextMatch.player2Id) {
            nextMatch.player2Id = m.winnerId;
            nextMatch.player2Name = winnerParticipant?.username ?? "";
            changed = true;
          }
        }
      }
    }
  }

  // Check if final match is completed
  const finalMatch = tournament.bracket.find((m) => m.round === totalRounds && m.matchIndex === 0);
  if (finalMatch && finalMatch.status === "completed" && finalMatch.winnerId && !tournament.rewardsDistributed) {
    tournament.status = "completed";
    tournament.winnerId = finalMatch.winnerId;
    const winP = tournament.participants.find(
      (p) => p.userId.toString() === finalMatch.winnerId!.toString()
    );
    tournament.winnerName = winP?.username ?? "Champion";
    tournament.rewardsDistributed = true;
    changed = true;

    const winnerUser = await UserModel.findByIdAndUpdate(
      finalMatch.winnerId,
      {
        $inc: {
          coins: tournament.prizePoolCoins,
          shards: tournament.prizePoolShards,
          tournamentWins: 1,
        },
      },
      { new: true }
    );
    if (winnerUser && tournament.prizePoolCoins > 0) {
      await EconomyTransactionModel.create({
        userId: winnerUser._id,
        type: "battle_reward",
        amount: tournament.prizePoolCoins,
        balanceAfter: winnerUser.coins,
        description: `Tournament Champion: ${tournament.title}`,
        referenceId: tournament._id.toString(),
      });
    }
  }

  if (changed) {
    await tournament.save();
  }
  return tournament;
}

function formatTournament(t: ITournament) {
  return {
    id: t._id.toString(),
    title: t.title,
    description: t.description,
    format: t.format,
    mode: t.mode,
    status: t.status,
    maxParticipants: t.maxParticipants,
    minLevel: t.minLevel,
    entryFeeCoins: t.entryFeeCoins,
    prizePoolCoins: t.prizePoolCoins,
    prizePoolShards: t.prizePoolShards,
    startsAt: t.startsAt.toISOString(),
    participants: t.participants.map((p) => ({
      userId: p.userId.toString(),
      username: p.username,
      rating: p.rating,
      seed: p.seed,
      eliminated: p.eliminated,
      wins: p.wins,
    })),
    bracket: t.bracket.map((m) => ({
      round: m.round,
      matchIndex: m.matchIndex,
      player1Id: m.player1Id?.toString() ?? null,
      player2Id: m.player2Id?.toString() ?? null,
      player1Name: m.player1Name ?? "",
      player2Name: m.player2Name ?? "",
      winnerId: m.winnerId?.toString() ?? null,
      pvpMatchId: m.pvpMatchId?.toString() ?? null,
      status: m.status,
    })),
    winnerId: t.winnerId?.toString() ?? null,
    winnerName: t.winnerName ?? "",
    createdAt: t.createdAt.toISOString(),
  };
}

router.get("/", async (_req, res, next) => {
  try {
    const list = await TournamentModel.find({ status: { $ne: "cancelled" } })
      .sort({ status: 1, startsAt: 1 })
      .limit(20);
    const synced = await Promise.all(list.map(syncTournamentBracket));
    res.json({ tournaments: synced.map(formatTournament) });
  } catch (err) {
    next(err);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const t = await TournamentModel.findById(req.params.id);
    if (!t) throw new AppError("Tournament not found", 404);
    const synced = await syncTournamentBracket(t);
    res.json({ tournament: formatTournament(synced) });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/register", async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const result = await withOptionalTransaction(async (session) => {
      const tournament = await TournamentModel.findById(req.params.id).session(session ?? null);
      if (!tournament) throw new AppError("Tournament not found", 404);
      if (tournament.status !== "registration") {
        throw new AppError("Tournament registration is closed", 400);
      }
      if (tournament.participants.some((p) => p.userId.toString() === userId)) {
        throw new AppError("Already registered in this tournament", 400);
      }
      if (tournament.participants.length >= tournament.maxParticipants) {
        throw new AppError("Tournament bracket is full", 400);
      }

      const user = await UserModel.findById(userId).session(session ?? null);
      if (!user) throw new AppError("User not found", 404);
      const { level } = computeLevelFromExp(user.exp);
      if (level < tournament.minLevel) {
        throw new AppError(`Requires Account Level ${tournament.minLevel}`, 403);
      }

      let updatedUser = user;
      if (tournament.entryFeeCoins > 0) {
        const debited = await UserModel.findOneAndUpdate(
          { _id: userId, coins: { $gte: tournament.entryFeeCoins } },
          { $inc: { coins: -tournament.entryFeeCoins } },
          { new: true, session: session ?? undefined }
        );
        if (!debited) {
          throw new AppError(`Need ${tournament.entryFeeCoins} Gold to enter`, 400);
        }
        updatedUser = debited;
        await EconomyTransactionModel.create(
          [
            {
              userId,
              type: "marketplace_purchase",
              amount: -tournament.entryFeeCoins,
              balanceAfter: updatedUser.coins,
              description: `Tournament Entry: ${tournament.title}`,
              referenceId: tournament._id.toString(),
            },
          ],
          session ? { session } : undefined
        );
      }

      tournament.participants.push({
        userId: user._id,
        username: user.username,
        rating: user.rating ?? 1000,
        seed: tournament.participants.length + 1,
        eliminated: false,
        wins: 0,
      });

      if (tournament.participants.length >= tournament.maxParticipants) {
        tournament.status = "active";
        tournament.bracket = buildInitialBracket(tournament);
      }

      await tournament.save({ session: session ?? undefined });
      return { tournament, user: updatedUser };
    });

    res.json({
      tournament: formatTournament(result.tournament),
      user: sanitizeUser(result.user),
    });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/unregister", async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const result = await withOptionalTransaction(async (session) => {
      const tournament = await TournamentModel.findById(req.params.id).session(session ?? null);
      if (!tournament) throw new AppError("Tournament not found", 404);
      if (tournament.status !== "registration") {
        throw new AppError("Cannot leave an active or completed tournament", 400);
      }
      const idx = tournament.participants.findIndex((p) => p.userId.toString() === userId);
      if (idx === -1) throw new AppError("You are not registered", 400);

      tournament.participants.splice(idx, 1);
      await tournament.save({ session: session ?? undefined });

      let updatedUser = await UserModel.findById(userId).session(session ?? null);
      if (updatedUser && tournament.entryFeeCoins > 0) {
        updatedUser = await UserModel.findByIdAndUpdate(
          userId,
          { $inc: { coins: tournament.entryFeeCoins } },
          { new: true, session: session ?? undefined }
        );
        if (updatedUser) {
          await EconomyTransactionModel.create(
            [
              {
                userId,
                type: "battle_reward",
                amount: tournament.entryFeeCoins,
                balanceAfter: updatedUser.coins,
                description: `Tournament Refund: ${tournament.title}`,
                referenceId: tournament._id.toString(),
              },
            ],
            session ? { session } : undefined
          );
        }
      }
      return { tournament, user: updatedUser };
    });

    res.json({
      tournament: formatTournament(result.tournament),
      user: result.user ? sanitizeUser(result.user) : undefined,
    });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/matches/:round/:matchIndex/launch", async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const round = Number(req.params.round);
    const matchIndex = Number(req.params.matchIndex);
    const tournament = await TournamentModel.findById(req.params.id);
    if (!tournament) throw new AppError("Tournament not found", 404);
    if (tournament.status !== "active") throw new AppError("Tournament is not active", 400);

    const bMatch = tournament.bracket.find((m) => m.round === round && m.matchIndex === matchIndex);
    if (!bMatch) throw new AppError("Bracket match not found", 404);
    if (
      bMatch.player1Id?.toString() !== userId &&
      bMatch.player2Id?.toString() !== userId
    ) {
      throw new AppError("You are not a participant in this match", 403);
    }
    if (bMatch.pvpMatchId) {
      res.json({ pvpMatchId: bMatch.pvpMatchId.toString() });
      return;
    }
    if (!bMatch.player1Id || !bMatch.player2Id) {
      throw new AppError("Opponent is not ready yet", 400);
    }

    const pickTopCards = async (uid: string, count: number) => {
      const inv = await InventoryModel.find({ userId: uid, quantity: { $gt: 0 } }).lean();
      const ids = inv.map((i) => i.cardId);
      let cards = await CardModel.find({ _id: { $in: ids }, active: true })
        .sort({ overall: -1 })
        .limit(count);
      if (cards.length < count) {
        cards = await CardModel.find({ active: true }).sort({ overall: -1 }).limit(count);
      }
      const hp: Record<string, number> = {};
      for (const c of cards) hp[c._id.toString()] = c.hearts ?? 6;
      return { cards, hp };
    };

    const deckSize = tournament.mode === "team" ? 3 : 5;
    const [d1, d2] = await Promise.all([
      pickTopCards(bMatch.player1Id.toString(), deckSize),
      pickTopCards(bMatch.player2Id.toString(), deckSize),
    ]);

    const pvpMatch = await PvpMatchModel.create({
      isPrivate: true,
      mode: tournament.mode,
      status: "active",
      player1Id: bMatch.player1Id,
      player2Id: bMatch.player2Id,
      player1Name: bMatch.player1Name || "Player 1",
      player2Name: bMatch.player2Name || "Player 2",
      player1DeckCardIds: d1.cards.map((c) => c._id),
      player2DeckCardIds: d2.cards.map((c) => c._id),
      player1CardHp: d1.hp,
      player2CardHp: d2.hp,
      maxRounds: tournament.format === "bo5" ? 12 : tournament.format === "bo3" ? 9 : 6,
      turnOwner: "player1",
      turnPhase: "pick_lead",
      turnDeadline: new Date(Date.now() + 45_000),
      narrativeLog: [`Tournament Match: ${tournament.title} (Round ${round})`],
    });

    bMatch.pvpMatchId = pvpMatch._id;
    bMatch.status = "active";
    await tournament.save();

    res.json({ pvpMatchId: pvpMatch._id.toString() });
  } catch (err) {
    next(err);
  }
});

// Admin Tournament Management
router.post("/", requireAdmin, validateBody(createTournamentSchema), async (req, res, next) => {
  try {
    const body = req.body as z.infer<typeof createTournamentSchema>;
    const created = await TournamentModel.create({
      ...body,
      startsAt: body.startsAt ? new Date(body.startsAt) : new Date(Date.now() + 3600_000),
    });
    res.status(201).json({ tournament: formatTournament(created) });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/start", requireAdmin, async (req, res, next) => {
  try {
    const t = await TournamentModel.findById(req.params.id);
    if (!t) throw new AppError("Tournament not found", 404);
    if (t.status !== "registration") throw new AppError("Tournament already started", 400);
    if (t.participants.length < 2) throw new AppError("Need at least 2 participants", 400);
    t.status = "active";
    t.bracket = buildInitialBracket(t);
    await t.save();
    res.json({ tournament: formatTournament(t) });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/cancel", requireAdmin, async (req, res, next) => {
  try {
    const t = await TournamentModel.findById(req.params.id);
    if (!t) throw new AppError("Tournament not found", 404);
    if (t.status === "completed") throw new AppError("Cannot cancel a completed tournament", 400);
    if (t.entryFeeCoins > 0) {
      for (const p of t.participants) {
        const u = await UserModel.findByIdAndUpdate(
          p.userId,
          { $inc: { coins: t.entryFeeCoins } },
          { new: true }
        );
        if (u) {
          await EconomyTransactionModel.create({
            userId: p.userId,
            type: "battle_reward",
            amount: t.entryFeeCoins,
            balanceAfter: u.coins,
            description: `Tournament Cancelled Refund: ${t.title}`,
            referenceId: t._id.toString(),
          });
        }
      }
    }
    t.status = "cancelled";
    await t.save();
    res.json({ tournament: formatTournament(t) });
  } catch (err) {
    next(err);
  }
});

export const tournamentsRouter = router;
