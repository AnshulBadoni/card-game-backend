import mongoose, { Document, Schema } from "mongoose";

export interface IFetish extends Document {
  name: string;
  description: string;
  active: boolean;
}

const fetishSchema = new Schema<IFetish>(
  {
    name: { type: String, required: true, unique: true, trim: true },
    description: { type: String, required: true, trim: true },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const FetishModel = mongoose.model<IFetish>("Fetish", fetishSchema);
