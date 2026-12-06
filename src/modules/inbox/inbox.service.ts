import { SeasonModel } from "../seasons/season.model.js";
import { UserModel } from "../users/user.model.js";
import { NotificationModel } from "./notification.model.js";

export async function processSeasonStartNotifications() {
  const now = new Date();
  const due = await SeasonModel.find({
    status: { $in: ["scheduled", "active"] }, startAt: { $lte: now }, endAt: { $gt: now },
    $or: [{ startNotifiedAt: { $exists: false } }, { startNotifiedAt: null }],
  }).select("_id name description launchGift");
  for (const candidate of due) {
    const season = await SeasonModel.findOneAndUpdate(
      { _id: candidate._id, $or: [{ startNotifiedAt: { $exists: false } }, { startNotifiedAt: null }] },
      { $set: { status: "active", startNotifiedAt: now } }, { new: true }
    );
    if (!season) continue;
    const users = await UserModel.find({}).select("_id").lean();
    if (!users.length) continue;
    const rewards = (season.launchGift ?? []).map((reward: any) => ({ type: reward.type, quantity: reward.quantity, ...(reward.cardId ? { cardId: reward.cardId } : {}) }));
    try {
      await NotificationModel.insertMany(users.map((user: any) => ({
        userId: user._id, seasonId: season._id, kind: "season_launch",
        title: `${season.name} is live!`,
        message: season.description || "A new season has begun. Claim your welcome gift and enter the campaign.",
        rewards,
      })), { ordered: false });
    } catch (error: any) {
      if (error?.code !== 11000 && !error?.writeErrors) throw error;
    }
  }
}
