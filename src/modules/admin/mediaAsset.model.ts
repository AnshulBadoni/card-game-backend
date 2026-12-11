import mongoose, { Document, Schema } from "mongoose";

export interface IMediaAsset extends Document {
  kind: "image" | "audio" | "video";
  originalKey: string;
  optimizedKey: string;
  originalFileId: string;
  optimizedFileId: string;
  originalContentType: string;
  optimizedContentType: string;
  originalSize: number;
  optimizedSize: number;
  width?: number;
  height?: number;
  createdAt: Date;
  updatedAt: Date;
}

const mediaAssetSchema = new Schema<IMediaAsset>(
  {
    kind: { type: String, enum: ["image", "audio", "video"], required: true },
    originalKey: { type: String, required: true, unique: true, index: true },
    optimizedKey: { type: String, required: true, index: true },
    originalFileId: { type: String, default: "" },
    optimizedFileId: { type: String, default: "" },
    originalContentType: { type: String, required: true },
    optimizedContentType: { type: String, required: true },
    originalSize: { type: Number, required: true },
    optimizedSize: { type: Number, required: true },
    width: { type: Number },
    height: { type: Number },
  },
  { timestamps: true }
);

export const MediaAssetModel = mongoose.model<IMediaAsset>("MediaAsset", mediaAssetSchema);
