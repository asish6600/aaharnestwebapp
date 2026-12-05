const crypto = require("crypto");

let argon2Lib = null;
try {
  argon2Lib = require("argon2");
} catch {
  argon2Lib = null;
}

const DEFAULT_MEM_KIB = 65536;
const DEFAULT_PASSES = 3;
const DEFAULT_PARALLELISM = 4;
const HASH_LEN = 32;

function toB64NoPad(buf) {
  return buf.toString("base64").replace(/=+$/, "");
}

function hashWithNativeArgon2(secret) {
  const nonce = crypto.randomBytes(16);
  const tag = crypto.argon2Sync("argon2id", {
    message: Buffer.from(String(secret), "utf8"),
    nonce,
    parallelism: DEFAULT_PARALLELISM,
    tagLength: HASH_LEN,
    memory: DEFAULT_MEM_KIB,
    passes: DEFAULT_PASSES,
  });
  return `$argon2id$v=19$m=${DEFAULT_MEM_KIB},t=${DEFAULT_PASSES},p=${DEFAULT_PARALLELISM}$${toB64NoPad(nonce)}$${toB64NoPad(tag)}`;
}

function verifyWithNativeArgon2(phc, secret) {
  const m = /^\$(argon2(?:id|i|d))\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(
    String(phc || "")
  );
  if (!m) return false;
  const [, algo, , mem, passes, par, saltB64, hashB64] = m;
  try {
    const nonce = Buffer.from(saltB64, "base64");
    const expected = Buffer.from(hashB64, "base64");
    if (!nonce.length || !expected.length) return false;
    const derived = crypto.argon2Sync(algo, {
      message: Buffer.from(String(secret), "utf8"),
      nonce,
      parallelism: Number(par),
      tagLength: expected.length,
      memory: Number(mem),
      passes: Number(passes),
    });
    return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
  } catch {
    return false;
  }
}

/**
 * Hash a password or OTP using Argon2id in standard PHC format compatible with Python argon2-cffi.
 */
async function hashPassword(password) {
  const pw = String(password || "");
  if (argon2Lib && typeof argon2Lib.hash === "function") {
    return argon2Lib.hash(pw, {
      type: argon2Lib.argon2id,
      memoryCost: DEFAULT_MEM_KIB,
      timeCost: DEFAULT_PASSES,
      parallelism: DEFAULT_PARALLELISM,
      hashLength: HASH_LEN,
    });
  }
  if (typeof crypto.argon2Sync === "function") {
    return hashWithNativeArgon2(pw);
  }
  throw new Error("Argon2id hashing is unavailable in this runtime.");
}

/**
 * Verify a password or OTP against an Argon2id/Argon2i/Argon2d PHC hash (including legacy Python hashes).
 */
async function verifyPassword(storedHash, password) {
  if (!storedHash || typeof storedHash !== "string" || !password) return false;
  const pw = String(password);
  if (!storedHash.startsWith("$argon2")) {
    return false;
  }
  if (argon2Lib && typeof argon2Lib.verify === "function") {
    try {
      return await argon2Lib.verify(storedHash, pw);
    } catch {
      return false;
    }
  }
  if (typeof crypto.argon2Sync === "function") {
    return verifyWithNativeArgon2(storedHash, pw);
  }
  return false;
}

module.exports = {
  hashPassword,
  verifyPassword,
  hashWithNativeArgon2,
  verifyWithNativeArgon2,
};
