const crypto = require("crypto");

const RZP_API_BASE = "https://api.razorpay.com/v1";
const MIN_PAISE = 100;

class PaymentGatewayError extends Error {
  constructor(statusCode, detail, { ambiguous = false, retryable = false, gatewayCode = null } = {}) {
    super(detail);
    this.name = "PaymentGatewayError";
    this.statusCode = statusCode;
    this.detail = detail;
    this.ambiguous = Boolean(ambiguous);
    this.retryable = Boolean(retryable);
    this.gatewayCode = gatewayCode;
  }
}

function toPaise(rupees) {
  return Math.round(Number(rupees || 0) * 100);
}

function timingSafeHexMatch(expectedHex, actual) {
  if (!expectedHex || typeof actual !== "string") return false;
  const norm = actual.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(norm) || norm.length !== expectedHex.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expectedHex, "utf8"), Buffer.from(norm, "utf8"));
}

function createRazorpayService({ config, transport = null }) {
  const payCfg = config?.payments || {};

  function getKeys() {
    const keyId = String(payCfg.razorpayKeyId || "").trim();
    const keySecret = String(payCfg.razorpayKeySecret || "").trim();
    if (!keyId || !keySecret) return null;
    // Live keys are refused unless explicitly permitted (sandbox-first safeguard)
    if (!keyId.startsWith("rzp_test_") && !payCfg.allowLive) {
      return null;
    }
    return {
      keyId,
      keySecret,
      mode: keyId.startsWith("rzp_test_") ? "test" : "live",
    };
  }

  function isEnabled() {
    return Boolean(getKeys());
  }

  function publicConfig(holdMinutes = 30) {
    const k = getKeys();
    return {
      razorpay_enabled: Boolean(k),
      mode: k ? k.mode : null,
      hold_minutes: holdMinutes,
    };
  }

  function verifyPaymentSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature) {
    const k = getKeys();
    if (!k || !razorpayOrderId || !razorpayPaymentId || !razorpaySignature) return false;
    const expected = crypto
      .createHmac("sha256", k.keySecret)
      .update(`${razorpayOrderId}|${razorpayPaymentId}`)
      .digest("hex");
    return timingSafeHexMatch(expected, razorpaySignature);
  }

  function verifyWebhookSignature(rawBody, signatureHeader) {
    const secret = String(payCfg.razorpayWebhookSecret || "").trim();
    if (!secret || !signatureHeader || rawBody === undefined || rawBody === null) return false;
    const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");
    const expected = crypto.createHmac("sha256", secret).update(buf).digest("hex");
    return timingSafeHexMatch(expected, signatureHeader);
  }

  async function request(method, apiPath, body = null, extraHeaders = {}) {
    const k = getKeys();
    if (!k) {
      throw new PaymentGatewayError(
        400,
        "Online payment is not available right now. Please choose Cash on Delivery.",
        { ambiguous: false, retryable: false, gatewayCode: "GATEWAY_DISABLED" }
      );
    }

    if (transport) {
      return transport({ method, path: apiPath, body, headers: extraHeaders, keys: k });
    }

    const authHeader = `Basic ${Buffer.from(`${k.keyId}:${k.keySecret}`).toString("base64")}`;
    let resp;
    try {
      resp = await fetch(`${RZP_API_BASE}${apiPath}`, {
        method,
        headers: {
          Authorization: authHeader,
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...extraHeaders,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(20000),
      });
    } catch (err) {
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      throw new PaymentGatewayError(
        isTimeout ? 504 : 502,
        isTimeout
          ? "Payment gateway timed out before confirming the outcome."
          : "Could not reach the payment gateway.",
        { ambiguous: true, retryable: true, gatewayCode: isTimeout ? "TIMEOUT" : "NETWORK_ERROR" }
      );
    }

    const data = await resp.json().catch(() => ({}));
    if (resp.status === 401) {
      throw new PaymentGatewayError(
        401,
        "The payment gateway rejected our credentials. Please choose Cash on Delivery or try later.",
        { ambiguous: false, retryable: false, gatewayCode: "UNAUTHORIZED" }
      );
    }
    if (!resp.ok) {
      const isServerErr = resp.status >= 500 || resp.status === 429;
      throw new PaymentGatewayError(
        isServerErr ? 502 : 400,
        data?.error?.description ||
          "The payment gateway could not process this request.",
        {
          ambiguous: isServerErr,
          retryable: isServerErr,
          gatewayCode: data?.error?.code || `HTTP_${resp.status}`,
        }
      );
    }
    return data;
  }

  async function createOrder({ orderNumber, amountRupees }) {
    const paise = toPaise(amountRupees);
    if (paise < MIN_PAISE) {
      throw new PaymentGatewayError(
        400,
        "Online payment needs a total of at least ₹1. Please choose Cash on Delivery."
      );
    }
    return request("POST", "/orders", {
      amount: paise,
      currency: "INR",
      receipt: String(orderNumber || "").slice(0, 40),
      notes: { order_number: orderNumber },
    });
  }

  async function fetchPayment(paymentId) {
    return request("GET", `/payments/${encodeURIComponent(paymentId)}`);
  }

  async function capturePayment(paymentId, amountPaise) {
    return request("POST", `/payments/${encodeURIComponent(paymentId)}/capture`, {
      amount: Number(amountPaise),
      currency: "INR",
    });
  }

  async function fetchOrderPayments(rzpOrderId) {
    return request("GET", `/orders/${encodeURIComponent(rzpOrderId)}/payments`);
  }

  async function refundPayment(paymentId, { amountRupees, notes = {}, receipt = null, idempotencyKey = null } = {}) {
    const payload = { notes };
    if (amountRupees !== undefined && amountRupees !== null) {
      payload.amount = toPaise(amountRupees);
    }
    if (receipt) {
      payload.receipt = String(receipt).slice(0, 40);
    }
    const headers = idempotencyKey ? { "X-Refund-Idempotency": String(idempotencyKey) } : {};
    return request("POST", `/payments/${encodeURIComponent(paymentId)}/refund`, payload, headers);
  }

  async function fetchRefund(refundId) {
    return request("GET", `/refunds/${encodeURIComponent(refundId)}`);
  }

  async function fetchPaymentRefunds(paymentId) {
    return request("GET", `/payments/${encodeURIComponent(paymentId)}/refunds`);
  }

  function buildCheckoutPayload(order, user) {
    const k = getKeys();
    const addr = order.address || {};
    return {
      key_id: k ? k.keyId : "",
      order_id: order.razorpay_order_id,
      amount: toPaise(order.grand_total),
      currency: "INR",
      order_number: order.order_number,
      name: "AaharNest",
      description: `Order ${order.order_number}`,
      expires_at: order.payment_expires_at || null,
      prefill: {
        name: addr.full_name || user?.display_name || "",
        email: user?.email || "",
        contact: addr.mobile || "",
      },
    };
  }

  return {
    getKeys,
    isEnabled,
    publicConfig,
    verifyPaymentSignature,
    verifyWebhookSignature,
    createOrder,
    fetchPayment,
    capturePayment,
    fetchOrderPayments,
    refundPayment,
    fetchRefund,
    fetchPaymentRefunds,
    buildCheckoutPayload,
  };
}

module.exports = {
  PaymentGatewayError,
  toPaise,
  createRazorpayService,
};
