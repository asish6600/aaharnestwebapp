const crypto = require("crypto");
const { timingSafeMatch } = require("../security/csrf");

const SUPPORT_LANGS = new Set(["en", "hi", "or", "bn", "gu", "ta", "te"]);
const TICKET_INTENTS = new Set(["PAYMENT", "REFUND", "DAMAGED", "WRONG_ITEM", "CANCELLATION"]);
const CHAT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CHAT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHAT_TOKEN_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{32,128})$/i;
const CHAT_MAX_MESSAGES = 200;

function hashChatCapability(chatId, secret) {
  return crypto.createHash("sha256").update(`${String(chatId)}:${String(secret)}`).digest("hex");
}

function parseChatToken(rawToken) {
  const clean = String(rawToken || "").trim();
  const match = clean.match(CHAT_TOKEN_RE);
  if (!match) return null;
  return { chatId: match[1].toLowerCase(), secret: match[2] };
}

function normLang(lang) {
  const s = String(lang || "en").slice(0, 2).toLowerCase();
  return SUPPORT_LANGS.has(s) ? s : "en";
}

function classifySupportIntent(text) {
  const lower = String(text || "").toLowerCase();
  if (/(deducted|charged twice|debited|money cut|payment fail)/.test(lower)) return "PAYMENT";
  if (/(refund|money back)/.test(lower)) return "REFUND";
  if (/(damaged|broken|spoiled|stale|expired|defect)/.test(lower)) return "DAMAGED";
  if (/(wrong item|missing item|missing product)/.test(lower)) return "WRONG_ITEM";
  if (/(cancel order|cancel my order)/.test(lower)) return "CANCELLATION";
  if (/(ship|deliver|eta|days|track)/.test(lower)) return "DELIVERY";
  if (/(cod|cash|pay)/.test(lower)) return "COD";
  return "GENERAL";
}

function buildRuleReply(intent) {
  switch (intent) {
    case "PAYMENT":
      return "I've flagged your payment concern for our care desk right away. Please keep your order number handy while our team reviews it.";
    case "REFUND":
      return "I've escalated your refund inquiry to our care desk. Approved refunds are processed back to the original payment method promptly.";
    case "DAMAGED":
    case "WRONG_ITEM":
      return "We're sorry to hear that. If an item arrives damaged or incorrect, our care team will arrange a replacement or refund within 48 hours of delivery.";
    case "DELIVERY":
      return "Orders ship from Odisha and reach most Indian PIN codes in 3–6 business days. Shipping is free on orders ₹499+, and ₹49 below that.";
    case "COD":
      return "Cash on Delivery (COD) is available across serviceable PIN codes with no extra fee.";
    default:
      return "Thank you for writing to AaharNest! We deliver pan-India within 3–6 business days, with free shipping on orders ₹499 and above. For anything specific, feel free to share your order number.";
  }
}

function createSupportRepo({ db, config, emailService = null }) {
  async function createSupportRequest(input) {
    if (input.website) return; // honeypot
    await db.collection("support_requests").insertOne({
      id: crypto.randomUUID(),
      name: input.name,
      email: input.email || null,
      subject: input.subject,
      category: input.category,
      message: input.message,
      status: "OPEN",
      created_at: new Date().toISOString(),
    });
    if (emailService && input.email) {
      const msg = emailService.supportTicketEmailHtml({
        ticket_number: input.subject || "SUPPORT",
        category: input.category,
      });
      await emailService.safeSendEmail({
        to: input.email,
        subject: `Support inquiry received: ${input.subject || "AaharNest Support"}`,
        html: msg.html,
        idempotencyKey: `supreq:${input.email}:${Date.now()}`,
      });
    }
  }

  function presentChatThread(chat, msgs) {
    return {
      chat_id: chat.id,
      customer: { name: chat.customer?.name || "" },
      lang: normLang(chat.lang),
      messages: msgs.map((m) => ({
        role: m.role,
        text: m.text,
        at: m.at,
        ticket_number: m.ticket_number || null,
      })),
    };
  }

  async function authorizeChatAccess({ chatId, user = null, chatToken = null } = {}) {
    const cleanId = String(chatId || "").trim().toLowerCase();
    if (!CHAT_UUID_RE.test(cleanId)) {
      return { ok: false, status: 400, detail: "Invalid support chat identifier." };
    }
    const chat = await db.collection("chat_sessions").findOne({ id: cleanId }, { projection: { _id: 0 } });
    if (!chat) {
      return { ok: false, status: 404, detail: "Chat not found. Please start a new chat." };
    }
    if (chat.capability_revoked === true) {
      return { ok: false, status: 401, detail: "This support session has been closed. Please start a new chat." };
    }
    if (chat.capability_expires_at && new Date(chat.capability_expires_at).getTime() <= Date.now()) {
      return { ok: false, status: 401, detail: "This support session has expired. Please start a new chat." };
    }

    if (chat.user_id) {
      if (!user) {
        return { ok: false, status: 401, detail: "Please sign in to access this support conversation." };
      }
      if (user.id !== chat.user_id) {
        return { ok: false, status: 403, detail: "You don't have permission to access this support conversation." };
      }
      return { ok: true, chat };
    }

    const parsed = parseChatToken(chatToken);
    if (!parsed) {
      return { ok: false, status: 401, detail: "Support session authorization is required. Please start a new chat." };
    }
    if (parsed.chatId !== chat.id || !chat.capability_hash) {
      return { ok: false, status: 403, detail: "Invalid support session authorization." };
    }
    const expectedHash = hashChatCapability(chat.id, parsed.secret);
    if (!timingSafeMatch(expectedHash, String(chat.capability_hash))) {
      return { ok: false, status: 403, detail: "Invalid support session authorization." };
    }
    return { ok: true, chat };
  }

  async function startChat(input, user) {
    const lang = normLang(input.lang);
    const orders = user?.id
      ? await db
          .collection("orders")
          .find({ user_id: user.id }, { projection: { _id: 0, order_number: 1, status: 1 } })
          .sort({ created_at: -1 })
          .limit(5)
          .toArray()
      : [];
    const id = crypto.randomUUID();
    const rawSecret = crypto.randomBytes(32).toString("base64url");
    const capabilityToken = `${id}.${rawSecret}`;
    const capabilityHash = hashChatCapability(id, rawSecret);
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const first = String(input.name || "there").split(/\s+/)[0] || "there";
    const greeting = orders.length
      ? `Namaskar ${first}! Welcome back to AaharNest Support. Your latest order ${orders[0].order_number} is currently ${orders[0].status}. How can I help today?`
      : `Namaskar ${first}! Welcome to AaharNest Support. How can I help with your order, organic staples, or delivery today?`;

    const chat = {
      id,
      customer: { name: input.name, email: input.email, phone: input.phone },
      lang,
      user_id: user?.id || null,
      order_numbers: orders.map((o) => o.order_number),
      capability_hash: capabilityHash,
      capability_expires_at: new Date(nowMs + CHAT_TTL_MS),
      capability_revoked: false,
      created_at: now,
      updated_at: now,
    };
    await db.collection("chat_sessions").insertOne({ ...chat });
    await db.collection("chat_messages").insertOne({
      id: crypto.randomUUID(),
      chat_id: id,
      role: "assistant",
      text: greeting,
      intent: "GENERAL",
      at: now,
    });

    return {
      payload: {
        chat_id: id,
        customer: { name: chat.customer.name },
        lang,
        messages: [{ role: "assistant", text: greeting, at: now }],
        suggestions: ["Delivery time & shipping", "Track my order", "Cash on Delivery", "Returns & refunds"],
      },
      capabilityToken,
    };
  }

  async function getChat(chatId, auth = {}) {
    const gate = await authorizeChatAccess({ chatId, ...auth });
    if (!gate.ok) return { error: gate.status, detail: gate.detail };
    const msgs = await db
      .collection("chat_messages")
      .find({ chat_id: gate.chat.id }, { projection: { _id: 0 } })
      .sort({ at: 1 })
      .limit(CHAT_MAX_MESSAGES)
      .toArray();
    return { chat: presentChatThread(gate.chat, msgs) };
  }

  async function getCurrentChat(auth = {}) {
    const parsed = parseChatToken(auth.chatToken);
    if (!parsed) {
      return { active: false, chat: null, clearCookie: false };
    }
    const gate = await authorizeChatAccess({ chatId: parsed.chatId, user: auth.user, chatToken: auth.chatToken });
    if (!gate.ok) {
      return { active: false, chat: null, clearCookie: true };
    }
    const msgs = await db
      .collection("chat_messages")
      .find({ chat_id: gate.chat.id }, { projection: { _id: 0 } })
      .sort({ at: 1 })
      .limit(CHAT_MAX_MESSAGES)
      .toArray();
    return { active: true, ...presentChatThread(gate.chat, msgs), clearCookie: false };
  }

  async function addChatMessage(chatId, input, auth = {}) {
    const gate = await authorizeChatAccess({ chatId, ...auth });
    if (!gate.ok) return { error: gate.status, detail: gate.detail };
    const chat = gate.chat;

    const existingCount = await db.collection("chat_messages").countDocuments({ chat_id: chat.id });
    if (existingCount >= CHAT_MAX_MESSAGES) {
      return { error: 429, detail: "This chat has reached its message limit. Please start a new chat." };
    }

    const now = new Date().toISOString();
    const userMsg = {
      id: crypto.randomUUID(),
      chat_id: chat.id,
      role: "user",
      text: input.text,
      at: now,
    };
    await db.collection("chat_messages").insertOne({ ...userMsg });

    const intent = classifySupportIntent(input.text);
    let reply = buildRuleReply(intent);
    let ticketNumber = null;

    if (TICKET_INTENTS.has(intent)) {
      ticketNumber = `TKT-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
      const ticketDoc = {
        id: crypto.randomUUID(),
        ticket_number: ticketNumber,
        chat_id: chat.id,
        email: chat.customer?.email || null,
        customer_name: chat.customer?.name || "Customer",
        category: intent,
        status: "OPEN",
        priority: intent === "PAYMENT" ? "HIGH" : "NORMAL",
        summary: input.text.slice(0, 300),
        created_at: now,
        updated_at: now,
      };
      await db.collection("support_tickets").insertOne(ticketDoc);
      if (emailService && ticketDoc.email) {
        const msg = emailService.supportTicketEmailHtml(ticketDoc);
        await emailService.safeSendEmail({
          to: ticketDoc.email,
          subject: msg.subject,
          html: msg.html,
          idempotencyKey: `tkt:${ticketNumber}`,
        });
      }
      reply = `${reply}\n\nSupport ticket ${ticketNumber} has been logged for our care team.`;
    }

    const botMsg = {
      id: crypto.randomUUID(),
      chat_id: chat.id,
      role: "assistant",
      text: reply,
      intent,
      ticket_number: ticketNumber,
      at: new Date().toISOString(),
    };
    await db.collection("chat_messages").insertOne({ ...botMsg });
    await db.collection("chat_sessions").updateOne({ id: chat.id }, { $set: { updated_at: botMsg.at } });

    const allMsgs = await db
      .collection("chat_messages")
      .find({ chat_id: chat.id }, { projection: { _id: 0 } })
      .sort({ at: 1 })
      .limit(CHAT_MAX_MESSAGES)
      .toArray();

    return {
      reply,
      intent,
      ticket_number: ticketNumber,
      message: { role: "assistant", text: reply, at: botMsg.at, ticket_number: ticketNumber },
      messages: allMsgs.map((m) => ({
        role: m.role,
        text: m.text,
        at: m.at,
        ticket_number: m.ticket_number || null,
      })),
    };
  }

  async function revokeChat(chatId, auth = {}) {
    const gate = await authorizeChatAccess({ chatId, ...auth });
    if (!gate.ok) return { error: gate.status, detail: gate.detail };
    await db.collection("chat_sessions").updateOne(
      { id: gate.chat.id },
      { $set: { capability_revoked: true, capability_revoked_at: new Date().toISOString() } }
    );
    return { status: "ok" };
  }

  async function getSiteIntegrations() {
    const row =
      (await db.collection("app_config").findOne({ key: "site_integrations" }, { projection: { _id: 0 } })) ||
      {};
    const seo =
      (await db.collection("app_config").findOne({ key: "seo_studio" }, { projection: { _id: 0 } })) || {};
    return {
      ga4_measurement_id: row.ga4_measurement_id || null,
      adsense_publisher_id: row.adsense_publisher_id || null,
      search_console_verification: row.search_console_verification || null,
      gtm_container_id: row.gtm_container_id || null,
      bing_verification: row.bing_verification || null,
      ads_conversion_id: seo.ads_conversion_id || null,
      ads_conversion_label: seo.ads_conversion_label || null,
      adsense_approved: Boolean(seo.adsense_approved),
      site_url: seo.live_site_url || null,
      updated_at: row.updated_at || null,
    };
  }

  async function recordPageView(input) {
    const now = new Date();
    await db.collection("page_views").insertOne({
      id: crypto.randomUUID(),
      path: input.path,
      referrer: input.referrer || null,
      lang: input.lang || null,
      day: now.toISOString().slice(0, 10),
      created_at: now.toISOString(),
    });
  }

  async function listFaqs() {
    return db
      .collection("faqs")
      .find(
        { status: "PUBLISHED", deleted: { $ne: true } },
        { projection: { _id: 0, id: 1, question: 1, answer: 1, group: 1, order: 1 } }
      )
      .sort({ group: 1, order: 1 })
      .limit(300)
      .toArray();
  }

  async function getLegalOverride(slug) {
    const page = await db
      .collection("legal_pages")
      .findOne({ slug }, { projection: { _id: 0, published: 1 } });
    if (!page || !page.published) return null;
    const p = page.published;
    return {
      title: p.title,
      intro: p.intro || "",
      sections: p.sections || [],
      published_at: p.published_at || null,
    };
  }

  async function getTrustMarks(previewHost = false) {
    const doc =
      (await db.collection("app_config").findOne({ key: "trust_marks" }, { projection: { _id: 0 } })) || {};
    const saved = doc.value || {};
    const defaults = {
      fssai: { key: "fssai", title: "FSSAI Licensed", subtitle: "Food Safety and Standards Authority of India" },
      iso22000: { key: "iso22000", title: "ISO 22000", subtitle: "Food Safety Management System" },
      iso9001: { key: "iso9001", title: "ISO 9001", subtitle: "Quality Management System (QMS)" },
    };
    const demoNumbers = new Set(["10026XXXXXXXXX", "IN-22000-1234", "IN-9001-1234"]);
    const today = new Date().toISOString().slice(0, 10);
    const marks = [];
    for (const [k, meta] of Object.entries(defaults)) {
      const v = saved[k] || {};
      const num = String(v.number || "").trim();
      const until = String(v.valid_until || "").trim();
      const placeholder = !num || demoNumbers.has(num.toUpperCase());
      const expired = Boolean(until) && until < today;
      const enabled = v.enabled !== false;
      // Expired marks are never shown; placeholder marks only render as samples on non-prod preview hosts
      if (enabled && !expired && (previewHost || !placeholder)) {
        marks.push({
          key: k,
          title: meta.title,
          subtitle: meta.subtitle,
          number: placeholder ? "" : num,
          logo_url: v.logo_url || "",
          placeholder,
        });
      }
    }
    return { marks, preview: previewHost };
  }

  async function getProductSeo(slug, lang = "en") {
    const { reviewedLangs } = require("../routes/seo-public");
    const p = await db
      .collection("products")
      .findOne({ slug, status: "PUBLISHED" }, { projection: { _id: 0, name: 1, short_description: 1, seo: 1, seo_title: 1, seo_description: 1, seo_faqs: 1, rating: 1, rating_count: 1, i18n: 1 } });
    if (!p) return null;
    const seo = p.seo || {};
    const langs = reviewedLangs(p, "product");
    const tr = lang && lang !== "en" && langs.includes(lang) && p.i18n?.[lang]?.reviewed ? p.i18n[lang] : null;
    return {
      slug,
      seo: {
        seo_title: seo.seo_title || p.seo_title || `${p.name} | AaharNest`,
        meta_description: seo.meta_description || p.seo_description || p.short_description || "",
        image_alt: seo.image_alt || p.name,
        noindex: Boolean(seo.noindex),
      },
      faqs: p.seo_faqs || [],
      langs,
      rating: p.rating ?? null,
      rating_count: Number.isInteger(Number(p.rating_count)) ? Number(p.rating_count) : 0,
      translation: tr ? { name: tr.name, description: tr.description || tr.short_description || "" } : null,
    };
  }

  async function getTicketForChat(ticketNumber, chatId, auth = {}) {
    const resolvedChatId = chatId || parseChatToken(auth.chatToken)?.chatId || "";
    const gate = await authorizeChatAccess({ chatId: resolvedChatId, ...auth });
    if (!gate.ok) return { error: gate.status, detail: gate.detail };
    const t = await db
      .collection("support_tickets")
      .findOne(
        { ticket_number: String(ticketNumber || "").toUpperCase(), chat_id: gate.chat.id },
        { projection: { _id: 0 } }
      );
    if (!t) return { error: 404, detail: "Ticket not found for this chat." };
    return {
      ticket: {
        ticket_number: t.ticket_number,
        category: t.category,
        status: t.status,
        summary: t.summary || "",
        created_at: t.created_at,
      },
    };
  }

  return {
    createSupportRequest,
    startChat,
    getChat,
    getCurrentChat,
    addChatMessage,
    revokeChat,
    getTicketForChat,
    getSiteIntegrations,
    recordPageView,
    listFaqs,
    getLegalOverride,
    getTrustMarks,
    getProductSeo,
    mapsKey: config?.googleMapsBrowserKey || "",
  };
}

module.exports = {
  CHAT_TTL_MS,
  CHAT_MAX_MESSAGES,
  hashChatCapability,
  parseChatToken,
  createSupportRepo,
};
