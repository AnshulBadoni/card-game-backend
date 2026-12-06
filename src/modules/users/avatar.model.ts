import mongoose, { Document, Schema } from "mongoose";

export interface IAvatar extends Document {
  name: string;
  imageUrl: string;
  description: string;
  price: number;
  active: boolean;
  featured: boolean;
}

const avatarSchema = new Schema<IAvatar>({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  imageUrl: { type: String, required: true, trim: true },
  description: { type: String, default: "", trim: true, maxlength: 240 },
  price: { type: Number, default: 0, min: 0 },
  active: { type: Boolean, default: true },
  featured: { type: Boolean, default: false },
}, { timestamps: true });

export const AvatarModel = mongoose.model<IAvatar>("Avatar", avatarSchema);

export interface IAvatarOwnership extends Document {
  userId: mongoose.Types.ObjectId;
  avatarId: mongoose.Types.ObjectId;
  acquiredAt: Date;
}
const avatarOwnershipSchema = new Schema<IAvatarOwnership>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  avatarId: { type: Schema.Types.ObjectId, ref: "Avatar", required: true },
}, { timestamps: { createdAt: "acquiredAt", updatedAt: false } });
avatarOwnershipSchema.index({ userId: 1, avatarId: 1 }, { unique: true });
export const AvatarOwnershipModel = mongoose.model<IAvatarOwnership>("AvatarOwnership", avatarOwnershipSchema);
