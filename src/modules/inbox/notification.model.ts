import mongoose, { Document, Schema } from "mongoose";
export type InboxReward = { type: "gold" | "exp" | "shards" | "card"; quantity: number; cardId?: mongoose.Types.ObjectId };
export interface INotification extends Document {
  userId: mongoose.Types.ObjectId; seasonId?: mongoose.Types.ObjectId; kind: "season_launch" | "system";
  title: string; message: string; gifUrl?: string; rewards: InboxReward[]; readAt?: Date; claimedAt?: Date; createdAt: Date;
}
const rewardSchema = new Schema({ type: { type: String, enum: ["gold", "exp", "shards", "card"], required: true }, quantity: { type: Number, min: 1, required: true }, cardId: { type: Schema.Types.ObjectId, ref: "Card" } }, { _id: false });
const schema = new Schema<INotification>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  seasonId: { type: Schema.Types.ObjectId, ref: "Season" },
  kind: { type: String, enum: ["season_launch", "system"], default: "system" },
  title: { type: String, required: true }, message: { type: String, default: "" }, gifUrl: { type: String, default: "" },
  rewards: { type: [rewardSchema], default: [] }, readAt: Date, claimedAt: Date,
}, { timestamps: { createdAt: true, updatedAt: false } });
schema.index({ userId: 1, seasonId: 1, kind: 1 }, { unique: true, partialFilterExpression: { seasonId: { $exists: true } } });
schema.index({ userId: 1, createdAt: -1 });
export const NotificationModel = mongoose.model<INotification>("Notification", schema);
