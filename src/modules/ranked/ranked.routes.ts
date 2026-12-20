import { Router } from "express";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { BattleModel } from "../battles/battle.model.js";
import { getProgressionConfig } from "../progression/progression.service.js";
import { PvpMatchModel } from "../pvp/pvp.model.js";
import { computeLevelFromExp, UserModel } from "../users/user.model.js";

const router = Router();
router.use(requireAuth);

const leaderboardCache = new Map<string, { expiresAt: number; payload: unknown }>();
const CACHE_TTL_MS = 30_000;

function resolveDivision(
  rating: number,
  divisions: { id: string; name: string; minRating: number; color: string; seasonRewardCoins: number; seasonRewardShards: number }[]
) {
  const sorted = [...divisions].sort((a, b) => a.minRating - b.minRating);
  let current = sorted[0] ?? {
    id: "bronze",
    name: "Bronze",
    minRating: 0,
    color: "#cd7f32",
    seasonRewardCoins: 250,
    seasonRewardShards: 10,
  };
  let next: typeof current | null = null;
  for (let i = 0; i < sorted.length; i++) {
    if (rating >= sorted[i].minRating) {
      current = sorted[i];
      next = sorted[i + 1] ?? null;
    }
  }
  const progressPct = next
    ? Math.max(
        0,
        Math.min(
          100,
          Math.round(((rating - current.minRating) / Math.max(1, next.minRating - current.minRating)) * 100)
        )
      )
    : 100;
  return { current, next, progressPct, divisions: sorted };
}

router.get("/me", async (req: AuthedRequest, res, next) => {
  try {
    const [user, progCfg] = await Promise.all([
      UserModel.findById(req.auth!.userId).select("username rating peakRating stats tournamentWins exp winStreak bestWinStreak"),
      getProgressionConfig(),
    ]);
    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    const rating = user.rating ?? progCfg.rankedConfig?.baseRating ?? 1000;
    const peakRating = user.peakRating ?? rating;
    const divs = progCfg.rankedConfig?.divisions ?? [];
    const divInfo = resolveDivision(rating, divs);
    const higherCount = await UserModel.countDocuments({ rating: { $gt: rating } });

    res.json({
      rating,
      peakRating,
      rankPosition: higherCount + 1,
      division: divInfo.current,
      nextDivision: divInfo.next,
      progressPct: divInfo.progressPct,
      divisions: divInfo.divisions,
      stats: user.stats,
      winStreak: user.winStreak ?? 0,
      bestWinStreak: user.bestWinStreak ?? 0,
      tournamentWins: user.tournamentWins ?? 0,
    });
  } catch (err) {
    next(err);
  }
});

router.get("/leaderboard", async (req: AuthedRequest, res, next) => {
  try {
    const scope = String(req.query.scope ?? "rating");
    const page = Math.max(1, Number(req.query.page ?? 1));
    const limit = Math.min(50, Math.max(5, Number(req.query.limit ?? 20)));
    const search = String(req.query.search ?? "").trim();

    const cacheKey = `${scope}:${page}:${limit}:${search}`;
    const cached = !search ? leaderboardCache.get(cacheKey) : null;
    if (cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
      return;
    }

    const progCfg = await getProgressionConfig();
    const divs = progCfg.rankedConfig?.divisions ?? [];

    const filter: Record<string, unknown> = {};
    if (search) {
      filter.username = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    }
    if (scope === "winrate") {
      filter["stats.battlesPlayed"] = { $gte: 5 };
    }

    const sortObj: Record<string, 1 | -1> =
      scope === "wins"
        ? { "stats.wins": -1, rating: -1 }
        : scope === "tournaments"
        ? { tournamentWins: -1, rating: -1 }
        : { rating: -1, "stats.wins": -1 };

    const [total, users] = await Promise.all([
      UserModel.countDocuments(filter),
      UserModel.find(filter)
        .select("username exp rating peakRating stats tournamentWins avatarId profilePublic")
        .populate("avatarId", "imageUrl")
        .sort(sortObj)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);

    let entries = users.map((u: any, idx: number) => {
      const wins = u.stats?.wins ?? 0;
      const battles = u.stats?.battlesPlayed ?? 0;
      const winRate = battles > 0 ? Math.round((wins / battles) * 100) : 0;
      const rating = u.rating ?? 1000;
      const { current } = resolveDivision(rating, divs);
      const { level } = computeLevelFromExp(u.exp ?? 100);
      return {
        rank: (page - 1) * limit + idx + 1,
        userId: u._id.toString(),
        username: u.username,
        level,
        rating,
        peakRating: u.peakRating ?? rating,
        division: current.name,
        divisionColor: current.color,
        wins,
        losses: u.stats?.losses ?? 0,
        battlesPlayed: battles,
        winRate,
        tournamentWins: u.tournamentWins ?? 0,
        avatarUrl: u.avatarId?.imageUrl ?? "",
        profilePublic: u.profilePublic ?? true,
      };
    });

    if (scope === "winrate") {
      entries = entries.sort((a, b) => b.winRate - a.winRate || b.battlesPlayed - a.battlesPlayed);
    }

    const payload = {
      scope,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      entries,
    };

    if (!search) {
      leaderboardCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
    }

    res.json(payload);
  } catch (err) {
    next(err);
  }
});

router.get("/history", async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const limit = Math.min(50, Math.max(5, Number(req.query.limit ?? 25)));

    const [botBattles, pvpMatches] = await Promise.all([
      BattleModel.find({ userId, status: "completed" })
        .populate("botId", "name difficulty avatarUrl")
        .sort({ updatedAt: -1 })
        .limit(limit)
        .lean(),
      PvpMatchModel.find({
        $or: [{ player1Id: userId }, { player2Id: userId }],
        status: "completed",
      })
        .sort({ updatedAt: -1 })
        .limit(limit)
        .lean(),
    ]);

    const combined = [
      ...botBattles.map((b: any) => ({
        id: b._id.toString(),
        kind: "pve" as const,
        mode: b.mode,
        opponentName: b.botId?.name ?? "Bot Rival",
        opponentSub: b.botId?.difficulty ?? "ai",
        result: b.winner === "player" ? "win" : b.winner === "ai" ? "loss" : "draw",
        playerScore: b.playerScore ?? 0,
        opponentScore: b.aiScore ?? 0,
        roundsCount: (b.rounds ?? []).length,
        ratingDelta: 0,
        rewardCoins: b.rewardCoins ?? 0,
        rewardExp: b.rewardExp ?? 0,
        date: (b.updatedAt ?? b.createdAt ?? new Date()).toISOString(),
      })),
      ...pvpMatches.map((m: any) => {
        const isP1 = m.player1Id.toString() === userId;
        const myRole = isP1 ? "player1" : "player2";
        const result =
          m.winner === "draw" ? "draw" : m.winner === myRole ? "win" : "loss";
        return {
          id: m._id.toString(),
          kind: "pvp" as const,
          mode: m.mode,
          opponentName: isP1 ? m.player2Name || "Opponent" : m.player1Name,
          opponentSub: m.isPrivate ? "Private Room" : "Online PvP",
          result,
          playerScore: isP1 ? m.player1Score ?? 0 : m.player2Score ?? 0,
          opponentScore: isP1 ? m.player2Score ?? 0 : m.player1Score ?? 0,
          roundsCount: (m.rounds ?? []).length,
          ratingDelta: isP1 ? m.player1RatingDelta ?? 0 : m.player2RatingDelta ?? 0,
          rewardCoins: isP1 ? m.player1RewardCoins ?? 0 : m.player2RewardCoins ?? 0,
          rewardExp: isP1 ? m.player1RewardExp ?? 0 : m.player2RewardExp ?? 0,
          date: (m.updatedAt ?? m.createdAt ?? new Date()).toISOString(),
        };
      }),
    ]
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, limit);

    res.json({ history: combined });
  } catch (err) {
    next(err);
  }
});

export const rankedRouter = router;
