import mongoose, { Document, Schema } from "mongoose";

export type ClubRole = "owner" | "moderator" | "member";

export interface IClubMember {
  userId: mongoose.Types.ObjectId;
  username: string;
  role: ClubRole;
  joinedAt: Date;
}

export interface IClub extends Document {
  name: string;
  tag: string;
  description: string;
  emblemColor: string;
  isPublic: boolean;
  inviteCode: string;
  ownerId: mongoose.Types.ObjectId;
  members: IClubMember[];
  totalWins: number;
  weeklyWinsGoal: number;
  weeklyWinsProgress: number;
  activityFeed: { text: string; createdAt: Date }[];
  createdAt: Date;
  updatedAt: Date;
}

const clubSchema = new Schema<IClub>(
  {
    name: { type: String, required: true, unique: true, trim: true, minlength: 2, maxlength: 36 },
    tag: { type: String, required: true, uppercase: true, trim: true, minlength: 2, maxlength: 6 },
    description: { type: String, default: "", maxlength: 240 },
    emblemColor: { type: String, default: "#6366f1" },
    isPublic: { type: Boolean, default: true, index: true },
    inviteCode: { type: String, required: true, uppercase: true, trim: true },
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    members: [
      {
        userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        username: { type: String, required: true },
        role: { type: String, enum: ["owner", "moderator", "member"], default: "member" },
        joinedAt: { type: Date, default: Date.now },
      },
    ],
    totalWins: { type: Number, default: 0, index: true },
    weeklyWinsGoal: { type: Number, default: 25 },
    weeklyWinsProgress: { type: Number, default: 0 },
    activityFeed: [
      {
        text: { type: String, required: true },
        createdAt: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

export const ClubModel = mongoose.model<IClub>("Club", clubSchema);
