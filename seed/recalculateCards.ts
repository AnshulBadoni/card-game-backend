import { connectDatabase } from "../src/config/db.js";
import { CardModel } from "../src/modules/cards/card.model.js";
import {
  computeAss,
  computeBreasts,
  computeKink,
  computeOverall,
  computeRarityAndPrice,
} from "../src/utils/statCalculator.js";
import { classifyCardFromTags } from "../src/utils/typeClassifier.js";

async function main() {
  await connectDatabase();
  const cards = await CardModel.find({});
  console.log(`Found ${cards.length} cards in MongoDB.`);

  const beforeRarity: Record<string, number> = {
    Common: 0,
    Rare: 0,
    Epic: 0,
    Legendary: 0,
  };
  const afterRarity: Record<string, number> = {
    Common: 0,
    Rare: 0,
    Epic: 0,
    Legendary: 0,
  };

  let updatedCount = 0;

  for (const card of cards) {
    beforeRarity[card.rarity] = (beforeRarity[card.rarity] ?? 0) + 1;

    const attrs = {
      face: card.attributes.face,
      ass: card.attributes.ass,
      breasts: card.attributes.breasts,
      kink: card.attributes.kink,
      nasty: card.attributes.nasty,
      pop: card.attributes.pop ?? 65,
    };

    // For TPDB-imported cards with bio fields, recalculate measurement/trait-derived stats
    if (card.bio?.tpdbId) {
      attrs.ass = computeAss(card.bio.measurements);
      attrs.breasts = computeBreasts(card.bio.cupSize, card.bio.measurements);
      attrs.kink = computeKink(card.bio.tattoos, card.bio.piercings);
    }

    const overall = computeOverall(attrs);
    const { rarity, price } = computeRarityAndPrice(overall);
    afterRarity[rarity] = (afterRarity[rarity] ?? 0) + 1;

    card.attributes = attrs;
    card.overall = overall;
    card.rarity = rarity;
    card.price = price;
    if (!card.cardType) {
      const classified = classifyCardFromTags(
        card.bio?.traits ?? [],
        card.bio?.tpdbId ? "tpdb" : "manual"
      );
      card.cardType = classified.cardType;
      card.classification = {
        source: classified.source,
        matchedTags: classified.matchedTags,
        classifiedAt: classified.classifiedAt,
      };
    }
    await card.save();
    updatedCount++;
  }

  console.log(`Recalculated ${updatedCount} cards.`);
  console.log("Before rarity distribution:", beforeRarity);
  console.log("After rarity distribution:", afterRarity);
  process.exit(0);
}

main().catch((err) => {
  console.error("Recalculation failed:", err);
  process.exit(1);
});
