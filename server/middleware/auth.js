const { SESSION_COOKIE } = require("../security/session");

function createAuthMiddleware({ sessionService }) {
  function extractToken(req) {
    const cookieToken = req.cookies?.[SESSION_COOKIE];
    if (cookieToken) return cookieToken;
    const auth = req.get("Authorization") || "";
    if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
    return null;
  }

  async function attachOptionalUser(req, _res, next) {
    try {
      const token = extractToken(req);
      req.user = token ? await sessionService.resolveUserFromToken(token) : null;
      req.sessionToken = token || null;
      return next();
    } catch (err) {
      return next(err);
    }
  }

  async function requireAuth(req, res, next) {
    try {
      const token = extractToken(req);
      const user = token ? await sessionService.resolveUserFromToken(token) : null;
      if (!user) {
        return res.status(401).json({ detail: "Please sign in to continue." });
      }
      req.user = user;
      req.sessionToken = token;
      return next();
    } catch (err) {
      return next(err);
    }
  }

  return {
    attachOptionalUser,
    requireAuth,
  };
}

module.exports = {
  createAuthMiddleware,
};
