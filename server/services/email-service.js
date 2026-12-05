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

function otpEmailHtml(code, purpose = "login") {
  const heading = purpose === "reset" ? "Reset your AaharNest password" : "Your AaharNest sign-in code";
  const lead =
    purpose === "reset"
      ? "Use this one-time code to reset your AaharNest password:"
      : "Use this one-time verification code to sign in to AaharNest:";
  return `
    <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#FAF6EE;color:#2C2C2C">
      <h2 style="margin:0 0 12px;color:#174B36">${escapeHtml(heading)}</h2>
      <p style="margin:0 0 16px">${escapeHtml(lead)}</p>
      <div style="font-size:28px;font-weight:700;letter-spacing:6px;padding:14px 20px;background:#FFFFFF;border:1px solid #C6D3C8;border-radius:10px;text-align:center;color:#174B36">
        ${escapeHtml(code)}
      </div>
      <p style="margin:16px 0 0;font-size:13px;color:#555">This code expires in 10 minutes. Never share it with anyone.</p>
    </div>
  `.trim();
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
    return {
      provider: emailCfg.provider || "resend",
      configured: isConfigured(),
      from: emailCfg.fromAddress || null,
      reply_to: Boolean(emailCfg.replyTo),
    };
  }

  async function sendEmail({ to, subject, html, idempotencyKey }) {
    if (transport) {
      return transport({ to, subject, html, idempotencyKey });
    }
    if (!isConfigured()) {
      throw new EmailDeliveryUnavailableError(
        "Email delivery is not configured right now. Please try again later."
      );
    }

    const fromHeader = emailCfg.fromName
      ? `${emailCfg.fromName} <${emailCfg.fromAddress}>`
      : emailCfg.fromAddress;
    const payload = {
      from: fromHeader,
      to: [to],
      subject,
      html,
      ...(emailCfg.replyTo ? { reply_to: emailCfg.replyTo } : {}),
    };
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

  return {
    isConfigured,
    status,
    sendEmail,
    otpEmailHtml,
    maskEmail,
  };
}

module.exports = {
  EmailDeliveryUnavailableError,
  EmailRecipientError,
  maskEmail,
  otpEmailHtml,
  createEmailService,
};
