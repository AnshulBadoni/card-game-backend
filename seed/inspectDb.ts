import { connectDatabase } from "../src/config/db.js";
import { BotModel } from "../src/modules/bots/bot.model.js";
import { CardModel } from "../src/modules/cards/card.model.js";

async function main() {
  await connectDatabase();
  const bots = await BotModel.find({});
  console.log("Total bots in DB:", bots.length);
  for (const b of bots) {
    console.log({
      id: b._id.toString(),
      name: b.name,
      kind: b.kind,
      active: b.active,
      avatarUrl: b.avatarUrl,
      bannerUrl: b.bannerUrl,
    });
  }
  const cardsCount = await CardModel.countDocuments({});
  console.log("Total cards in DB:", cardsCount);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
