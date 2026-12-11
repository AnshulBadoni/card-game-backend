import mongoose, { Document, Schema } from "mongoose";

export type GangStoryOutcome = "victory" | "defeat";
export type GangStoryTrigger = "any" | "first_clear" | "repeat_clear" | "first_defeat" | "repeat_defeat";

export interface IGangStoryChoice {
  label: string;
  nextNodeId: string;
}

export interface IGangStoryNode {
  nodeId: string;
  characterName: string;
  portraitUrl: string;
  backgroundUrl: string;
  text: string;
  expression: string;
  animationUrl: string;
  soundUrl: string;
  nextNodeId: string;
  choices: IGangStoryChoice[];
}

export interface IGangOutcomeStory extends Document {
  storyId: string;
  stageId: string;
  outcome: GangStoryOutcome;
  trigger: GangStoryTrigger;
  title: string;
  enabled: boolean;
  nodes: IGangStoryNode[];
}

const choiceSchema = new Schema<IGangStoryChoice>(
  { label: { type: String, required: true, maxlength: 100 }, nextNodeId: { type: String, required: true } },
  { _id: false }
);

const nodeSchema = new Schema<IGangStoryNode>(
  {
    nodeId: { type: String, required: true },
    characterName: { type: String, default: "Narrator", maxlength: 80 },
    portraitUrl: { type: String, default: "" },
    backgroundUrl: { type: String, default: "" },
    text: { type: String, required: true, maxlength: 1500 },
    expression: { type: String, default: "neutral", maxlength: 40 },
    animationUrl: { type: String, default: "", maxlength: 2000 },
    soundUrl: { type: String, default: "" },
    nextNodeId: { type: String, default: "" },
    choices: { type: [choiceSchema], default: [] },
  },
  { _id: false }
);

const gangOutcomeStorySchema = new Schema<IGangOutcomeStory>(
  {
    storyId: { type: String, required: true, unique: true, index: true },
    stageId: { type: String, required: true, index: true },
    outcome: { type: String, enum: ["victory", "defeat"], required: true },
    trigger: { type: String, enum: ["any", "first_clear", "repeat_clear", "first_defeat", "repeat_defeat"], default: "any" },
    title: { type: String, required: true, maxlength: 120 },
    enabled: { type: Boolean, default: true },
    nodes: { type: [nodeSchema], default: [] },
  },
  { timestamps: true }
);

gangOutcomeStorySchema.index({ stageId:  1, outcome: 1, trigger: 1, enabled: 1 });
export const GangOutcomeStoryModel = mongoose.model<IGangOutcomeStory>("GangOutcomeStory", gangOutcomeStorySchema);
