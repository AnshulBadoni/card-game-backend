import mongoose, { Document, Schema } from "mongoose";

export interface IStoryChoice {
  label: string;
  nextNodeId: string;
}

export interface IStoryNode {
  id: string;
  type?: "dialogue" | "battle" | "end";
  speaker: string;
  mood: string;
  text: string;
  sceneImageUrl?: string;
  autoNextNodeId?: string;
  choices: IStoryChoice[];
}

export interface IStorySpecialDialogue {
  fetish: string;
  personality: string;
  text: string;
}

export interface IStory extends Document {
  slug?: string;
  chapterNumber: number;
  title: string;
  subtitle: string;
  thumbnailUrl?: string;
  backgroundUrl?: string;
  botId: mongoose.Types.ObjectId;
  unlockLevel: number;
  rewardCoins: number;
  rewardExp: number;
  rewardCardId?: mongoose.Types.ObjectId;
  nodes: IStoryNode[];
  specialDialogues?: IStorySpecialDialogue[];
  published: boolean;
}

const storySchema = new Schema<IStory>(
  {
    slug: { type: String, unique: true, sparse: true },
    chapterNumber: { type: Number, required: true, default: 1 },
    title: { type: String, required: true, trim: true },
    subtitle: { type: String, required: true, trim: true },
    thumbnailUrl: { type: String, default: "" },
    backgroundUrl: { type: String, default: "" },
    botId: { type: Schema.Types.ObjectId, ref: "Bot", required: true },
    unlockLevel: { type: Number, default: 1, min: 1 },
    rewardCoins: { type: Number, default: 120, min: 0 },
    rewardExp: { type: Number, default: 80, min: 0 },
    rewardCardId: { type: Schema.Types.ObjectId, ref: "Card" },
    nodes: [
      {
        id: { type: String, required: true },
        type: { type: String, enum: ["dialogue", "battle", "end"], default: "dialogue" },
        speaker: { type: String, required: true },
        mood: { type: String, default: "confident" },
        text: { type: String, required: true },
        sceneImageUrl: { type: String, default: "" },
        autoNextNodeId: { type: String, default: "" },
        choices: [
          {
            label: { type: String, required: true },
            nextNodeId: { type: String, required: true },
            fetish: { type: String, default: "any" },
          },
        ],
      },
    ],
    specialDialogues: [
      {
        fetish: { type: String, default: "any" },
        personality: { type: String, default: "any" },
        text: { type: String, required: true },
      },
    ],
    published: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export const StoryModel = mongoose.model<IStory>("Story", storySchema);
