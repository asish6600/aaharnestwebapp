/**
 * Secure server-side initial Super Admin provisioning CLI (never runs automatically at boot
 * and never exposes browser endpoints).
 *
 * Usage:
 *   node server/scripts/provision-super-admin.js add --email admin@aaharnest.com --name "Founder" [--password-env ADMIN_PASSWORD]
 *   node server/scripts/provision-super-admin.js unlock --email admin@aaharnest.com
 *   node server/scripts/provision-super-admin.js reset-mfa --email admin@aaharnest.com
 *   node server/scripts/provision-super-admin.js list
 */
const crypto = require("crypto");
const { loadConfig, cleanStr } = require("../config/env");
const { connectMongo, closeMongo } = require("../db");
const { hashPassword } = require("../security/password");
const { createStudioSecurity, passwordProblems, publicStaff } = require("../security/studio-auth");

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function generateTemporaryPassword() {
  return `An#${crypto.randomBytes(12).toString("base64url")}9!`;
}

/**
 * Provision an initial Super Admin account in MongoDB with mandatory password rotation and MFA setup.
 */
async function provisionSuperAdmin({
  db,
  client = null,
  config = {},
  email,
  name = "Store Administrator",
  password = null,
}) {
  const normEmail = String(email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(normEmail)) {
    throw new Error("A valid work email address is required to provision Super Admin.");
  }

  const displayName = String(name || "").trim();
  if (displayName.length < 2) {
    throw new Error("Staff name must be at least 2 characters.");
  }

  const existing = await db.collection("staff").findOne({ email: normEmail }, { projection: { _id: 0, id: 1 } });
  if (existing) {
    throw new Error(`Staff account already exists for ${normEmail}. Use unlock or reset-mfa instead.`);
  }

  const rawPw = password ? String(password) : generateTemporaryPassword();
  const problems = passwordProblems(rawPw, normEmail);
  if (problems.length > 0) {
    throw new Error(`Initial password failed strength policy (${problems.join(", ")}).`);
  }

  const nowIso = new Date().toISOString();
  const doc = {
    id: crypto.randomUUID(),
    email: normEmail,
    name: displayName,
    roles: ["super_admin"],
    status: "ACTIVE",
    password_hash: await hashPassword(rawPw),
    must_change_password: true,
    mfa_enabled: false,
    mfa_secret_enc: null,
    recovery_codes: [],
    failed_logins: 0,
    locked_until: null,
    created_at: nowIso,
    updated_at: nowIso,
    created_by: "server-cli",
  };

  await db.collection("staff").insertOne(doc);

  const studioSec = createStudioSecurity({ db, config, client });
  await studioSec.audit("staff.super_admin_provisioned", {
    actor: { id: "system-cli", email: "server-cli", roles: ["system"] },
    targetType: "staff",
    targetId: normEmail,
    after: { roles: doc.roles, status: doc.status, must_change_password: true },
  });

  return {
    staff: publicStaff(doc),
    temporaryPassword: password ? null : rawPw,
  };
}

async function unlockStaffAccount({ db, client = null, config = {}, email }) {
  const normEmail = String(email || "").trim().toLowerCase();
  const res = await db.collection("staff").findOneAndUpdate(
    { email: normEmail },
    { $set: { failed_logins: 0, locked_until: null, updated_at: new Date().toISOString() } },
    { projection: { _id: 0, id: 1, email: 1 }, returnDocument: "after" }
  );
  if (!res) {
    throw new Error(`No staff account found for ${normEmail}.`);
  }
  const studioSec = createStudioSecurity({ db, config, client });
  await studioSec.audit("staff.unlocked", {
    actor: { id: "system-cli", email: "server-cli", roles: ["system"] },
    targetType: "staff",
    targetId: normEmail,
  });
  return res;
}

async function resetStaffMfa({ db, client = null, config = {}, email }) {
  const normEmail = String(email || "").trim().toLowerCase();
  const res = await db.collection("staff").findOneAndUpdate(
    { email: normEmail },
    {
      $set: {
        mfa_enabled: false,
        mfa_secret_enc: null,
        recovery_codes: [],
        mfa_used_codes: [],
        updated_at: new Date().toISOString(),
      },
    },
    { projection: { _id: 0, id: 1, email: 1 }, returnDocument: "after" }
  );
  if (!res) {
    throw new Error(`No staff account found for ${normEmail}.`);
  }
  await db.collection("staff_sessions").deleteMany({ staff_id: res.id });
  const studioSec = createStudioSecurity({ db, config, client });
  await studioSec.audit("staff.mfa_reset", {
    actor: { id: "system-cli", email: "server-cli", roles: ["system"] },
    targetType: "staff",
    targetId: normEmail,
  });
  return res;
}

function parseCliArgs(argv) {
  const cmd = argv[2] || "list";
  const opts = {};
  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        opts[key] = next;
        i += 1;
      } else {
        opts[key] = "true";
      }
    }
  }
  return { cmd, opts };
}

async function runCli() {
  const config = loadConfig(process.env);
  const { cmd, opts } = parseCliArgs(process.argv);
  const state = await connectMongo(config);
  try {
    if (cmd === "add") {
      const email = opts.email || cleanStr(process.env.ADMIN_EMAIL, "");
      const name = opts.name || cleanStr(process.env.ADMIN_NAME, "Store Administrator");
      const pwEnvName = opts["password-env"] || "ADMIN_PASSWORD";
      const explicitPw = cleanStr(process.env[pwEnvName], "");
      const out = await provisionSuperAdmin({
        db: state.db,
        client: state.client,
        config,
        email,
        name,
        password: explicitPw || null,
      });
      console.log(`Provisioned Super Admin: ${out.staff.email} (db=${config.dbName}, must_change_password=true, mfa_enabled=false)`);
      if (out.temporaryPassword) {
        console.log(`One-time password (shown once; change + enrol TOTP MFA on first sign-in): ${out.temporaryPassword}`);
      } else {
        console.log(`Using initial password from environment variable ${pwEnvName}; user must change it and enrol MFA at first sign-in.`);
      }
    } else if (cmd === "unlock") {
      await unlockStaffAccount({ db: state.db, client: state.client, config, email: opts.email || process.env.ADMIN_EMAIL });
      console.log("Staff account unlocked.");
    } else if (cmd === "reset-mfa") {
      await resetStaffMfa({ db: state.db, client: state.client, config, email: opts.email || process.env.ADMIN_EMAIL });
      console.log("Staff MFA reset; authenticator enrolment required at next sign-in.");
    } else if (cmd === "list") {
      const rows = await state.db
        .collection("staff")
        .find({}, { projection: { _id: 0, id: 1, email: 1, name: 1, roles: 1, status: 1, mfa_enabled: 1 } })
        .sort({ created_at: 1 })
        .toArray();
      console.log(JSON.stringify({ db: config.dbName, count: rows.length, staff: rows }, null, 2));
    } else {
      throw new Error(`Unknown command ${JSON.stringify(cmd)}. Use add | unlock | reset-mfa | list.`);
    }
  } finally {
    await closeMongo();
  }
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error("[provision-super-admin]", err.message);
    process.exit(1);
  });
}

module.exports = {
  generateTemporaryPassword,
  provisionSuperAdmin,
  unlockStaffAccount,
  resetStaffMfa,
  parseCliArgs,
};
