import mongoose, { Document, Schema } from "mongoose";

export type DialogueTrigger =
  | "match_start"
  | "round_win"
  | "round_loss"
  | "round_draw"
  | "card_destroyed"
  | "match_win"
  | "match_loss"
  | "end_story_win"
  | "end_story_loss";

export interface IDialogueTemplate extends Document {
  trigger: DialogueTrigger;
  personality: string;
  attribute: "any" | "face" | "ass" | "kink" | "breasts" | "nasty" | "pop";
  fetish: string;
  templateText: string;
}

const dialogueSchema = new Schema<IDialogueTemplate>(
  {
    trigger: {
      type: String,
      enum: [
        "match_start",
        "round_win",
        "round_loss",
        "round_draw",
        "card_destroyed",
        "match_win",
        "match_loss",
        "end_story_win",
        "end_story_loss",
      ],
      required: true,
    },
    personality: {
      type: String,
      default: "any",
      trim: true,
    },
    attribute: {
      type: String,
      enum: ["any", "face", "ass", "kink", "breasts", "nasty", "pop"],
      default: "any",
    },
    fetish: { type: String, default: "any" },
    templateText: { type: String, required: true },
  },
  { timestamps: true }
);

export const DialogueTemplateModel = mongoose.model<IDialogueTemplate>(
  "DialogueTemplate",
  dialogueSchema
);
