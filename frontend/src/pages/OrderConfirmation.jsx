import { useEffect, useState } from "react";
import { trackPurchase } from "@/lib/analytics";
import { useParams } from "react-router-dom";
import { toast } from "sonner";
import { CheckCircle2, Package, MapPin, Truck, FileDown, Loader2, Mail, ReceiptText, Clock, XCircle } from "lucide-react";
import { payWithRazorpay } from "@/lib/razorpay";
import api, { inr, apiError, downloadFile } from "@/lib/api";
import { Container, Section, PageLoader, PrimaryBtn, OutlineBtn, useSEO } from "@/components/common";
import { LangLink } from "@/components/LangLink";

export default function OrderConfirmation() {
  const { orderNumber } = useParams();
  const [order, setOrder] = useState(null);
  const [busy, setBusy] = useState(false);
  useSEO({ title: `Order ${orderNumber} · AaharNest`, noindex: true });

  useEffect(() => {
    let stop = false;
    const fetch = () => api.get(`/orders/${orderNumber}`)
      .then((r) => { if (!stop) setOrder(r.data.order); { const o = r.data.order; if (o && !["FAILED", "CANCELLED"].includes(String(o.payment_status).toUpperCase()) && String(o.status).toUpperCase() !== "CANCELLED" && o.status !== "PENDING_PAYMENT") trackPurchase(o); } return r.data.order; })
      .catch(() => { if (!stop) setOrder(false); return null; });

    fetch().then((o) => {
      // The invoice is emailed out of band, so the first read can land before the
      // dispatch has recorded its result. Re-read once to pick up the real status.
      if (o && !o.invoice) {
        const id = setTimeout(fetch, 4000);
        return () => clearTimeout(id);
      }
      return undefined;
    });
    return () => { stop = true; };
  }, [orderNumber]);

  const getInvoice = async () => {
    setBusy(true);
    try {
      await downloadFile(`/orders/${orderNumber}/invoice`, `INV-${orderNumber}.pdf`);
      toast.success("Invoice downloaded");
    } catch (e) {
      toast.error(apiError(e, "Could not download the invoice. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  if (order === null) return <PageLoader />;
  if (order === false) return <Section><Container><p>Order not found.</p></Container></Section>;

  const inv = order.invoice;
  const invoiceNo = order.invoice_no || inv?.invoice_no || `INV-${order.order_number}`;
  if (order.status === "PENDING_PAYMENT" || (order.payment_method === "razorpay" && order.status === "CANCELLED" && order.payment_status !== "PAID"))
    return <PaymentPending order={order} onChange={setOrder} />;

  return (
    <Section><Container className="max-w-3xl">
      <div className="overflow-hidden rounded-3xl border border-sage/30 bg-white" data-testid="order-confirmation">
        <div className="h-1" style={{ background: "linear-gradient(90deg,#FF9933,#ffffff,#138808)" }} />
        <div className="p-8 text-center">
          <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-forest/10">
            <CheckCircle2 className="h-9 w-9 text-forest" />
          </span>
          <h1 className="mt-4 font-serif text-3xl text-charcoal">Order Successfully Placed</h1>
          <p className="mt-2 text-charcoal/65">
            Thank you! Your order <span className="font-700 text-forest" data-testid="order-number">{order.order_number}</span> is confirmed.
          </p>

          {/* INVOICE */}
          <div className="mt-6 rounded-2xl border border-amber/40 bg-amber/10 p-5 text-left" data-testid="invoice-panel">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="inline-flex items-center gap-2 text-xs font-700 uppercase tracking-widest text-amber">
                  <ReceiptText className="h-4 w-4" />Tax invoice
                </p>
                <p className="mt-1.5 font-700 text-charcoal" data-testid="invoice-number">{invoiceNo}</p>
                <p className="mt-1 flex items-start gap-1.5 text-sm text-charcoal/70" data-testid="invoice-email-status">
                  <Mail className="mt-0.5 h-4 w-4 shrink-0 text-forest" />
                  <span>
                    {inv?.emailed_customer
                      ? "A PDF copy has been emailed to you, and a copy to the AaharNest team."
                      : inv
                        ? "We could not email your invoice just now — download it here and it stays available in My Orders."
                        : "Your invoice is being emailed to you and to the AaharNest team."}
                  </span>
                </p>
              </div>
              <button onClick={getInvoice} disabled={busy} data-testid="checkout-invoice-download-btn"
                className="inline-flex shrink-0 items-center gap-2 rounded-full bg-forest px-5 py-2.5 text-sm font-700 text-cream transition-[background-color,transform] duration-200 hover:bg-forest/90 hover:scale-[1.02] disabled:cursor-not-allowed disabled:bg-charcoal/30">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
                {busy ? "Preparing…" : "Download PDF Invoice"}
              </button>
            </div>
          </div>

          <div className="mt-6 grid gap-4 text-left sm:grid-cols-2">
            <Info icon={Package} title="Items">
              {order.items.map((it) => (
                <p key={it.slug} className="text-sm text-charcoal/75">{it.name}{it.pack_size ? ` (${it.pack_size})` : ""} × {it.qty} — {inr(it.line_total)}</p>
              ))}
            </Info>
            <Info icon={Truck} title="Payment & Delivery">
              <p className="text-sm text-charcoal/75" data-testid="order-payment-method">{order.payment_method === "razorpay" ? `Paid online via Razorpay${order.razorpay_payment_id ? ` · ${order.razorpay_payment_id}` : ""}` : "Cash on Delivery"}</p>
              <p className="text-sm text-charcoal/75">Estimated: {order.eta}</p>
              <p className="mt-2 text-sm font-700 text-forest">Total {inr(order.grand_total)}</p>
              {order.donation_amount > 0 && <p className="text-xs text-amber">Includes ₹{order.donation_amount} community contribution</p>}
            </Info>
            <Info icon={MapPin} title="Delivery Address" className="sm:col-span-2">
              <p className="text-sm text-charcoal/75">{order.address.full_name}, {order.address.mobile}</p>
              <p className="text-sm text-charcoal/75">{order.address.address}{order.address.apartment ? `, ${order.address.apartment}` : ""}, {order.address.city}, {order.address.state} — {order.address.pincode}</p>
            </Info>
          </div>

          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <PrimaryBtn as={LangLink} to="/account/orders" data-testid="track-order-btn">Track Order</PrimaryBtn>
            <OutlineBtn as={LangLink} to="/shop">Continue Shopping</OutlineBtn>
            <OutlineBtn as={LangLink} to="/support">Contact Support</OutlineBtn>
          </div>
        </div>
      </div>
    </Container></Section>
  );
}

function PaymentPending({ order, onChange }) {
  const [busy, setBusy] = useState("");
  const [askCod, setAskCod] = useState(() => new URLSearchParams(window.location.search).get("action") === "cod");
  const pending = order.status === "PENDING_PAYMENT";
  const toCod = async () => {
    setBusy("cod");
    try {
      const { data } = await api.post("/payments/switch-to-cod", { order_number: order.order_number });
      toast.success(data.status === "already_paid" ? "Your online payment had already gone through." : "Switched to Cash on Delivery. Your order is confirmed.");
      onChange(data.order); trackPurchase(data.order);
    } catch (e) { toast.error(apiError(e)); } finally { setBusy(""); setAskCod(false); }
  };
  const retry = async () => {
    setBusy("pay");
    try {
      const { data } = await api.post("/payments/razorpay/order", { order_number: order.order_number });
      const r = await payWithRazorpay(data.razorpay);
      if (r.status === "paid") { toast.success("Payment successful"); onChange(r.order); trackPurchase(r.order); }
      else if (r.status === "failed" || r.status === "unavailable") toast.error(r.error);
    } catch (e) { toast.error(apiError(e)); const { data } = await api.get(`/orders/${order.order_number}`).catch(() => ({ data: {} })); if (data.order) onChange(data.order); }
    finally { setBusy(""); }
  };
  const cancel = async () => {
    setBusy("cancel");
    try { const { data } = await api.post("/payments/razorpay/cancel", { order_number: order.order_number }); onChange(data.order); toast.success("Order cancelled. Nothing was charged."); }
    catch (e) { toast.error(apiError(e)); } finally { setBusy(""); }
  };
  const err = order.last_payment_error?.reason;
  return (
    <Section><Container className="max-w-xl">
      <div className="rounded-3xl border border-sage/30 bg-white p-8 text-center" data-testid="payment-pending">
        <span className={`mx-auto flex h-16 w-16 items-center justify-center rounded-full ${pending ? "bg-amber/15" : "bg-destructive/10"}`}>
          {pending ? <Clock className="h-9 w-9 text-amber" /> : <XCircle className="h-9 w-9 text-destructive" />}
        </span>
        <h1 className="mt-4 font-serif text-3xl text-charcoal" data-testid="payment-pending-title">{pending ? "Payment Pending" : "Order Cancelled"}</h1>
        <p className="mt-2 text-charcoal/65">
          Order <span className="font-700 text-forest" data-testid="order-number">{order.order_number}</span> · {inr(order.grand_total)}
        </p>
        <p className="mt-3 text-sm text-charcoal/70" data-testid="payment-pending-message">
          {pending
            ? `We're holding your items until ${order.payment_expires_at ? new Date(order.payment_expires_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "shortly"}. Complete the payment to confirm the order; it is cancelled automatically if unpaid.`
            : order.cancel_reason || "This order was cancelled because the payment was not completed. You were not charged."}
        </p>
        {pending && err && <p className="mt-2 text-sm text-destructive" data-testid="payment-last-error">Last attempt: {err}</p>}
        {pending && askCod && (
          <div className="mt-5 rounded-2xl border border-forest/30 bg-cream p-4 text-left text-sm text-charcoal/80" data-testid="cod-switch-confirm">
            <p className="font-700 text-forest">Switch to Cash on Delivery?</p>
            <p className="mt-1">Same items, same total of <b>{inr(order.grand_total)}</b>. You pay in cash when it arrives. No online payment will be taken.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <PrimaryBtn onClick={toCod} disabled={!!busy} data-testid="cod-switch-confirm-btn">{busy === "cod" ? <Loader2 className="h-5 w-5 animate-spin" /> : "Yes, switch to COD"}</PrimaryBtn>
              <OutlineBtn onClick={() => setAskCod(false)} disabled={!!busy} data-testid="cod-switch-cancel-btn">Keep online payment</OutlineBtn>
            </div>
          </div>
        )}
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          {pending ? <>
            <PrimaryBtn onClick={retry} disabled={!!busy} data-testid="payment-retry-btn">{busy === "pay" ? <Loader2 className="h-5 w-5 animate-spin" /> : "Retry Payment"}</PrimaryBtn>
            {!askCod && <OutlineBtn onClick={() => setAskCod(true)} disabled={!!busy} data-testid="payment-switch-cod-btn">Switch to Cash on Delivery</OutlineBtn>}
            <OutlineBtn onClick={cancel} disabled={!!busy} data-testid="payment-cancel-btn">{busy === "cancel" ? <Loader2 className="h-5 w-5 animate-spin" /> : "Cancel Order"}</OutlineBtn>
          </> : <PrimaryBtn as={LangLink} to="/shop" data-testid="payment-shop-btn">Continue Shopping</PrimaryBtn>}
        </div>
      </div>
    </Container></Section>
  );
}

function Info({ icon: Icon, title, children, className = "" }) {
  return (
    <div className={`rounded-2xl border border-sage/30 bg-cream p-4 ${className}`}>
      <p className="flex items-center gap-2 text-xs font-700 uppercase tracking-widest text-forest"><Icon className="h-4 w-4" />{title}</p>
      <div className="mt-2">{children}</div>
    </div>
  );
}
