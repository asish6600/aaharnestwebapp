class SmsDeliveryUnavailableError extends Error {
  constructor(message = "SMS delivery is not available right now.") {
    super(message);
    this.name = "SmsDeliveryUnavailableError";
    this.statusCode = 503;
  }
}

function normalizeIndianMobile(raw) {
  const digits = String(raw || "").replace(/[\s\-()]/g, "");
  const stripped = digits.replace(/^(\+?91|0)(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(stripped) ? stripped : null;
}

function createSmsService({ config, transport = null }) {
  const smsCfg = config?.sms || {};

  function isConfigured() {
    if (transport) return true;
    return (
      smsCfg.provider === "msg91" &&
      Boolean(smsCfg.msg91AuthKey) &&
      Boolean(smsCfg.msg91TemplateId)
    );
  }

  async function sendOtp(mobile, code) {
    if (transport) {
      return transport({ mobile, code });
    }
    if (!isConfigured()) {
      throw new SmsDeliveryUnavailableError(
        "SMS verification is not configured right now. Please try again later."
      );
    }
    const url = new URL("https://control.msg91.com/api/v5/otp");
    url.searchParams.set("template_id", smsCfg.msg91TemplateId);
    url.searchParams.set("mobile", `91${mobile}`);
    url.searchParams.set("otp", code);
    const res = await fetch(url, {
      method: "POST",
      headers: { authkey: smsCfg.msg91AuthKey },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new SmsDeliveryUnavailableError(`MSG91 HTTP ${res.status}`);
    }
  }

  return {
    isConfigured,
    providerName: transport ? "test" : isConfigured() ? "msg91" : "unconfigured",
    sendOtp,
  };
}

module.exports = {
  SmsDeliveryUnavailableError,
  normalizeIndianMobile,
  createSmsService,
};
