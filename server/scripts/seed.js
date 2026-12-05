const { loadConfig } = require("../config/env");
const { connectMongo, closeMongo } = require("../db");
const { seedDatabase } = require("../migrations/seed");

async function main() {
  const force = process.argv.includes("--force");
  const cfg = loadConfig();
  if (!cfg.mongoUrl) {
    console.error("ERROR: MONGO_URL must be set to run database seeding.");
    process.exit(1);
  }
  const handle = await connectMongo(cfg);
  try {
    const result = await seedDatabase(handle.db, { force });
    console.log("Seed completed:", JSON.stringify(result));
  } finally {
    await closeMongo();
  }
}

main().catch((err) => {
  console.error("Seed failed:", err.message);
  process.exit(1);
});
