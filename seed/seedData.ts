import bcrypt from "bcryptjs";
import { BotModel } from "../src/modules/bots/bot.model.js";
import { CardModel } from "../src/modules/cards/card.model.js";
import { DialogueTemplateModel } from "../src/modules/dialogue/dialogue.model.js";
import { InventoryModel } from "../src/modules/inventory/inventory.model.js";
import { StoryModel } from "../src/modules/stories/story.model.js";
import { ensureObjectiveTemplatesSeeded } from "../src/modules/daily-contracts/seedTemplates.js";
import { FetishModel } from "../src/modules/users/fetish.model.js";
import { UserModel } from "../src/modules/users/user.model.js";

const EMPTY_PORTRAIT = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 340"></svg>'
)}`;

export async function seedDatabase(): Promise<void> {
  const existingCards = await CardModel.countDocuments();
  let cards = await CardModel.find();

  if (existingCards === 0) {
    cards = await CardModel.insertMany([
      {
        slug: "aria-vance",
        name: "Aria Vance",
        series: "Velvet Series",
        year: 2020,
        countryCode: "US",
        rarity: "Rare",
        overall: 85,
        price: 100,
        attributes: { face: 86, ass: 88, kink: 83, breasts: 72, nasty: 82, pop: 84 },
        portraitUrl: EMPTY_PORTRAIT,
        isStarter: true,
        active: true,
      },
      {
        slug: "elena-rostova",
        name: "Elena Rostova",
        series: "Midnight Series",
        year: 2019,
        countryCode: "US",
        rarity: "Common",
        overall: 83,
        price: 120,
        attributes: { face: 85, ass: 80, kink: 82, breasts: 68, nasty: 87, pop: 82 },
        portraitUrl: EMPTY_PORTRAIT,
        isStarter: true,
        active: true,
      },
      {
        slug: "camila-vega",
        name: "Camila Vega",
        series: "Sunset Lounge",
        year: 2018,
        countryCode: "BR",
        rarity: "Rare",
        overall: 84,
        price: 150,
        attributes: { face: 86, ass: 80, kink: 87, breasts: 74, nasty: 84, pop: 83 },
        portraitUrl: EMPTY_PORTRAIT,
        isStarter: true,
        active: true,
      },
      {
        slug: "sienna-lux",
        name: "Sienna Lux",
        series: "Club Royale",
        year: 2022,
        countryCode: "US",
        rarity: "Epic",
        overall: 87,
        price: 350,
        attributes: { face: 91, ass: 84, kink: 83, breasts: 86, nasty: 90, pop: 88 },
        portraitUrl: EMPTY_PORTRAIT,
        active: true,
      },
      {
        slug: "maya-sterling",
        name: "Maya Sterling",
        series: "Midnight Series",
        year: 2019,
        countryCode: "UK",
        rarity: "Epic",
        overall: 86,
        price: 500,
        attributes: { face: 88, ass: 82, kink: 85, breasts: 81, nasty: 84, pop: 85 },
        portraitUrl: EMPTY_PORTRAIT,
        active: true,
      },
      {
        slug: "valerie-noir",
        name: "Valerie Noir",
        series: "Velvet Series",
        year: 2017,
        countryCode: "US",
        rarity: "Legendary",
        overall: 92,
        price: 1200,
        attributes: { face: 94, ass: 89, kink: 93, breasts: 90, nasty: 91, pop: 95 },
        portraitUrl: EMPTY_PORTRAIT,
        active: true,
      },
    ]);
    console.log(`[seed] Seeded ${cards.length} cards`);
  }

  const cardIds = cards.map((c) => c._id);

  let bots = await BotModel.find();
  if (bots.length === 0) {
    bots = await BotModel.insertMany([
      {
        slug: "rookie-luna",
        name: "Luna Sparks",
        title: "Lounge Rookie",
        difficulty: "rookie",
        personality: "balanced",
        preferredAttribute: "face",
        deckCardIds: cardIds.slice(0, 4),
        rewardCoins: 60,
        rewardExp: 45,
        dialogue: {
          intro: "First time at the velvet table? Let's keep it fun!",
          onWin: "Ooh, I caught you off guard on that round!",
          onLose: "Nice pick! You read my hand well.",
        },
        active: true,
      },
      {
        slug: "pro-dante",
        name: "Dante Cruz",
        title: "Card Tactician",
        difficulty: "pro",
        personality: "tactical",
        preferredAttribute: "kink",
        deckCardIds: cardIds.slice(1, 5),
        rewardCoins: 110,
        rewardExp: 75,
        dialogue: {
          intro: "Every attribute tells a story. Let's see your strategy.",
          onWin: "Calculated to the exact point.",
          onLose: "Sharp counterplay. I underestimated that card.",
        },
        active: true,
      },
      {
        slug: "pro-serena",
        name: "Serena Blitz",
        title: "High-Stakes Challenger",
        difficulty: "pro",
        personality: "aggressive",
        preferredAttribute: "nasty",
        deckCardIds: cardIds.slice(2, 6),
        rewardCoins: 140,
        rewardExp: 90,
        dialogue: {
          intro: "I always play my strongest card first. Try to keep up!",
          onWin: "Too slow! That's how you dominate the table.",
          onLose: "Ugh, you actually out-muscled my opener!",
        },
        active: true,
      },
      {
        slug: "boss-valerie",
        name: "Lady Valerie",
        title: "Club Sovereign",
        difficulty: "boss",
        personality: "aggressive",
        preferredAttribute: "face",
        deckCardIds: cardIds,
        rewardCoins: 240,
        rewardExp: 150,
        dialogue: {
          intro: "Only champions leave my VIP table with their coins.",
          onWin: "Predictable. Come back when your deck is worthy.",
          onLose: "Magnificent! You have earned the Club's respect.",
        },
        active: true,
      },
    ]);
    console.log(`[seed] Seeded ${bots.length} AI bots`);
  }

  const existingDialogue = await DialogueTemplateModel.countDocuments();
  if (existingDialogue === 0) {
    await DialogueTemplateModel.insertMany([
      {
        trigger: "match_start",
        personality: "any",
        attribute: "any",
        templateText: "{bot} shuffles their VIP deck and locks eyes across the table.",
      },
      {
        trigger: "round_win",
        personality: "any",
        attribute: "any",
        templateText:
          "{playerCard} dominates {aiCard} in {attr} ({playerVal} vs {aiVal})!",
      },
      {
        trigger: "round_win",
        personality: "aggressive",
        attribute: "any",
        templateText:
          "{playerCard} shatters {bot}'s aggressive {attr} play ({playerVal} vs {aiVal})!",
      },
      {
        trigger: "round_loss",
        personality: "any",
        attribute: "any",
        templateText:
          "{bot}'s {aiCard} edges out {playerCard} on {attr} ({aiVal} vs {playerVal}).",
      },
      {
        trigger: "round_draw",
        personality: "any",
        attribute: "any",
        templateText:
          "Dead even! {playerCard} and {aiCard} tie at {playerVal} in {attr}.",
      },
      {
        trigger: "match_win",
        personality: "any",
        attribute: "any",
        templateText:
          "Match complete! You defeated {bot} and secured the arena payout.",
      },
      {
        trigger: "match_loss",
        personality: "any",
        attribute: "any",
        templateText:
          "{bot} claims the match. Refine your deck in Market or My Cards!",
      },
    ]);
  }

  const existingStories = await StoryModel.countDocuments();
  if (existingStories === 0 && bots.length >= 2) {
    await StoryModel.insertMany([
      {
        slug: "chapter-1-velvet-debut",
        chapterNumber: 1,
        title: "Velvet Lounge Debut",
        subtitle: "Prove your deck against Luna Sparks in the opening chapter.",
        botId: bots[0]._id,
        unlockLevel: 1,
        rewardCoins: 120,
        rewardExp: 80,
        nodes: [
          {
            id: "n1",
            speaker: "Luna Sparks",
            mood: "playful",
            text: "Welcome to Card Club! Ready to test your starter deck at the Velvet Lounge?",
            choices: [
              { label: "Let's duel right now.", nextNodeId: "n2" },
              { label: "Tell me how you play.", nextNodeId: "n3" },
            ],
          },
          {
            id: "n2",
            speaker: "Luna Sparks",
            mood: "excited",
            text: "Love the confidence! Pick your strongest attribute and let's settle it on the table.",
            choices: [],
          },
          {
            id: "n3",
            speaker: "Luna Sparks",
            mood: "confident",
            text: "I keep a balanced hand—watch my FACE ratings closely. Ready when you are!",
            choices: [],
          },
        ],
        published: true,
      },
      {
        slug: "chapter-2-midnight-tactician",
        chapterNumber: 2,
        title: "Midnight Tactician",
        subtitle: "Outsmart Dante Cruz to unlock high-tier arena prestige.",
        botId: bots[1]._id,
        unlockLevel: 1,
        rewardCoins: 180,
        rewardExp: 120,
        nodes: [
          {
            id: "n1",
            speaker: "Dante Cruz",
            mood: "cool",
            text: "Raw ratings won't carry you here. I save my best cards for the exact turn they matter.",
            choices: [
              { label: "I'll beat your strategy.", nextNodeId: "n2" },
            ],
          },
          {
            id: "n2",
            speaker: "Dante Cruz",
            mood: "focused",
            text: "Then draw your cards. Let's see how you handle KINK and NASTY matchups.",
            choices: [],
          },
        ],
        published: true,
      },
    ]);
    console.log("[seed] Seeded story chapters");
  }

  const existingFetishes = await FetishModel.countDocuments();
  if (existingFetishes === 0) {
    await FetishModel.insertMany([
      {
        name: "Glamour",
        description: "High-fashion elegance, teasing confidence, and VIP allure.",
        active: true,
      },
      {
        name: "Dominance",
        description: "Commanding authority, bold control, and fierce rivalry.",
        active: true,
      },
      {
        name: "Playful",
        description: "Flirty banter, cheeky humor, and high-energy chemistry.",
        active: true,
      },
      {
        name: "Hardcore",
        description: "Unfiltered intensity, raw power, and relentless clashes.",
        active: true,
      },
    ]);
    console.log("[seed] Seeded default fetishes");
  }

  const adminEmail = "anshul_badoni@cardclub.local";
  const adminExists = await UserModel.findOne({
    $or: [{ username: "anshul_badoni" }, { email: adminEmail }],
  });
  if (!adminExists) {
    const passwordHash = await bcrypt.hash("password", 10);
    const admin = await UserModel.create({
      username: "anshul_badoni",
      email: adminEmail,
      passwordHash,
      role: "admin",
      coins: 1500,
      exp: 500,
      level: 5,
      gems: 50,
    });
    if (cards.length > 0) {
      await InventoryModel.insertMany(
        cards.slice(0, 4).map((c) => ({
          userId: admin._id,
          cardId: c._id,
          quantity: 1,
        }))
      );
    }
    console.log("[seed] Seeded admin account (anshul_badoni / password)");
  }

  await ensureObjectiveTemplatesSeeded();
}
