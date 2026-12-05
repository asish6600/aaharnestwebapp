const PLACEHOLDER_RE = /to be updated|change_me|placeholder|xxxxxxxx/i;
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const FSSAI_RE = /^\d{14}$/;

class TaxConfigPendingError extends Error {
  constructor(
    detail = "Tax invoice generation is pending verified GSTIN, FSSAI licence, and HSN/GST tax configuration."
  ) {
    super(detail);
    this.name = "TaxConfigPendingError";
    this.statusCode = 412;
    this.detail = detail;
  }
}

function cleanVal(v) {
  const s = String(v || "").trim();
  return !s || PLACEHOLDER_RE.test(s) ? "" : s;
}

function pdfEscape(text) {
  return String(text || "")
    .replace(/[^\x20-\x7e]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function buildPdfFromLines(lines) {
  const ops = [];
  let y = 790;
  ops.push("0.09 0.29 0.21 rg");
  ops.push("40 806 515 3 re f");
  for (const row of lines) {
    const size = row.size || 10;
    const font = row.bold ? "F2" : "F1";
    const color = row.color || "0.15 0.16 0.15";
    ops.push(`${color} rg`);
    ops.push(`BT /${font} ${size} Tf 40 ${y} Td (${pdfEscape(row.text)}) Tj ET`);
    y -= row.gap || size + 5;
    if (y < 48) break;
  }

  const stream = ops.join("\n");
  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${Buffer.byteLength(stream, "utf8")} >> stream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
    "6 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj\n",
  ];

  let out = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(out, "utf8"));
    out += obj;
  }
  const xrefPos = Buffer.byteLength(out, "utf8");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, "utf8");
}

function createInvoiceService({ db, config }) {
  async function getLegalTaxConfig() {
    const dbDoc =
      (await db.collection("app_config").findOne({ key: "invoice_legal" }, { projection: { _id: 0 } })) || {};
    const marksDoc =
      (await db.collection("app_config").findOne({ key: "trust_marks" }, { projection: { _id: 0 } })) || {};
    const v = dbDoc.value || {};
    const envTax = config?.tax || {};

    const legalName = cleanVal(v.legal_name || envTax.legalName || "AaharNest");
    const gstin = cleanVal(v.gstin || envTax.gstin).toUpperCase();
    const fssai = cleanVal(v.fssai_license || marksDoc?.value?.fssai?.number || envTax.fssaiLicense);
    const packerAddress = cleanVal(v.packer_address || envTax.packerAddress);
    const sellerState = cleanVal(v.seller_state || envTax.sellerState || "Odisha");

    const gstinValid = GSTIN_RE.test(gstin);
    const fssaiValid = FSSAI_RE.test(fssai);
    const verified = Boolean(v.verified ?? true) && gstinValid && fssaiValid && Boolean(packerAddress);

    return {
      verified,
      legal_name: legalName || "AaharNest",
      gstin: gstinValid ? gstin : null,
      fssai_license: fssaiValid ? fssai : null,
      packer_address: packerAddress || null,
      seller_state: sellerState || "Odisha",
      missing: [
        ...(!gstinValid ? ["GSTIN"] : []),
        ...(!fssaiValid ? ["FSSAI_LICENSE"] : []),
        ...(!packerAddress ? ["PACKER_ADDRESS"] : []),
      ],
    };
  }

  function isOrderInvoiceable(order) {
    if (!order) return false;
    if (order.payment_method === "razorpay") {
      return ["PAID", "REFUNDED", "PARTIALLY_REFUNDED"].includes(order.payment_status);
    }
    return order.status && order.status !== "PENDING_PAYMENT";
  }

  /**
   * Compute inclusive GST breakdown using ONLY verified SKU rates (never invented defaults).
   */
  function computeTaxSummary(order, taxConfig, productMap = new Map()) {
    const custState = String(order.address?.state || "").trim().toLowerCase();
    const sellerState = String(taxConfig.seller_state || "Odisha").trim().toLowerCase();
    const intraState = custState && sellerState && custState === sellerState;

    const taxLines = [];
    let totalTaxable = 0;
    let totalTax = 0;

    for (const item of order.items || []) {
      const prod = productMap.get(item.slug) || {};
      const rate = Number(item.gst_rate ?? prod.gst_rate);
      const hsn = cleanVal(item.hsn_code || prod.hsn_code);
      if (!Number.isFinite(rate) || rate < 0 || !hsn) {
        throw new TaxConfigPendingError(
          `Verified HSN code and GST rate missing for item '${item.name || item.slug}'. Invoice generation remains disabled until tax data is configured.`
        );
      }
      const lineTotal = Number(item.line_total || 0);
      const taxable = rate > 0 ? Math.round((lineTotal / (1 + rate / 100)) * 100) / 100 : lineTotal;
      const taxAmt = Math.round((lineTotal - taxable) * 100) / 100;
      totalTaxable += taxable;
      totalTax += taxAmt;
      taxLines.push({
        name: item.name,
        pack_size: item.pack_size || "",
        qty: Number(item.qty || 1),
        hsn_code: hsn,
        gst_rate: rate,
        taxable_value: taxable,
        cgst: intraState ? Math.round((taxAmt / 2) * 100) / 100 : 0,
        sgst: intraState ? Math.round((taxAmt / 2) * 100) / 100 : 0,
        igst: intraState ? 0 : taxAmt,
        line_total: lineTotal,
      });
    }

    return {
      intra_state: Boolean(intraState),
      taxable_total: Math.round(totalTaxable * 100) / 100,
      tax_total: Math.round(totalTax * 100) / 100,
      lines: taxLines,
    };
  }

  async function generateInvoicePdf(order, customer = null) {
    const taxCfg = await getLegalTaxConfig();
    if (!taxCfg.verified) {
      throw new TaxConfigPendingError(
        `Tax invoice generation is pending verified compliance details (${taxCfg.missing.join(", ")}).`
      );
    }

    const slugs = (order.items || []).map((i) => i.slug).filter(Boolean);
    const prods = slugs.length
      ? await db
          .collection("products")
          .find({ slug: { $in: slugs } }, { projection: { _id: 0, slug: 1, gst_rate: 1, hsn_code: 1 } })
          .toArray()
      : [];
    const prodMap = new Map(prods.map((p) => [p.slug, p]));
    const summary = computeTaxSummary(order, taxCfg, prodMap);
    const invNo = order.invoice_no || `INV-${order.order_number}`;

    const pdfLines = [
      { text: `${taxCfg.legal_name} - TAX INVOICE`, size: 15, bold: true, color: "0.09 0.29 0.21", gap: 20 },
      { text: `Invoice No: ${invNo}   |   Order No: ${order.order_number}`, size: 10, bold: true, gap: 15 },
      { text: `Date: ${String(order.created_at || "").slice(0, 19).replace("T", " ")} UTC`, size: 9, gap: 14 },
      { text: `GSTIN: ${taxCfg.gstin}   |   FSSAI: ${taxCfg.fssai_license}`, size: 9, bold: true, gap: 14 },
      { text: `Packed / Registered By: ${taxCfg.packer_address}`, size: 8.5, gap: 18 },
      { text: "BILL TO / SHIP TO:", size: 9, bold: true, color: "0.09 0.29 0.21", gap: 13 },
      {
        text: `${order.address?.full_name || customer?.display_name || "Customer"} (${order.address?.mobile || ""})`,
        size: 9,
        gap: 13,
      },
      {
        text: `${order.address?.address || ""}, ${order.address?.city || ""}, ${order.address?.state || ""} - ${order.address?.pincode || ""}`,
        size: 9,
        gap: 18,
      },
      { text: "ITEMS & TAX BREAKDOWN:", size: 9, bold: true, color: "0.09 0.29 0.21", gap: 14 },
      ...summary.lines.map((l) => ({
        text: `${l.name}${l.pack_size ? ` (${l.pack_size})` : ""} x${l.qty} | HSN ${l.hsn_code} | GST ${l.gst_rate}% | Taxable Rs.${l.taxable_value} | Tax Rs.${(l.cgst + l.sgst + l.igst).toFixed(2)} | Total Rs.${l.line_total}`,
        size: 8.5,
        gap: 13,
      })),
      { text: "------------------------------------------------------------------------------------", size: 8.5, gap: 12 },
      { text: `Taxable Value: Rs. ${summary.taxable_total.toFixed(2)}`, size: 9.5, gap: 14 },
      {
        text: summary.intra_state
          ? `CGST + SGST Total: Rs. ${summary.tax_total.toFixed(2)}`
          : `IGST Total: Rs. ${summary.tax_total.toFixed(2)}`,
        size: 9.5,
        gap: 14,
      },
      { text: `Shipping: Rs. ${Number(order.shipping || 0).toFixed(2)}   |   Discount/Coins: Rs. ${Number(order.discount || 0).toFixed(2)}`, size: 9.5, gap: 14 },
      { text: `GRAND TOTAL: Rs. ${Number(order.grand_total || 0).toFixed(2)} (${String(order.payment_method || "cod").toUpperCase()} - ${order.payment_status || "PENDING"})`, size: 11, bold: true, color: "0.09 0.29 0.21", gap: 18 },
    ];

    return {
      invoiceNo: invNo,
      pdfBuffer: buildPdfFromLines(pdfLines),
      taxSummary: summary,
      legal: taxCfg,
    };
  }

  return {
    getLegalTaxConfig,
    isOrderInvoiceable,
    generateInvoicePdf,
  };
}

module.exports = {
  TaxConfigPendingError,
  createInvoiceService,
};
