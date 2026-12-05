const express = require("express");
const cookieParser = require("cookie-parser");
const path = require("path");
const fs = require("fs");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const APP_ENV = String(process.env.APP_ENV || "development").split("#")[0].trim() || "development";
const BUILD_DIR = path.join(__dirname, "frontend", "build");
const STORE_PATH = path.join(__dirname, "server", "store.js");
const ROUTES_PATH = path.join(__dirname, "server", "routes.js");
const SEED_PATH = path.join(__dirname, "server", "seed-data.json");

const MEDIA_DIRS = [
  path.join(__dirname, "server", "assets", "media"),
  path.join(__dirname, "backend", "assets", "media"),
];
const MEDIA_NAME_RE = /^[0-9a-f]{64}\.(?:jpe?g|png|webp)$/;
const MIME_TYPES = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function readSeedSummary() {
  try {
    if (!fs.existsSync(SEED_PATH)) return {};
    const seed = JSON.parse(fs.readFileSync(SEED_PATH, "utf8"));
    return {
      categories: (seed.categories || []).length,
      products: (seed.products || []).length,
      recipes: (seed.recipes || []).length,
      articles: (seed.articles || []).length,
      campaigns: (seed.campaigns || []).length,
      farmers: (seed.farmers || []).length,
    };
  } catch {
    return {};
  }
}

function createPhase1Router() {
  const router = express.Router();
  const seedSummary = readSeedSummary();

  router.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      phase: 1,
      env: APP_ENV,
      runtime: "node",
      ...seedSummary,
    });
  });

  router.get("/media/:name", (req, res) => {
    const name = req.params.name || "";
    if (!MEDIA_NAME_RE.test(name)) {
      return res.status(404).json({ detail: "File not found" });
    }
    const dir = MEDIA_DIRS.find((d) => fs.existsSync(path.join(d, name)));
    if (!dir) {
      return res.status(404).json({ detail: "File not found" });
    }
    const ext = name.split(".").pop().toLowerCase();
    res.setHeader("Content-Type", MIME_TYPES[ext] || "application/octet-stream");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.sendFile(path.join(dir, name));
  });

  router.use((_req, res) => {
    res.status(501).json({
      detail: "Node.js API persistence and endpoints are scheduled for Phase 2.",
    });
  });

  return router;
}

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", Number(process.env.TRUSTED_PROXY_HOPS || 1));
app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());

if (fs.existsSync(STORE_PATH) && fs.existsSync(ROUTES_PATH)) {
  const { createStore } = require("./server/store");
  const { createApiRouter } = require("./server/routes");
  const store = createStore();
  app.use("/api", createApiRouter(store));
} else {
  app.use("/api", createPhase1Router());
}

app.use("/api/{*path}", (_req, res) => {
  res.status(404).json({ detail: "API endpoint not found" });
});

if (fs.existsSync(BUILD_DIR)) {
  app.use(
    express.static(BUILD_DIR, {
      maxAge: "1d",
      setHeaders: (res, filePath) => {
        if (filePath.endsWith(".html")) {
          res.setHeader("Cache-Control", "no-cache");
        }
      },
    })
  );

  app.get("/{*path}", (req, res, next) => {
    if (req.path.startsWith("/api/")) return next();
    res.sendFile(path.join(BUILD_DIR, "index.html"));
  });
} else {
  app.get("/{*path}", (_req, res) => {
    res
      .status(503)
      .send("Frontend build not found. Run `npm run build` to build the AaharNest storefront.");
  });
}

app.use((err, _req, res, _next) => {
  console.error("[AaharNest server error]", err);
  res.status(500).json({ detail: "Internal server error" });
});

app.listen(PORT, HOST, () => {
  console.log(`AaharNest server listening on http://${HOST}:${PORT}`);
});
