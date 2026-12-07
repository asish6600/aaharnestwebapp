const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const sharp = require("sharp");
const { ROOT_DIR } = require("../config/env");
const { safeJoinWithin } = require("../security/upload");

const SQUARE_SIZES = Object.freeze({
  160: 160,
  400: 400,
  800: 800,
  1200: 1200,
});
const AVIF_SIZES = new Set(["400", "800"]);
const LANDSCAPE_SPEC = Object.freeze({ name: "l1200", width: 1200, height: 675 });
const WM_DEFAULT = Object.freeze({ position: "bottom-right", scale: 1.0, opacity: 0.72, version: 1 });
const WM_POSITIONS = new Set(["bottom-right", "bottom-left", "top-right", "top-left"]);
const MIN_SIDE = 300;
const WARN_SIDE = 800;

const EXPECTED_SHARP_FORMAT = Object.freeze({
  webp: "webp",
  avif: "heif",
  jpg: "jpeg",
});

function resolveLogoPath() {
  const candidates = [
    path.join(ROOT_DIR, "backend", "assets", "aaharnest-mark.png"),
    path.join(ROOT_DIR, "frontend", "public", "brand", "aaharnest-mark.png"),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function computeDhash(buf) {
  const { data } = await sharp(buf)
    .rotate()
    .grayscale()
    .resize(9, 8, { kernel: sharp.kernel.lanczos3, fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  let bits = "";
  for (let y = 0; y < 8; y++) {
    const rowStart = y * 9;
    for (let x = 0; x < 8; x++) {
      bits += data[rowStart + x + 1] > data[rowStart + x] ? "1" : "0";
    }
  }
  return BigInt(`0b${bits}`).toString(16).padStart(16, "0");
}

function hammingHex64(a, b) {
  if (!a || !b || a.length !== 16 || b.length !== 16) return 64;
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (x > 0n) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}

async function inspectImage(buf) {
  const normalized = await sharp(buf).rotate().toBuffer({ resolveWithObject: true });
  const width = normalized.info.width || 0;
  const height = normalized.info.height || 0;
  const aspect = height > 0 ? Math.round((width / height) * 1000) / 1000 : 1;

  const { data: gray, info } = await sharp(normalized.data)
    .grayscale()
    .resize(512, 512, { fit: "inside", withoutEnlargement: true })
    .convolve({ width: 3, height: 3, kernel: [-1, -1, -1, -1, 8, -1, -1, -1, -1] })
    .raw()
    .toBuffer({ resolveWithObject: true });

  let sum = 0;
  let sumSq = 0;
  const n = info.width * info.height || 1;
  for (let i = 0; i < gray.length; i++) {
    const v = gray[i];
    sum += v;
    sumSq += v * v;
  }
  const mean = sum / n;
  const sharpness = Math.round(Math.max(0, sumSq / n - mean * mean) * 10) / 10;

  const flags = [];
  if (Math.min(width, height) < WARN_SIDE) {
    flags.push(`Low resolution (${width}×${height}px) — ${WARN_SIDE}px or more recommended`);
  }
  if (aspect < 0.6 || aspect > 1.8) {
    flags.push(`Unusual aspect ratio (${aspect.toFixed(2)}) — product will be padded to a square`);
  }
  if (sharpness < 60) {
    flags.push("Image looks blurry or soft");
  }
  return {
    width,
    height,
    aspect,
    sharpness,
    flags,
    format: normalized.info.format || "unknown",
  };
}

function median(values) {
  if (!values.length) return 248;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function computeEdgeColor(buf) {
  const { data, info } = await sharp(buf)
    .rotate()
    .removeAlpha()
    .resize(64, 64, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const rs = [];
  const gs = [];
  const bs = [];
  const pushPx = (x, y) => {
    const idx = (y * w + x) * 3;
    rs.push(data[idx]);
    gs.push(data[idx + 1]);
    bs.push(data[idx + 2]);
  };
  for (let x = 0; x < w; x++) {
    pushPx(x, 0);
    pushPx(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    pushPx(0, y);
    pushPx(w - 1, y);
  }
  return { r: median(rs), g: median(gs), b: median(bs), alpha: 1 };
}

async function buildContainedCanvas(buf, targetW, targetH, precomputedEdge = null) {
  const rotated = await sharp(buf)
    .rotate()
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .toBuffer({ resolveWithObject: true });
  const srcW = rotated.info.width;
  const srcH = rotated.info.height;

  if (srcW === srcH && targetW === targetH) {
    return sharp(rotated.data)
      .resize(targetW, targetH, { kernel: sharp.kernel.lanczos3, fit: "fill" })
      .toBuffer();
  }

  const scale = Math.min(targetW / srcW, targetH / srcH, 1.5);
  const fitW = Math.max(1, Math.round(srcW * scale));
  const fitH = Math.max(1, Math.round(srcH * scale));
  const bg = precomputedEdge || (await computeEdgeColor(rotated.data));

  const fitted = await sharp(rotated.data)
    .resize(fitW, fitH, { kernel: sharp.kernel.lanczos3, fit: "fill" })
    .toBuffer();

  return sharp({
    create: { width: targetW, height: targetH, channels: 3, background: bg },
  })
    .composite([
      {
        input: fitted,
        left: Math.max(0, Math.floor((targetW - fitW) / 2)),
        top: Math.max(0, Math.floor((targetH - fitH) / 2)),
      },
    ])
    .png()
    .toBuffer();
}

async function applyClassicEnhancement(buf) {
  return sharp(buf)
    .rotate()
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .modulate({ brightness: 1.02, saturation: 1.03 })
    .sharpen({ sigma: 0.9, m1: 0.5, m2: 1.2 })
    .jpeg({ quality: 95 })
    .toBuffer();
}

async function applyWatermarkToCanvas(canvasBuf, width, height, wmCfg = WM_DEFAULT) {
  const scale = Math.max(0.6, Math.min(1.6, Number(wmCfg?.scale || 1.0)));
  const opacity = Math.max(0.65, Math.min(0.8, Number(wmCfg?.opacity || 0.72)));
  const pos = WM_POSITIONS.has(wmCfg?.position) ? wmCfg.position : "bottom-right";

  const markH = Math.max(10, Math.round(Math.min(width, height) * 0.052 * scale));
  const pad = Math.max(3, Math.floor(markH / 3));
  const gap = Math.max(3, Math.floor(markH / 4));
  const fontSize = Math.max(8, Math.round(markH * 0.78));
  const textW = Math.round(fontSize * 5.2);
  const bw = Math.min(width - 8, markH + gap + textW + pad * 2);
  const bh = Math.min(height - 8, markH + pad * 2);
  const margin = Math.round(Math.min(width, height) * 0.035);
  const x = Math.max(0, Math.min(width - bw, pos.endsWith("right") ? width - bw - margin : margin));
  const y = Math.max(0, Math.min(height - bh, pos.startsWith("bottom") ? height - bh - margin : margin));

  const { data: cornerData } = await sharp(canvasBuf)
    .extract({ left: x, top: y, width: Math.max(1, bw), height: Math.max(1, bh) })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < cornerData.length; i++) {
    sum += cornerData[i];
    sumSq += cornerData[i] * cornerData[i];
  }
  const lum = cornerData.length ? sum / cornerData.length : 128;
  const std = Math.sqrt(Math.max(0, (cornerData.length ? sumSq / cornerData.length : 0) - lum * lum));
  const light = lum >= 140;
  const textFill = light ? "#174B36" : "#FFFFFF";
  const backing = std > 42 || (lum > 110 && lum < 160);
  const pillFill = light ? "rgba(255,255,255,0.52)" : "rgba(7,40,28,0.50)";

  const logoPath = resolveLogoPath();
  let logoHref = "";
  if (logoPath) {
    const b64 = fs.readFileSync(logoPath).toString("base64");
    logoHref = `<image href="data:image/png;base64,${b64}" x="${pad}" y="${pad}" width="${markH}" height="${markH}" />`;
  }
  const rx = Math.floor(bh / 2);
  const textX = pad + (logoHref ? markH + gap : 0);
  const textY = Math.round(bh / 2 + fontSize * 0.34);
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${bw}" height="${bh}">
      <g opacity="${opacity.toFixed(2)}">
        ${backing ? `<rect x="0" y="0" width="${bw}" height="${bh}" rx="${rx}" ry="${rx}" fill="${pillFill}" />` : ""}
        ${logoHref}
        <text x="${textX}" y="${textY}" font-family="Georgia,serif" font-weight="700" font-size="${fontSize}" fill="${textFill}">AaharNest</text>
      </g>
    </svg>`
  );

  const composited = await sharp(canvasBuf)
    .composite([{ input: svg, left: x, top: y }])
    .toBuffer();

  const bgL = Math.pow(lum / 255, 2.2);
  const fgL = light ? Math.pow((23 * 0.2126 + 75 * 0.7152 + 54 * 0.0722) / 255, 2.2) : 1.0;
  const contrast = Math.round(((Math.max(bgL, fgL) + 0.05) / (Math.min(bgL, fgL) + 0.05)) * 100) / 100;

  return {
    buffer: composited,
    info: {
      position: pos,
      scale,
      opacity,
      backing,
      contrast,
      visible: contrast >= 2.2 || backing,
    },
  };
}

async function encodeAndVerify({ canvasBuf, format, targetPath, expectedWidth, expectedHeight }) {
  let outBuf;
  if (format === "webp") {
    outBuf = await sharp(canvasBuf).webp({ quality: 84, effort: 3 }).toBuffer();
  } else if (format === "avif") {
    outBuf = await sharp(canvasBuf).avif({ quality: 55, effort: 1 }).toBuffer();
  } else if (format === "jpg") {
    outBuf = await sharp(canvasBuf).jpeg({ quality: 86, progressive: true, mozjpeg: true }).toBuffer();
  } else {
    throw new Error(`Unsupported derivative format: ${format}`);
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, outBuf);

  const readBack = fs.readFileSync(targetPath);
  if (!readBack || readBack.length === 0) {
    throw new Error(`Derivative verification failed (empty file): ${targetPath}`);
  }
  const meta = await sharp(readBack).metadata();
  const expectedFmt = EXPECTED_SHARP_FORMAT[format];
  const validFormat =
    meta.format === expectedFmt || (format === "avif" && (meta.format === "heif" || meta.format === "avif"));
  if (!validFormat || meta.width !== expectedWidth || meta.height !== expectedHeight) {
    throw new Error(
      `Derivative verification failed for ${targetPath}: got format=${meta.format} ${meta.width}x${meta.height}, expected ${expectedFmt} ${expectedWidth}x${expectedHeight}`
    );
  }
  return { bytes: readBack.length, width: meta.width, height: meta.height, format: meta.format };
}

async function renderDerivatives({ sourceBuf, storageRoot, recId, version = 1, watermarkCfg = null }) {
  const edgeColor = await computeEdgeColor(sourceBuf);
  const jobs = [
    ...Object.entries(SQUARE_SIZES).map(([name, side]) => ({ name, width: side, height: side })),
    { name: LANDSCAPE_SPEC.name, width: LANDSCAPE_SPEC.width, height: LANDSCAPE_SPEC.height },
  ];

  const derivatives = {};
  const checks = {};
  let watermarkInfo = null;

  for (const job of jobs) {
    let canvas = await buildContainedCanvas(sourceBuf, job.width, job.height, edgeColor);
    if (watermarkCfg) {
      const wm = await applyWatermarkToCanvas(canvas, job.width, job.height, watermarkCfg);
      canvas = wm.buffer;
      if (job.name === "1200") watermarkInfo = wm.info;
    }

    const formats = ["webp"];
    if (AVIF_SIZES.has(job.name)) formats.push("avif");
    if (job.name === "1200") formats.push("jpg");

    for (const fmt of formats) {
      const relParts = ["aaharnest", "img", recId, `v${version}`, `${job.name}.${fmt}`];
      const absPath = safeJoinWithin(storageRoot, ...relParts);
      const check = await encodeAndVerify({
        canvasBuf: canvas,
        format: fmt,
        targetPath: absPath,
        expectedWidth: job.width,
        expectedHeight: job.height,
      });
      const key = `${job.name}_${fmt}`;
      derivatives[key] = `/api/files/${relParts.join("/")}`;
      checks[key] = check;
    }
  }

  return { derivatives, checks, watermarkInfo };
}

function verifyExistingDerivativesOnDisk(storageRoot, derivatives) {
  if (!derivatives || typeof derivatives !== "object") return false;
  const requiredKeys = [
    "160_webp",
    "400_webp",
    "400_avif",
    "800_webp",
    "800_avif",
    "1200_webp",
    "1200_jpg",
    "l1200_webp",
  ];
  for (const k of requiredKeys) {
    const url = derivatives[k];
    if (!url || !url.startsWith("/api/files/")) return false;
    const rel = url.slice("/api/files/".length).split("/");
    const absPath = safeJoinWithin(storageRoot, ...rel);
    if (!fs.existsSync(absPath)) return false;
    if (fs.statSync(absPath).size <= 0) return false;
  }
  return true;
}

const IMAGE_SET_KEYS = [
  "160_webp",
  "400_webp",
  "800_webp",
  "1200_webp",
  "400_avif",
  "800_avif",
  "1200_jpg",
  "l1200_webp",
];

async function rebuildGallery(db, slug) {
  const p = await db
    .collection("products")
    .findOne({ slug }, { projection: { _id: 0, slug: 1, image: 1, images: 1, legacy_images: 1 } });
  if (!p) return null;

  let legacy = p.legacy_images;
  if (!legacy) {
    const baseImages =
      Array.isArray(p.images) && p.images.length
        ? p.images
        : p.image
          ? [p.image]
          : [];
    legacy = { image: p.image || baseImages[0] || "", images: baseImages };
    await db.collection("products").updateOne({ slug }, { $set: { legacy_images: legacy } });
  }

  const recs = await db
    .collection("product_images")
    .find({ product_slugs: slug, published_version: { $ne: null } }, { projection: { _id: 0 } })
    .toArray();
  recs.sort((a, b) => String(a.published_at || "").localeCompare(String(b.published_at || "")));

  const bySlot = new Map();
  for (const r of recs) {
    bySlot.set(Number(r.slot || 0), r);
  }

  const slotSet = new Set();
  for (let i = 0; i < (legacy.images || []).length; i++) slotSet.add(i);
  for (const s of bySlot.keys()) slotSet.add(s);
  const slots = Array.from(slotSet).sort((a, b) => a - b);

  const images = [];
  const imageSet = [];
  for (const s of slots) {
    const r = bySlot.get(s);
    if (r) {
      const v = (r.versions || []).find((x) => x.n === r.published_version);
      if (v && v.derivatives) {
        images.push(v.derivatives["1200_webp"] || v.derivatives["800_webp"]);
        const subset = {};
        for (const k of IMAGE_SET_KEYS) {
          if (v.derivatives[k]) subset[k] = v.derivatives[k];
        }
        imageSet.push(subset);
        continue;
      }
    }
    if (s < (legacy.images || []).length) {
      images.push(legacy.images[s]);
      imageSet.push(null);
    }
  }

  if (!images.length) return null;
  const primary = imageSet[0]?.["800_webp"] || images[0];
  await db.collection("products").updateOne(
    { slug },
    {
      $set: {
        image: primary,
        images,
        image_set: imageSet,
        updated_at: new Date().toISOString(),
      },
    }
  );
  return { slug, image: primary, images, image_set: imageSet };
}

module.exports = {
  SQUARE_SIZES,
  AVIF_SIZES,
  LANDSCAPE_SPEC,
  WM_DEFAULT,
  WM_POSITIONS,
  MIN_SIDE,
  WARN_SIDE,
  IMAGE_SET_KEYS,
  resolveLogoPath,
  sha256Buffer,
  computeDhash,
  hammingHex64,
  inspectImage,
  computeEdgeColor,
  buildContainedCanvas,
  applyClassicEnhancement,
  applyWatermarkToCanvas,
  renderDerivatives,
  verifyExistingDerivativesOnDisk,
  rebuildGallery,
};
