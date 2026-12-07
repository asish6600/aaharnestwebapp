const { z } = require("zod");
const { emailField, parseBody } = require("./schemas");

const URL_CTRL_RE = /[\u0000-\u001f\u007f\s]/;

function validateSafeUrl(raw, { allowRelative = false, allowEmpty = true } = {}) {
  if (raw === null || raw === undefined) return "";
  if (typeof raw !== "string") {
    throw new Error("URL must be a string.");
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    if (allowEmpty) return "";
    throw new Error("URL cannot be empty.");
  }
  if (URL_CTRL_RE.test(trimmed)) {
    throw new Error("URL contains invalid characters.");
  }
  if (allowRelative && /^\/(?!\/)/.test(trimmed)) {
    return trimmed;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Please enter a valid http:// or https:// URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only http:// and https:// URLs are permitted.");
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    throw new Error("URL must not contain credentials and must include a hostname.");
  }
  return parsed.toString();
}

function safeUrlField({ allowRelative = false, allowEmpty = true, max = 500 } = {}) {
  return z
    .string()
    .trim()
    .max(max)
    .transform((val, ctx) => {
      try {
        return validateSafeUrl(val, { allowRelative, allowEmpty });
      } catch (err) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: err.message });
        return z.NEVER;
      }
    });
}

const shipmentUpdateSchema = z
  .object({
    provider: z.string().trim().max(60).optional(),
    carrier: z.string().trim().max(80).optional(),
    tracking_number: z.string().trim().max(120).optional(),
    tracking_url: safeUrlField({ allowRelative: false, allowEmpty: true, max: 500 }).optional().nullable(),
    note: z.string().trim().max(300).optional(),
  })
  .strict();

const coinsConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    earn_pct: z.coerce.number().min(0).max(50).optional(),
    coin_value: z.coerce.number().min(0.01).max(100).optional(),
    max_redeem_pct: z.coerce.number().min(0).max(100).optional(),
    min_redeem: z.coerce.number().int().min(0).max(100000).optional(),
    expiry_days: z.coerce.number().int().min(0).max(3650).optional(),
    excluded_categories: z.array(z.string().trim().max(80)).max(100).optional(),
    mfa_code: z.string().trim().max(12).optional().nullable(),
  })
  .strict();

const coinsAdjustSchema = z
  .object({
    email: emailField,
    coins: z.coerce
      .number()
      .int("Coins must be a whole number.")
      .refine((n) => n !== 0 && Math.abs(n) <= 100000, "Coins must be a non-zero integer within ±100,000."),
    reason: z.string().trim().min(3, "Email, non-zero coins, and reason are required.").max(300),
    mfa_code: z.string().trim().max(12).optional().nullable(),
  })
  .strict();

const mobileResetSchema = z
  .object({
    email: emailField,
    reason: z.string().trim().min(10, "Customer email and reason (>= 10 chars) required.").max(300),
    mfa_code: z.string().trim().max(12).optional().nullable(),
  })
  .strict();

const refundCreateSchema = z
  .object({
    order_number: z.string().trim().min(4, "Order number is required.").max(40),
    type: z.enum(["REFUND", "RETURN", "CANCELLATION"]).default("REFUND"),
    reason: z
      .enum(["DAMAGED", "MISSING_ITEM", "INCORRECT_ITEM", "FOOD_QUALITY", "PAYMENT_ISSUE", "CANCELLED", "OTHER"])
      .default("OTHER"),
    amount: z.coerce.number().positive("Refund amount must be positive.").max(1000000),
    description: z.string().trim().min(5, "Description (>= 5 chars) is required.").max(1000),
    ticket_number: z.string().trim().max(40).optional().nullable(),
    items: z.array(z.any()).max(100).optional().default([]),
  })
  .strict();

const refundActionSchema = z
  .object({
    action: z.enum(["verify", "approve", "initiate", "reconcile", "record_payout", "reject"]),
    mfa_code: z.string().trim().max(12).optional().nullable(),
    note: z.string().trim().max(500).optional().nullable(),
    payout_reference: z.string().trim().max(120).optional().nullable(),
  })
  .strict();

const studioLoginSchema = z
  .object({
    email: emailField,
    password: z.string().min(1, "Email and password are required.").max(200),
  })
  .strict();

const staffCreateSchema = z
  .object({
    email: emailField,
    name: z.string().trim().min(1, "Valid name, email, and at least one role are required.").max(80),
    roles: z.array(z.string().trim().min(1).max(40)).min(1, "At least one role is required.").max(10),
  })
  .strict();

const staffPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    roles: z.array(z.string().trim().min(1).max(40)).min(1).max(10).optional(),
    status: z.enum(["ACTIVE", "DISABLED"]).optional(),
  })
  .strict();

const ticketPatchSchema = z
  .object({
    status: z.enum(["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER", "RESOLVED", "CLOSED"]).optional(),
    priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).optional(),
    assigned_to: z.string().trim().max(80).optional().nullable(),
    escalation_status: z.enum(["NONE", "ESCALATED", "IN_REVIEW", "RESOLVED"]).optional(),
    escalated: z.boolean().optional(),
    internal_note: z.string().trim().max(1000).optional().nullable(),
  })
  .strict();

const ticketReplySchema = z
  .object({
    message: z.string().trim().min(1, "Reply message is required.").max(4000),
    status: z.enum(["OPEN", "IN_PROGRESS", "WAITING_CUSTOMER", "RESOLVED", "CLOSED"]).optional(),
  })
  .strict();

const chatEscalateSchema = z
  .object({
    summary: z.string().trim().min(5, "Provide an escalation summary (5–1000 characters).").max(1000),
    intent: z.string().trim().max(40).optional().default("OTHER"),
    priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).optional(),
    assigned_to: z.string().trim().max(80).optional().nullable(),
    ticket_number: z.string().trim().max(40).optional().nullable(),
  })
  .strict();

const chatEscalationPatchSchema = z
  .object({
    escalation_status: z.enum(["NONE", "ESCALATED", "IN_REVIEW", "RESOLVED"]).optional(),
    assigned_to: z.string().trim().max(80).optional().nullable(),
  })
  .strict();

module.exports = {
  validateSafeUrl,
  safeUrlField,
  parseStudioBody: parseBody,
  shipmentUpdateSchema,
  coinsConfigSchema,
  coinsAdjustSchema,
  mobileResetSchema,
  refundCreateSchema,
  refundActionSchema,
  studioLoginSchema,
  staffCreateSchema,
  staffPatchSchema,
  ticketPatchSchema,
  ticketReplySchema,
  chatEscalateSchema,
  chatEscalationPatchSchema,
};
