const crypto = require("crypto");

class EmailDeliveryUnavailableError extends Error {
  constructor(message = "Email delivery is unavailable right now.") {
    super(message);
    this.name = "EmailDeliveryUnavailableError";
    this.statusCode = 503;
  }
}

class EmailRecipientError extends Error {
  constructor(message = "We couldn't deliver a code to this email address. Please check it and try again.") {
    super(message);
    this.name = "EmailRecipientError";
    this.statusCode = 400;
  }
}

function maskEmail(addr) {
  const s = String(addr || "");
  const idx = s.indexOf("@");
  if (idx <= 0) return "***";
  return `${s[0]}***@${s.slice(idx + 1)}`;
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function emailShell(heading, bodyHtml, footerNote = "Thank you for choosing AaharNest — sourced from organic farms in Odisha.") {
  return `
    <div style="font-family:Arial,sans-serif;max-width:540px;margin:0 auto;padding:24px;background:#FAF6EE;color:#2C2C2C">
      <div style="height:4px;background:linear-gradient(90deg,#FF9933,#FFFFFF,#138808);margin-bottom:18px;border-radius:2px"></div>
      <h2 style="margin:0 0 12px;color:#174B36">${escapeHtml(heading)}</h2>
      <div style="font-size:14px;line-height:1.55">${bodyHtml}</div>
      <p style="margin:20px 0 0;font-size:12px;color:#555;border-top:1px solid #C6D3C8;padding-top:12px">${escapeHtml(footerNote)}</p>
    </div>
  `.trim();
}

function otpEmailHtml(code, purpose = "login") {
  const heading = purpose === "reset" ? "Reset your AaharNest password" : "Your AaharNest sign-in code";
  const lead =
    purpose === "reset"
      ? "Use this one-time code to reset your AaharNest password:"
      : "Use this one-time verification code to sign in to AaharNest:";
  return emailShell(
    heading,
    `
      <p style="margin:0 0 16px">${escapeHtml(lead)}</p>
      <div style="font-size:28px;font-weight:700;letter-spacing:6px;padding:14px 20px;background:#FFFFFF;border:1px solid #C6D3C8;border-radius:10px;text-align:center;color:#174B36">
        ${escapeHtml(code)}
      </div>
    `,
    "This code expires in 10 minutes. Never share it with anyone."
  );
}

function formatInr(n) {
  return `₹${Math.round(Number(n || 0)).toLocaleString("en-IN")}`;
}

function orderConfirmationEmailHtml(order) {
  const rows = (order.items || [])
    .map(
      (it) =>
        `<li>${escapeHtml(it.name)}${it.pack_size ? ` (${escapeHtml(it.pack_size)})` : ""} &times; ${Number(it.qty || 1)} &mdash; <b>${escapeHtml(formatInr(it.line_total))}</b></li>`
    )
    .join("");
  const payLabel =
    order.payment_method === "razorpay"
      ? `Paid online (${escapeHtml(order.razorpay_payment_id || "Razorpay")})`
      : "Cash on Delivery";
  return {
    subject: `Order Confirmed · ${order.order_number}`,
    html: emailShell(
      `Order ${order.order_number} Confirmed`,
      `
        <p>Namaskar ${escapeHtml(order.address?.full_name || "Customer")},</p>
        <p>Your AaharNest order <b>${escapeHtml(order.order_number)}</b> has been placed.</p>
        <ul style="padding-left:18px;margin:12px 0">${rows}</ul>
        <p><b>Total Payable:</b> ${escapeHtml(formatInr(order.grand_total))} &middot; <b>Payment:</b> ${payLabel}</p>
        <p><b>Delivery ETA:</b> ${escapeHtml(order.eta || "3-6 business days")}</p>
      `
    ),
  };
}

function paymentReminderEmailHtml(order) {
  return {
    subject: `Complete payment for order ${order.order_number}`,
    html: emailShell(
      "Complete Your AaharNest Payment",
      `
        <p>Your order <b>${escapeHtml(order.order_number)}</b> (${escapeHtml(formatInr(order.grand_total))}) is awaiting online payment.</p>
        <p>Items remain reserved until your payment hold window expires; after that the order cancels automatically and stock is released.</p>
      `
    ),
  };
}

function orderStatusEmailHtml(order, newStatus, extra = {}) {
  const readable = String(newStatus || "").replace(/_/g, " ");
  const shipLine = extra.shipment?.tracking_number
    ? `<p><b>Courier:</b> ${escapeHtml(extra.shipment.carrier || "Partner")} &middot; <b>Tracking No:</b> ${escapeHtml(extra.shipment.tracking_number)}</p>`
    : "";
  return {
    subject: `Order ${order.order_number} is now ${readable}`,
    html: emailShell(
      `Order Update: ${readable}`,
      `
        <p>Your AaharNest order <b>${escapeHtml(order.order_number)}</b> status has been updated to <b>${escapeHtml(readable)}</b>.</p>
        ${shipLine}
        ${extra.note ? `<p>Note: ${escapeHtml(extra.note)}</p>` : ""}
      `
    ),
  };
}

function orderCancelledEmailHtml(order, refundDoc = null) {
  const refundInfo = refundDoc
    ? `<p>A refund request (<b>${escapeHtml(refundDoc.refund_number)}</b>) for <b>${escapeHtml(formatInr(refundDoc.amount))}</b> has been logged for verification and processing.</p>`
    : order.payment_method === "cod"
      ? "<p>Because this was a Cash on Delivery order, no payment was charged.</p>"
      : "";
  return {
    subject: `Order ${order.order_number} Cancelled`,
    html: emailShell(
      `Order ${order.order_number} Cancelled`,
      `
        <p>Your order <b>${escapeHtml(order.order_number)}</b> has been cancelled.</p>
        ${order.cancel_reason ? `<p><b>Reason:</b> ${escapeHtml(order.cancel_reason)}</p>` : ""}
        ${refundInfo}
      `
    ),
  };
}

function refundStatusEmailHtml(refund) {
  return {
    subject: `Refund Update · ${refund.refund_number}`,
    html: emailShell(
      `Refund ${refund.refund_number} · ${refund.status}`,
      `
        <p>Refund <b>${escapeHtml(refund.refund_number)}</b> for order <b>${escapeHtml(refund.order_number)}</b> (${escapeHtml(formatInr(refund.amount))}) is currently <b>${escapeHtml(refund.status)}</b>.</p>
        ${refund.payout_reference ? `<p><b>Reference:</b> ${escapeHtml(refund.payout_reference)}</p>` : ""}
      `
    ),
  };
}

function supportTicketEmailHtml(ticket, replyMessage = null) {
  return {
    subject: `Support Ticket ${ticket.ticket_number} · ${replyMessage ? "Reply" : "Received"}`,
    html: emailShell(
      `Ticket ${ticket.ticket_number}`,
      replyMessage
        ? `<p>Our Customer Care desk replied on your ticket <b>${escapeHtml(ticket.ticket_number)}</b>:</p><p style="background:#FFF;padding:12px;border-radius:8px;border:1px solid #C6D3C8">${escapeHtml(replyMessage)}</p>`
        : `<p>Your support ticket <b>${escapeHtml(ticket.ticket_number)}</b> (${escapeHtml(ticket.category)}) has been logged. Our care team will respond shortly.</p>`
    ),
  };
}

function createEmailService({ config, transport = null }) {
  const emailCfg = config?.email || {};

  function isConfigured() {
    if (transport) return true;
    return (
      emailCfg.provider === "resend" &&
      Boolean(emailCfg.resendApiKey) &&
      Boolean(emailCfg.fromAddress)
    );
  }

  function status() {
    const fromAddr = emailCfg.fromAddress || null;
    const domain = fromAddr && fromAddr.includes("@") ? fromAddr.split("@")[1] : null;
    return {
      provider: emailCfg.provider || "resend",
      configured: isConfigured(),
      from: fromAddr,
      domain,
      reply_to: Boolean(emailCfg.replyTo),
      domain_verification_ready: Boolean(fromAddr && emailCfg.resendApiKey),
    };
  }

  async function sendEmail({ to, subject, html, idempotencyKey, attachments = null }) {
    if (transport) {
      return transport({ to, subject, html, idempotencyKey, attachments });
    }
    if (!isConfigured()) {
      throw new EmailDeliveryUnavailableError(
        "Email delivery is not configured right now. Please try again later."
      );
    }

    const fromHeader = emailCfg.fromName
      ? `${emailCfg.fromName} <${emailCfg.fromAddress}>`
      : emailCfg.fromAddress;
    const basePayload = {
      from: fromHeader,
      to: [to],
      subject,
      html,
      ...(emailCfg.replyTo ? { reply_to: emailCfg.replyTo } : {}),
    };
    const payload =
      Array.isArray(attachments) && attachments.length > 0
        ? {
            ...basePayload,
            attachments: attachments.map((a) => ({
              filename: a.filename,
              content: Buffer.isBuffer(a.content) ? a.content.toString("base64") : a.content,
            })),
          }
        : basePayload;
    const idem =
      idempotencyKey ||
      crypto.createHash("sha256").update(`${to}|${subject}|${Date.now()}`).digest("hex").slice(0, 32);

    const maxAttempts = Math.max(1, emailCfg.maxAttempts || 3);
    let lastErr = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch(emailCfg.resendApiUrl || "https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${emailCfg.resendApiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": idem,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(emailCfg.timeoutMs || 30000),
        });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          return data.id || null;
        }
        if (res.status === 422 && payload.attachments) {
          // Retry once without attachment so critical confirmation emails still reach the customer
          const retryRes = await fetch(emailCfg.resendApiUrl || "https://api.resend.com/emails", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${emailCfg.resendApiKey}`,
              "Content-Type": "application/json",
              "Idempotency-Key": `${idem}-noatt`,
            },
            body: JSON.stringify(basePayload),
            signal: AbortSignal.timeout(emailCfg.timeoutMs || 30000),
          });
          if (retryRes.ok) {
            const data = await retryRes.json().catch(() => ({}));
            return data.id || null;
          }
          throw new EmailRecipientError();
        }
        if (res.status === 422) {
          throw new EmailRecipientError();
        }
        if (res.status === 429 || res.status >= 500) {
          lastErr = new EmailDeliveryUnavailableError(`Resend HTTP ${res.status}`);
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, attempt * 300));
            continue;
          }
        }
        throw new EmailDeliveryUnavailableError(`Resend HTTP ${res.status}`);
      } catch (err) {
        if (err instanceof EmailRecipientError) throw err;
        lastErr = err instanceof EmailDeliveryUnavailableError ? err : new EmailDeliveryUnavailableError(err.message);
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, attempt * 300));
          continue;
        }
      }
    }

    console.warn(`[email] Delivery failed for ${maskEmail(to)}: ${lastErr?.message || "unknown"}`);
    throw lastErr || new EmailDeliveryUnavailableError();
  }

  /**
   * Non-blocking/best-effort transactional send used by checkout, status updates, and tickets
   * so an unconfigured or throttled mail provider never breaks committed database operations.
   */
  async function safeSendEmail({ to, subject, html, idempotencyKey, attachments = null }) {
    if (!to || !isConfigured()) {
      return { sent: false, reason: isConfigured() ? "missing_recipient" : "not_configured" };
    }
    try {
      const id = await sendEmail({ to, subject, html, idempotencyKey, attachments });
      return { sent: true, id };
    } catch (err) {
      console.warn(`[email] Deferred transactional notification for ${maskEmail(to)}: ${err.message}`);
      return { sent: false, reason: err.message };
    }
  }

  return {
    isConfigured,
    status,
    sendEmail,
    safeSendEmail,
    otpEmailHtml,
    orderConfirmationEmailHtml,
    paymentReminderEmailHtml,
    orderStatusEmailHtml,
    orderCancelledEmailHtml,
    refundStatusEmailHtml,
    supportTicketEmailHtml,
    maskEmail,
  };
}

module.exports = {
  EmailDeliveryUnavailableError,
  EmailRecipientError,
  maskEmail,
  otpEmailHtml,
  orderConfirmationEmailHtml,
  paymentReminderEmailHtml,
  orderStatusEmailHtml,
  orderCancelledEmailHtml,
  refundStatusEmailHtml,
  supportTicketEmailHtml,
  createEmailService,
};
