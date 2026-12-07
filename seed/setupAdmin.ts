import bcrypt from "bcryptjs";
import { connectDatabase } from "../src/config/db.js";
import { CardModel } from "../src/modules/cards/card.model.js";
import { InventoryModel } from "../src/modules/inventory/inventory.model.js";
import { UserModel } from "../src/modules/users/user.model.js";

async function main() {
  await connectDatabase();

  // Remove old demo admin account if present
  const removed = await UserModel.deleteMany({
    $or: [{ email: "admin@cardclub.local" }, { username: "ClubAdmin" }],
  });
  console.log(`Removed demo admin accounts: ${removed.deletedCount}`);

  const passwordHash = await bcrypt.hash("password", 10);
  const existing = await UserModel.findOne({
    $or: [
      { username: "anshul_badoni" },
      { email: "anshul_badoni@cardclub.local" },
    ],
  });

  if (existing) {
    existing.username = "anshul_badoni";
    existing.email = "anshul_badoni@cardclub.local";
    existing.passwordHash = passwordHash;
    existing.role = "admin";
    await existing.save();
    console.log("Updated existing admin account: anshul_badoni");
  } else {
    const admin = await UserModel.create({
      username: "anshul_badoni",
      email: "anshul_badoni@cardclub.local",
      passwordHash,
      role: "admin",
      coins: 1500,
      exp: 500,
      level: 5,
      gems: 50,
    });
    const cards = await CardModel.find({ active: true }).limit(4);
    if (cards.length > 0) {
      await InventoryModel.insertMany(
        cards.map((c) => ({
          userId: admin._id,
          cardId: c._id,
          quantity: 1,
        }))
      );
    }
    console.log("Created admin account: anshul_badoni");
  }

  process.exit(0);
}

main().catch((err) => {
  console.error("Failed to setup admin:", err);
  process.exit(1);
});
