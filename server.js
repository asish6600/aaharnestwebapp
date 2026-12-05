const { loadConfig } = require("./server/config/env");
const { connectMongo, closeMongo, getMongo } = require("./server/db");
const { seedDatabase } = require("./server/migrations/seed");
const { createApp } = require("./server/app");

async function startServer() {
  const config = loadConfig();
  let dbState = null;

  try {
    dbState = await connectMongo(config);
    console.log(
      `[AaharNest] Connected to MongoDB (${config.dbName}, transactions=${dbState.supportsTransactions})`
    );
    if (config.seedOnStartup && !config.isProd) {
      const seedRes = await seedDatabase(dbState.db);
      console.log("[AaharNest] Seed check complete:", JSON.stringify(seedRes));
    }
  } catch (err) {
    console.error("[AaharNest] MongoDB startup failed:", err.message);
    if (config.isProd) {
      process.exit(1);
    }
  }

  const app = createApp({
    config,
    getDbState: () => getMongo() || dbState,
  });

  const server = app.listen(config.port, config.host, () => {
    console.log(`AaharNest server listening on http://${config.host}:${config.port} (env=${config.appEnv})`);
  });

  async function shutdown(signal) {
    console.log(`[AaharNest] ${signal} received, shutting down gracefully...`);
    server.close(async () => {
      try {
        await closeMongo();
      } catch (err) {
        console.error("[AaharNest] Error closing MongoDB:", err.message);
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  }

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

startServer().catch((err) => {
  console.error("[AaharNest] Fatal startup error:", err);
  process.exit(1);
});
