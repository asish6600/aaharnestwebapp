const crypto = require("crypto");

const SESSION_COOKIE = "an_session";
const DEFAULT_ABSOLUTE_DAYS = 14;
const DEFAULT_IDLE_MINUTES = 1440; // 24 hours idle expiry

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

function createSessionService({ db, config }) {
  const absoluteDays = config?.session?.absoluteDays || DEFAULT_ABSOLUTE_DAYS;
  const idleMinutes = config?.session?.idleMinutes || DEFAULT_IDLE_MINUTES;

  async function createSession(userId, meta = {}) {
    const token = crypto.randomBytes(32).toString("base64url");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + absoluteDays * 86400 * 1000);
    await db.collection("sessions").insertOne({
      token_hash: hashToken(token),
      user_id: userId,
      created_at: now.toISOString(),
      last_active_at: now.toISOString(),
      expires_at: expiresAt,
      user_agent: meta.userAgent ? String(meta.userAgent).slice(0, 200) : undefined,
    });
    return token;
  }

  async function resolveUserFromToken(token) {
    if (!token || typeof token !== "string") return null;
    const th = hashToken(token);
    const sess = await db.collection("sessions").findOne({ token_hash: th }, { projection: { _id: 0 } });
    if (!sess) return null;

    const nowMs = Date.now();
    const expMs = sess.expires_at ? new Date(sess.expires_at).getTime() : 0;
    const lastActiveMs = sess.last_active_at
      ? new Date(sess.last_active_at).getTime()
      : new Date(sess.created_at || 0).getTime();

    if (!expMs || nowMs >= expMs || (idleMinutes > 0 && nowMs - lastActiveMs > idleMinutes * 60 * 1000)) {
      await db.collection("sessions").deleteOne({ token_hash: th });
      return null;
    }

    const user = await db.collection("users").findOne(
      { id: sess.user_id },
      { projection: { _id: 0, password_hash: 0 } }
    );
    if (!user || user.account_status === "DELETED") {
      await db.collection("sessions").deleteOne({ token_hash: th });
      return null;
    }

    // Refresh idle timestamp when stale by > 60 seconds
    if (nowMs - lastActiveMs > 60 * 1000) {
      await db.collection("sessions").updateOne(
        { token_hash: th },
        { $set: { last_active_at: new Date(nowMs).toISOString() } }
      );
    }

    return user;
  }

  async function revokeSession(token) {
    if (!token) return;
    await db.collection("sessions").deleteOne({ token_hash: hashToken(token) });
  }

  async function revokeAllSessions(userId) {
    if (!userId) return;
    await db.collection("sessions").deleteMany({ user_id: userId });
  }

  return {
    createSession,
    resolveUserFromToken,
    revokeSession,
    revokeAllSessions,
  };
}

module.exports = {
  SESSION_COOKIE,
  hashToken,
  createSessionService,
};
