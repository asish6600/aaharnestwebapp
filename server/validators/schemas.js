const { z } = require("zod");

const INDIAN_STATES = new Set([
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Andaman and Nicobar Islands",
  "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Lakshadweep",
  "Puducherry",
]);

const ADDRESS_LABELS = new Set(["Home", "Work", "Parents", "Other"]);

const emailField = z
  .string({ error: "Please enter a valid email address." })
  .trim()
  .toLowerCase()
  .email("Please enter a valid email address.")
  .max(254);

const authCheckSchema = z.object({
  email: emailField,
});

const otpRequestSchema = z.object({
  email: emailField,
});

const otpVerifySchema = z.object({
  email: emailField,
  code: z.string().trim().regex(/^\d{6}$/, "Please enter the 6-digit verification code."),
  name: z.string().trim().max(80).optional().nullable(),
});

const loginSchema = z.object({
  email: emailField,
  password: z.string().min(1, "Password is required.").max(200),
});

const forgotPasswordSchema = z.object({
  email: emailField,
});

const resetPasswordSchema = z.object({
  email: emailField,
  code: z.string().trim().regex(/^\d{6}$/, "Please enter the 6-digit reset code."),
  new_password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(200, "Password is too long."),
});

const slugField = z
  .string()
  .trim()
  .min(1, "Product slug is required.")
  .max(120)
  .regex(/^[a-z0-9-]+$/, "Invalid item identifier.");

const cartAddSchema = z.object({
  slug: slugField,
  qty: z.coerce.number().int("Quantity must be a whole number.").min(1).max(99).default(1),
});

const cartUpdateSchema = z.object({
  qty: z.coerce.number().int("Quantity must be a whole number.").min(0).max(99),
});

const comboAddSchema = z.object({
  items: z
    .array(
      z.object({
        slug: slugField,
        qty: z.coerce.number().int().min(1).max(10).default(1),
      })
    )
    .min(2, "Pick at least 2 items for your combo box.")
    .max(12, "You can add at most 12 entries to a combo box."),
});

const pincodeSchema = z.object({
  pin: z.string().trim().regex(/^[1-9][0-9]{5}$/, "Please enter a valid 6-digit Indian PIN code."),
});

const addressSchema = z
  .object({
    full_name: z.string().trim().min(1, "Full name is required.").max(120),
    mobile: z
      .string()
      .trim()
      .refine(
        (v) => /^(\+?91)?[6-9][0-9]{9}$/.test(v.replace(/[\s-]/g, "")),
        "Please enter a valid 10-digit Indian mobile number."
      ),
    address: z.string().trim().min(1, "Address is required.").max(300),
    apartment: z.string().trim().max(120).optional().nullable(),
    landmark: z.string().trim().max(160).optional().nullable(),
    city: z.string().trim().min(1, "City is required.").max(100),
    state: z
      .string()
      .trim()
      .refine(
        (v) => INDIAN_STATES.has(v.replace(/ & /g, " and ")),
        "Please choose a state or union territory from the list."
      ),
    pincode: z.string().trim().regex(/^[1-9][0-9]{5}$/, "Please enter a valid 6-digit Indian PIN code."),
    district: z.string().trim().max(100).optional().nullable(),
    label: z
      .string()
      .trim()
      .optional()
      .nullable()
      .refine((v) => !v || ADDRESS_LABELS.has(v), "Label must be Home, Work, Parents or Other."),
    is_default: z.boolean().optional().nullable(),
    locality: z.string().trim().max(120).optional().nullable(),
    country: z.string().trim().max(60).optional().default("India"),
    place_id: z.string().trim().max(200).optional().nullable(),
    latitude: z.number().min(-90).max(90).optional().nullable(),
    longitude: z.number().min(-180).max(180).optional().nullable(),
  })
  .strict();

const orderCreateSchema = z.object({
  address: addressSchema.extend({
    mobile: z
      .string()
      .trim()
      .refine(
        (v) => /^[6-9][0-9]{9}$/.test(v.replace(/[\s-]/g, "").replace(/^\+?91/, "")),
        "Please enter a valid 10-digit Indian mobile number."
      )
      .transform((v) => v.replace(/[\s-]/g, "").replace(/^\+?91/, "")),
  }),
  payment_method: z.enum(["cod", "razorpay"]).default("cod"),
  donation_amount: z.coerce.number().int().refine((n) => [0, 1, 2].includes(n), "Invalid donation amount.").default(0),
  save_address: z.boolean().default(true),
  use_coins: z.boolean().default(false),
  idempotency_key: z.string().trim().min(8).max(128).optional(),
});

const profileUpdateSchema = z
  .object({
    display_name: z.string().trim().min(1).max(80).optional(),
    city: z.string().trim().max(80).optional().nullable(),
    language: z.enum(["en-IN", "hi-IN", "or-IN", "bn-IN", "gu-IN", "ta-IN", "te-IN"]).optional(),
  })
  .strict();

const preferencesSchema = z
  .object({
    dietary_preference: z.string().trim().max(60).optional().nullable(),
    cuisine_preferences: z.array(z.string().trim().max(60)).max(20).optional().nullable(),
    meal_preferences: z.array(z.string().trim().max(60)).max(20).optional().nullable(),
    allergies: z.array(z.string().trim().max(60)).max(20).optional().nullable(),
    notification_new_recipe: z.boolean().optional().nullable(),
  })
  .strict();

const reviewSchema = z.object({
  rating: z.coerce.number().int().min(1).max(5),
  title: z.string().trim().max(120).optional().default(""),
  body: z.string().trim().max(2000).optional().default(""),
});

const mobileRequestSchema = z.object({
  mobile: z.string().trim().min(10).max(20),
});

const mobileVerifySchema = z.object({
  code: z.string().trim().min(4).max(8),
});

const supportFormSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(100).optional().default("Guest"),
  email: emailField.optional(),
  subject: z.string().trim().max(200).optional().default("Customer Support"),
  category: z.string().trim().max(80).optional().default("general"),
  message: z.string().trim().max(4000).default(""),
  website: z.string().max(200).optional().nullable(),
});

const CHAT_LANG_SET = new Set(["en", "hi", "or", "bn", "gu", "ta", "te"]);

const chatStartSchema = z
  .object({
    name: z.string().trim().min(1, "Please enter your name.").max(80).default("Guest"),
    email: emailField,
    phone: z
      .string()
      .trim()
      .regex(/^[0-9+\-\s()]{10,15}$/, "Please enter a valid phone number.")
      .refine((v) => {
        const digits = v.replace(/\D/g, "");
        return digits.length >= 10 && digits.length <= 13;
      }, "Please enter a valid phone number."),
    lang: z
      .string()
      .trim()
      .max(8)
      .default("en")
      .transform((l) => (CHAT_LANG_SET.has(l) ? l : "en")),
    consent: z.boolean().optional().default(true),
  })
  .strict();

const chatMessageSchema = z
  .object({
    text: z.string().trim().min(1, "Message cannot be empty.").max(2000),
    lang: z.string().trim().max(8).optional().nullable(),
  })
  .strict();

const pageviewSchema = z.object({
  path: z.string().trim().min(1).max(500).default("/"),
  referrer: z.string().trim().max(500).optional().nullable(),
  lang: z.string().trim().max(16).optional().nullable(),
});

const orderRefSchema = z.object({
  order_number: z.string().trim().min(4).max(40),
});

const orderCancelSchema = z.object({
  reason: z.string().trim().max(300).optional().default("Cancelled by customer before packing"),
});

const razorpayVerifySchema = z.object({
  order_number: z.string().trim().min(4).max(40),
  razorpay_order_id: z.string().trim().min(4).max(100),
  razorpay_payment_id: z.string().trim().min(4).max(100),
  razorpay_signature: z.string().trim().min(16).max(200),
});

const razorpayFailSchema = z.object({
  order_number: z.string().trim().min(4).max(40),
  reason: z.string().trim().max(300).optional().nullable(),
  code: z.string().trim().max(80).optional().nullable(),
  payment_id: z.string().trim().max(80).optional().nullable(),
  dismissed: z.boolean().optional().default(false),
});

function parseBody(schema, body) {
  const res = schema.safeParse(body ?? {});
  if (!res.success) {
    const first = res.error.issues[0];
    const msg = first?.message || "Invalid input.";
    const err = new Error(msg);
    err.statusCode = 400;
    throw err;
  }
  return res.data;
}

module.exports = {
  INDIAN_STATES,
  ADDRESS_LABELS,
  emailField,
  authCheckSchema,
  otpRequestSchema,
  otpVerifySchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  cartAddSchema,
  cartUpdateSchema,
  comboAddSchema,
  pincodeSchema,
  addressSchema,
  orderCreateSchema,
  profileUpdateSchema,
  preferencesSchema,
  reviewSchema,
  mobileRequestSchema,
  mobileVerifySchema,
  supportFormSchema,
  chatStartSchema,
  chatMessageSchema,
  pageviewSchema,
  orderRefSchema,
  orderCancelSchema,
  razorpayVerifySchema,
  razorpayFailSchema,
  parseBody,
};
