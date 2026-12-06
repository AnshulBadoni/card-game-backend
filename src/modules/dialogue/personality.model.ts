import mongoose, { Document, Schema } from "mongoose";

export interface IPersonality extends Document {
  name: string;
  description: string;
  active: boolean;
}

const personalitySchema = new Schema<IPersonality>(
  {
    name: { type: String, required: true, unique: true, trim: true },
    description: { type: String, default: "", trim: true },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const PersonalityModel = mongoose.model<IPersonality>(
  "Personality",
  personalitySchema
);
