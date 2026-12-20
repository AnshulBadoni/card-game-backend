import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { AuthedRequest, requireAuth } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { AppError } from "../../utils/errors.js";
import { UserModel } from "../users/user.model.js";
import { ClubModel, IClub } from "./club.model.js";

const router = Router();
router.use(requireAuth);

const createClubSchema = z.object({
  name: z.string().trim().min(2).max(36),
  tag: z.string().trim().min(2).max(6),
  description: z.string().max(240).optional().default(""),
  emblemColor: z.string().max(20).optional().default("#6366f1"),
  isPublic: z.boolean().optional().default(true),
});

const joinClubSchema = z.object({
  inviteCode: z.string().trim().optional(),
});

function formatClub(c: IClub) {
  return {
    id: c._id.toString(),
    name: c.name,
    tag: c.tag,
    description: c.description,
    emblemColor: c.emblemColor,
    isPublic: c.isPublic,
    inviteCode: c.inviteCode,
    ownerId: c.ownerId.toString(),
    memberCount: c.members.length,
    members: c.members.map((m) => ({
      userId: m.userId.toString(),
      username: m.username,
      role: m.role,
      joinedAt: m.joinedAt.toISOString(),
    })),
    totalWins: c.totalWins,
    weeklyWinsGoal: c.weeklyWinsGoal,
    weeklyWinsProgress: c.weeklyWinsProgress,
    activityFeed: c.activityFeed.slice(-12).reverse(),
  };
}

router.get("/", async (req, res, next) => {
  try {
    const q = String(req.query.search ?? "").trim();
    const filter: Record<string, unknown> = {};
    if (q) {
      filter.$or = [
        { name: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } },
        { tag: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } },
      ];
    }
    const clubs = await ClubModel.find(filter).sort({ totalWins: -1, createdAt: -1 }).limit(30);
    res.json({ clubs: clubs.map(formatClub) });
  } catch (err) {
    next(err);
  }
});

router.get("/me", async (req: AuthedRequest, res, next) => {
  try {
    const user = await UserModel.findById(req.auth!.userId).select("clubId");
    if (!user?.clubId) {
      res.json({ club: null });
      return;
    }
    const club = await ClubModel.findById(user.clubId);
    res.json({ club: club ? formatClub(club) : null });
  } catch (err) {
    next(err);
  }
});

router.post("/", validateBody(createClubSchema), async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const user = await UserModel.findById(userId);
    if (!user) throw new AppError("User not found", 404);
    if (user.clubId) throw new AppError("Leave your current club before creating a new one", 400);

    const { name, tag, description, emblemColor, isPublic } = req.body as z.infer<typeof createClubSchema>;
    const inviteCode = crypto.randomBytes(3).toString("hex").toUpperCase();

    const club = await ClubModel.create({
      name,
      tag: tag.toUpperCase(),
      description,
      emblemColor,
      isPublic,
      inviteCode,
      ownerId: user._id,
      members: [
        {
          userId: user._id,
          username: user.username,
          role: "owner",
          joinedAt: new Date(),
        },
      ],
      totalWins: user.stats?.wins ?? 0,
      activityFeed: [{ text: `${user.username} founded [${tag.toUpperCase()}] ${name}.`, createdAt: new Date() }],
    });

    user.clubId = club._id;
    await user.save();

    res.status(201).json({ club: formatClub(club) });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/join", validateBody(joinClubSchema), async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const user = await UserModel.findById(userId);
    if (!user) throw new AppError("User not found", 404);
    if (user.clubId) throw new AppError("You are already in a club", 400);

    const club = await ClubModel.findById(req.params.id);
    if (!club) throw new AppError("Club not found", 404);
    if (club.members.length >= 30) throw new AppError("Club is full (max 30 members)", 400);

    const { inviteCode } = req.body as z.infer<typeof joinClubSchema>;
    if (!club.isPublic && club.inviteCode !== (inviteCode ?? "").toUpperCase()) {
      throw new AppError("Invalid invite code for private club", 403);
    }

    club.members.push({
      userId: user._id,
      username: user.username,
      role: "member",
      joinedAt: new Date(),
    });
    club.totalWins += user.stats?.wins ?? 0;
    club.activityFeed.push({ text: `${user.username} joined the club.`, createdAt: new Date() });
    await club.save();

    user.clubId = club._id;
    await user.save();

    res.json({ club: formatClub(club) });
  } catch (err) {
    next(err);
  }
});

router.post("/leave", async (req: AuthedRequest, res, next) => {
  try {
    const userId = req.auth!.userId;
    const user = await UserModel.findById(userId);
    if (!user?.clubId) throw new AppError("You are not in a club", 400);

    const club = await ClubModel.findById(user.clubId);
    if (club) {
      club.members = club.members.filter((m) => m.userId.toString() !== userId);
      if (club.members.length === 0) {
        await ClubModel.deleteOne({ _id: club._id });
      } else {
        if (club.ownerId.toString() === userId) {
          club.ownerId = club.members[0].userId;
          club.members[0].role = "owner";
        }
        club.activityFeed.push({ text: `${user.username} left the club.`, createdAt: new Date() });
        await club.save();
      }
    }

    user.clubId = null;
    await user.save();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/role/:targetUserId", async (req: AuthedRequest, res, next) => {
  try {
    const actorId = req.auth!.userId;
    const { targetUserId } = req.params;
    const role = req.body?.role === "moderator" ? "moderator" : "member";
    const club = await ClubModel.findById(req.params.id);
    if (!club) throw new AppError("Club not found", 404);
    if (club.ownerId.toString() !== actorId) {
      throw new AppError("Only the club owner can change member roles", 403);
    }
    const target = club.members.find((m) => m.userId.toString() === targetUserId);
    if (!target) throw new AppError("Member not found", 404);
    if (target.role === "owner") throw new AppError("Cannot change owner role", 400);

    target.role = role;
    club.activityFeed.push({ text: `${target.username} is now ${role}.`, createdAt: new Date() });
    await club.save();
    res.json({ club: formatClub(club) });
  } catch (err) {
    next(err);
  }
});

router.post("/:id/kick/:targetUserId", async (req: AuthedRequest, res, next) => {
  try {
    const actorId = req.auth!.userId;
    const { targetUserId } = req.params;
    const club = await ClubModel.findById(req.params.id);
    if (!club) throw new AppError("Club not found", 404);

    const actor = club.members.find((m) => m.userId.toString() === actorId);
    if (!actor || (actor.role !== "owner" && actor.role !== "moderator")) {
      throw new AppError("Moderator or owner permission required", 403);
    }
    const target = club.members.find((m) => m.userId.toString() === targetUserId);
    if (!target) throw new AppError("Member not found", 404);
    if (target.role === "owner" || (actor.role === "moderator" && target.role === "moderator")) {
      throw new AppError("Insufficient permissions to remove this member", 403);
    }

    club.members = club.members.filter((m) => m.userId.toString() !== targetUserId);
    club.activityFeed.push({ text: `${target.username} was removed from the club.`, createdAt: new Date() });
    await club.save();
    await UserModel.updateOne({ _id: targetUserId }, { $set: { clubId: null } });

    res.json({ club: formatClub(club) });
  } catch (err) {
    next(err);
  }
});

export const clubsRouter = router;
