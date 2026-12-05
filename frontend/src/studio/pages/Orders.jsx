import { useState } from "react";
import { useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { Download, Plus, FileText, ShieldCheck, Lock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { sapi, apiError, download } from "@/studio/api";
import { useStudio } from "@/studio/auth";
import { PageHeader, Panel, Toolbar, SearchBox, FilterPills, DataTable, Pager, Pill, Field, ConfirmDialog, inr, when, useDebounced, btnPrimary } from "@/studio/ui";

const PAGE = 20;
const ORDER_STATUSES = ["PLACED", "CONFIRMED", "PROCESSING", "PACKED", "SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"];
const REASONS = { DAMAGED: "Damaged product", MISSING_ITEM: "Missing item", INCORRECT_ITEM: "Incorrect item", FOOD_QUALITY: "Food-quality complaint", PAYMENT_ISSUE: "Payment / transaction issue", CANCELLED: "Cancellation", OTHER: "Other" };

export function RefundCreateDialog({ open, onOpenChange, order, ticket, onDone }) {
  const [f, setF] = useState({ order_number: order || "", type: "REFUND", reason: "DAMAGED", amount: "", description: "", ticket_number: ticket || undefined });
  const [ret, setRet] = useState({}); // item index → returned qty
  const [busy, setBusy] = useState(false);
  const num = f.order_number.trim();
  const { data: od } = useQuery({ queryKey: ["studio", "order", num], enabled: open && num.length >= 8, retry: false,
    queryFn: () => sapi.get(`/studio/orders/${num}`).then((r) => r.data) });
  const oitems = od?.order?.items || [];
  const save = async () => {
    setBusy(true);
    const items = Object.entries(ret).filter(([, q]) => q > 0).map(([i, q]) => ({ index: Number(i), qty: q }));
    try { await sapi.post("/studio/refunds", { ...f, amount: Number(f.amount), items }); toast.success("Refund request logged — it now needs verification and approval"); onDone?.(); onOpenChange(false); }
    catch (e) { toast.error(apiError(e)); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="studio-root max-w-lg" data-testid="refund-create-dialog">
        <DialogHeader><DialogTitle className="st-serif">New refund / return request</DialogTitle></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Order number"><Input value={f.order_number} onChange={(e) => setF({ ...f, order_number: e.target.value })} className="st-mono" data-testid="refund-order-input" /></Field>
          <Field label="Amount (₹)"><Input type="number" min={1} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} data-testid="refund-amount-input" /></Field>
          <Field label="Type"><Select value={f.type} onValueChange={(v) => setF({ ...f, type: v })}><SelectTrigger data-testid="refund-type-select"><SelectValue /></SelectTrigger><SelectContent>{["REFUND", "RETURN", "CANCELLATION"].map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent></Select></Field>
          <Field label="Reason"><Select value={f.reason} onValueChange={(v) => setF({ ...f, reason: v })}><SelectTrigger data-testid="refund-reason-select"><SelectValue /></SelectTrigger><SelectContent>{Object.entries(REASONS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select></Field>
          <div className="sm:col-span-2"><Field label="What happened / evidence"><Textarea rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} data-testid="refund-description-input" /></Field></div>
          {oitems.length > 0 && f.type !== "CANCELLATION" && <div className="sm:col-span-2" data-testid="refund-items-picker">
            <div className="st-overline mb-1.5">Items being returned (adjusts AaharNest Coins)</div>
            <div className="st-card divide-y divide-[#EEF2EF]">
              {oitems.map((it, i) => <label key={i} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
                <span className="min-w-0 truncate">{it.name}{it.pack_size ? ` · ${it.pack_size}` : ""}{it.sku ? <span className="st-mono text-[11px] text-[#6B7D72]"> {it.sku}</span> : null} <span className="text-[#4B5E53]">× {it.qty}</span></span>
                <Input type="number" min={0} max={it.qty} value={ret[i] ?? 0} className="h-8 w-20" data-testid={`refund-item-qty-${i}`}
                  onChange={(e) => setRet({ ...ret, [i]: Math.max(0, Math.min(it.qty, Number(e.target.value) || 0)) })} />
              </label>)}
            </div>
            <p className="mt-1.5 text-[12px] text-[#4B5E53]">Leave all at 0 to adjust coins by the refund amount's share of the order instead.</p>
          </div>}
        </div>
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button className={btnPrimary} disabled={busy || !f.order_number || !f.amount || f.description.length < 5} onClick={save} data-testid="refund-create-submit">Log request</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OrderSheet({ number, onClose }) {
  const qc = useQueryClient();
  const { can } = useStudio();
  const [status, setStatus] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [ship, setShip] = useState(null);
  const [refund, setRefund] = useState(false);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "order", number], enabled: !!number, queryFn: () => sapi.get(`/studio/orders/${number}`).then((r) => r.data) });
  const o = data?.order;
  const refresh = () => { qc.invalidateQueries({ queryKey: ["studio", "order", number] }); qc.invalidateQueries({ queryKey: ["studio", "orders"] }); qc.invalidateQueries({ queryKey: ["studio", "dashboard"] }); };
  const changeStatus = async () => {
    try { await sapi.put(`/admin/orders/${number}/status`, { status }); toast.success(`Order marked ${status.replace(/_/g, " ").toLowerCase()}`); refresh(); setConfirm(false); }
    catch (e) { toast.error(apiError(e)); setConfirm(false); }
  };
  const saveShip = async () => {
    try { await sapi.put(`/studio/orders/${number}/shipment`, ship); toast.success("Shipment details saved"); refresh(); setShip(null); } catch (e) { toast.error(apiError(e)); }
  };
  return (
    <Sheet open={!!number} onOpenChange={(v) => !v && onClose()}>
      <SheetContent className="studio-root w-full overflow-y-auto sm:max-w-xl" data-testid="order-detail-sheet">
        <SheetHeader><SheetTitle className="st-serif text-[22px]">Order <span className="st-mono">{number}</span></SheetTitle></SheetHeader>
        {isLoading && <div className="py-10 text-[#4B5E53]">Loading…</div>}
        {error && <div className="py-6 text-[#B91C1C]">{apiError(error)}</div>}
        {o && <div className="mt-4 space-y-5 text-[13.5px]">
          <div className="flex flex-wrap gap-2"><Pill testid="order-detail-status">{o.status}</Pill><Pill tone="neutral">{(o.payment_method || "").toUpperCase()}</Pill><Pill>{o.payment_status || "PENDING"}</Pill></div>
          {(o.razorpay_order_id || o.needs_refund) && <div className="st-card p-4 text-[12.5px]" data-testid="order-detail-razorpay">
            <div className="st-overline mb-1">Razorpay</div>
            <div className="st-mono">Order {o.razorpay_order_id || "—"} · Payment {o.razorpay_payment_id || "not captured"}</div>
            {o.paid_at && <div className="text-[#4B5E53]">Paid {new Date(o.paid_at).toLocaleString("en-IN")} via {o.paid_via}</div>}
            {o.status === "PENDING_PAYMENT" && <div className="text-[#B45309]">Awaiting payment — auto-cancels {o.payment_expires_at ? new Date(o.payment_expires_at).toLocaleTimeString("en-IN") : "soon"} if unpaid. Do not ship.</div>}
            {o.needs_refund && <div className="font-semibold text-[#B91C1C]" data-testid="order-needs-refund">Payment arrived after the order was cancelled — create a refund.</div>}
          </div>}
          <div className="st-card p-4">
            <div className="st-overline mb-2">Customer {o.pii_masked && <span className="ml-1 inline-flex items-center gap-1 normal-case tracking-normal text-[#B45309]"><Lock className="h-3 w-3" />masked for your role</span>}</div>
            <div>{o.address?.name}</div><div className="text-[#4B5E53]">{o.customer_email}</div><div className="text-[#4B5E53]">{o.address?.mobile}</div>
            <div className="text-[#4B5E53]">{[o.address?.line1, o.address?.line2, o.address?.city, o.address?.state, o.address?.pincode].filter(Boolean).join(", ")}</div>
          </div>
          <div className="st-card divide-y divide-[#EEF2EF]">
            {(o.items || []).map((it, i) => <div key={i} className="flex justify-between px-4 py-2.5"><span>{it.name}{it.pack_size ? ` · ${it.pack_size}` : ""}{it.sku ? ` · ${it.sku}` : ""} × {it.qty}</span><span>{inr((it.price || 0) * (it.qty || 1))}</span></div>)}
            <div className="flex justify-between px-4 py-2.5 font-semibold"><span>Total</span><span>{inr(o.grand_total)}</span></div>
          </div>
          {can("orders.manage") && <div className="st-card space-y-3 p-4">
            <div className="st-overline">Fulfilment</div>
            <div className="flex gap-2">
              <Select value={status} onValueChange={setStatus}><SelectTrigger className="flex-1" data-testid="order-status-select"><SelectValue placeholder="Change status…" /></SelectTrigger>
                <SelectContent>{ORDER_STATUSES.filter((s) => s !== o.status).map((s) => <SelectItem key={s} value={s}>{s.replace(/_/g, " ")}</SelectItem>)}</SelectContent></Select>
              <Button className={btnPrimary} disabled={!status} onClick={() => setConfirm(true)} data-testid="order-status-apply">Apply</Button>
            </div>
            <div className="text-[12.5px] text-[#4B5E53]">Shipment: {o.shipment?.carrier ? `${o.shipment.carrier} · ${o.shipment.tracking_number || "no tracking no."}` : "not recorded"}
              <button className="ml-2 font-semibold text-[#1B4D3E] hover:underline" onClick={() => setShip({ carrier: o.shipment?.carrier || "", tracking_number: o.shipment?.tracking_number || "", note: "" })} data-testid="order-shipment-edit">Edit</button></div>
            {ship && <div className="grid gap-2 sm:grid-cols-2">
              <Input placeholder="Carrier" value={ship.carrier} onChange={(e) => setShip({ ...ship, carrier: e.target.value })} data-testid="shipment-carrier-input" />
              <Input placeholder="Tracking number" value={ship.tracking_number} onChange={(e) => setShip({ ...ship, tracking_number: e.target.value })} data-testid="shipment-tracking-input" />
              <Button className={`sm:col-span-2 ${btnPrimary}`} onClick={saveShip} data-testid="shipment-save">Save shipment</Button>
            </div>}
          </div>}
          <div className="st-card p-4">
            <div className="mb-2 flex items-center justify-between"><span className="st-overline">Status history</span></div>
            <ol className="space-y-1.5 text-[12.5px]">{(o.status_history || o.timeline || []).map((h, i) => <li key={i} className="flex justify-between"><span>{(h.status || "").replace(/_/g, " ")}</span><span className="text-[#6B7D72]">{when(h.at)}{h.by ? ` · ${h.by}` : ""}</span></li>)}</ol>
          </div>
          <div className="st-card p-4">
            <div className="mb-2 flex items-center justify-between"><span className="st-overline">Refunds & tickets</span>
              {(can("refunds.manage") || can("support.manage")) && <Button size="sm" variant="outline" onClick={() => setRefund(true)} data-testid="order-new-refund"><Plus className="mr-1 h-3.5 w-3.5" />Refund request</Button>}</div>
            {data.refunds.length === 0 && data.tickets.length === 0 && <div className="text-[12.5px] text-[#6B7D72]">None</div>}
            {data.refunds.map((r) => <div key={r.id} className="flex justify-between py-1 text-[12.5px]"><span className="st-mono">{r.refund_number}</span><span>{inr(r.amount)} <Pill>{r.status}</Pill></span></div>)}
            {data.tickets.map((t) => <div key={t.ticket_number} className="flex justify-between py-1 text-[12.5px]"><span className="st-mono">{t.ticket_number}</span><Pill>{t.status}</Pill></div>)}
          </div>
          {(o.payment_method !== "razorpay" ? o.status !== "PENDING_PAYMENT" : ["PAID", "REFUNDED", "PARTIALLY_REFUNDED"].includes(o.payment_status)) && <Button variant="outline" onClick={() => download(`/admin/orders/${number}/invoice`, `INV-${number}.pdf`).catch((e) => toast.error(apiError(e)))} data-testid="order-invoice-download"><FileText className="mr-2 h-4 w-4" />Download invoice</Button>}
        </div>}
        <ConfirmDialog open={confirm} onOpenChange={setConfirm} title={`Mark order ${status.replace(/_/g, " ").toLowerCase()}?`} description="The customer is notified by email and the change is audit-logged with your name." confirmLabel="Update status" onConfirm={changeStatus} testid="order-status-confirm" />
        {refund && <RefundCreateDialog open onOpenChange={setRefund} order={number} onDone={refresh} />}
      </SheetContent>
    </Sheet>
  );
}

export function Orders() {
  const { can } = useStudio();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const dq = useDebounced(q);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "orders", dq, status, page], placeholderData: keepPreviousData,
    queryFn: () => sapi.get("/studio/orders", { params: { q: dq || undefined, status: status || undefined, page, page_size: PAGE } }).then((r) => r.data) });
  return (
    <>
      <PageHeader overline="Operations" title="Orders" desc="Look up orders, update fulfilment and delivery, and open refund requests."
        actions={can("customers.view") && <Button variant="outline" onClick={() => download("/studio/orders/export.csv", "orders.csv").then(() => toast.success("Export downloaded (audit-logged)")).catch((e) => toast.error(apiError(e)))} data-testid="orders-export-button"><Download className="mr-1.5 h-4 w-4" />Export CSV</Button>} />
      <Panel>
        <Toolbar>
          <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder={can("customers.view") ? "Order number or customer email" : "Order number"} testid="orders-search-input" />
          <FilterPills value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[["", "All"], ["PENDING_PAYMENT", "Pending payment"], ["PLACED", "Placed"], ["PROCESSING", "Processing"], ["SHIPPED", "Shipped"], ["DELIVERED", "Delivered"], ["CANCELLED", "Cancelled"]]} testid="orders-status-filter" />
        </Toolbar>
        <DataTable rowKey="order_number" onRowClick={(o) => setOpen(o.order_number)} loading={isLoading} error={error && apiError(error)} rows={data?.items} empty="No orders found" emptyHint="Orders appear here as customers check out." testid="orders-table" columns={[
          { key: "order_number", label: "Order", render: (o) => <span className="st-mono font-semibold">{o.order_number}</span> },
          { key: "created_at", label: "Placed", render: (o) => when(o.created_at) },
          { key: "customer", label: "Customer", render: (o) => <div><div>{o.address?.name}</div><div className="text-[11.5px] text-[#6B7D72]">{o.customer_email}</div></div> },
          { key: "grand_total", label: "Total", render: (o) => inr(o.grand_total) },
          { key: "pay", label: "Payment", render: (o) => <div className="text-[12px]">{(o.payment_method || "").toUpperCase()} · {o.payment_status || "PENDING"}</div> },
          { key: "status", label: "Status", render: (o) => <Pill>{o.status}</Pill> },
        ]} />
        <Pager page={page} pageSize={PAGE} total={data?.total} onPage={setPage} />
      </Panel>
      <OrderSheet number={open} onClose={() => setOpen(null)} />
    </>
  );
}

const NEXT = {
  REQUESTED: [["verify", "Verify evidence", false, "refunds.manage"], ["reject", "Reject", false, "refunds.manage"]],
  VERIFIED: [["approve", "Approve (2nd person)", true, "refunds.approve"], ["reject", "Reject", false, "refunds.manage"]],
  APPROVED: [["initiate", "Initiate refund", true, "refunds.manage"], ["reject", "Reject", false, "refunds.manage"]],
};

function refundMethodLabel(r) {
  const m = r?.method || (r?.payment_method === "razorpay" && r?.razorpay_payment_id ? "RAZORPAY" : "MANUAL_PAYOUT");
  return String(m).replace(/_/g, " ");
}

function RefundSheet({ id, onClose }) {
  const qc = useQueryClient();
  const { can, staff } = useStudio();
  const [act, setAct] = useState(null);
  const [note, setNote] = useState("");
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const { data } = useQuery({ queryKey: ["studio", "refund", id], enabled: !!id, queryFn: () => sapi.get(`/studio/refunds/${id}`).then((r) => r.data.refund) });
  const r = data;
  const run = async (code) => {
    setBusy(true);
    try {
      await sapi.post(`/studio/refunds/${id}/action`, { action: act[0], note, mfa_code: code || undefined, payout_reference: ref || undefined });
      toast.success("Refund updated"); setAct(null); setNote(""); setRef("");
      qc.invalidateQueries({ queryKey: ["studio", "refund", id] }); qc.invalidateQueries({ queryKey: ["studio", "refunds"] }); qc.invalidateQueries({ queryKey: ["studio", "dashboard"] });
    } catch (e) { toast.error(apiError(e)); } finally { setBusy(false); }
  };
  let actions = r ? (NEXT[r.status] || []) : [];
  if (r?.status === "INITIATING") {
    actions = [["reconcile", "Reconcile with Razorpay", false, "refunds.manage"], ["initiate", "Retry initiation", true, "refunds.manage"]];
  } else if (r?.status === "PROCESSING") {
    actions = r.method === "RAZORPAY" || (r.payment_method === "razorpay" && r.razorpay_payment_id)
      ? [["reconcile", "Reconcile with Razorpay", false, "refunds.manage"]]
      : [["record_payout", "Record payout reference", true, "refunds.manage"]];
  }
  return (
    <Sheet open={!!id} onOpenChange={(v) => !v && onClose()}>
      <SheetContent className="studio-root w-full overflow-y-auto sm:max-w-lg" data-testid="refund-detail-sheet">
        <SheetHeader><SheetTitle className="st-serif text-[22px]">Refund <span className="st-mono">{r?.refund_number}</span></SheetTitle></SheetHeader>
        {r && <div className="mt-4 space-y-4 text-[13.5px]">
          <div className="flex flex-wrap gap-2"><Pill testid="refund-detail-status">{r.status}</Pill><Pill tone="neutral">{r.type}</Pill><Pill tone="neutral">{refundMethodLabel(r)}</Pill></div>
          <div className="st-card grid grid-cols-2 gap-3 p-4">
            <div><div className="st-overline">Amount</div><div className="st-serif text-[24px] font-semibold">{inr(r.amount)}</div></div>
            <div><div className="st-overline">Order</div><div className="st-mono">{r.order_number}</div></div>
            <div><div className="st-overline">Reason</div>{REASONS[r.reason]}</div>
            <div><div className="st-overline">Provider ref</div><span className="st-mono text-[12px]">{r.provider_refund_id || r.payout_reference || "—"}</span></div>
            <div className="col-span-2 text-[#4B5E53]">{r.description}</div>
          </div>
          <div className="flex items-start gap-2 rounded-xl border border-[#D5E3D9] bg-[#F2F8F4] p-3 text-[12.5px] text-[#1B4D3E]"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
            A refund is only marked completed after Razorpay confirms it, or — for COD — after a second person records the bank/UPI payout reference. Approval and money-moving steps need a fresh authenticator code.</div>
          <div className="flex flex-wrap gap-2">
            {actions.filter((a) => can(a[3])).map((a) => <Button key={a[0]} variant={a[0] === "reject" ? "outline" : "default"} className={a[0] === "reject" ? "border-[#FECACA] text-[#B91C1C]" : btnPrimary} onClick={() => setAct(a)} data-testid={`refund-action-${a[0]}`}>{a[1]}</Button>)}
            {!actions.length && <span className="text-[12.5px] text-[#6B7D72]">No further actions.</span>}
          </div>
          {r.created_by === staff?.id && r.status === "VERIFIED" && <div className="text-[12px] text-[#B45309]">You created this request — a different authorised person must approve it.</div>}
          <div className="st-card p-4"><div className="st-overline mb-2">Timeline</div>
            <ol className="space-y-2 text-[12.5px]">{(r.history || []).map((h, i) => <li key={i}><div className="flex justify-between"><Pill>{h.status}</Pill><span className="text-[#6B7D72]">{when(h.at)}</span></div><div className="mt-0.5 text-[#4B5E53]">{h.by}{h.note ? ` — ${h.note}` : ""}</div></li>)}</ol>
          </div>
        </div>}
        <ConfirmDialog open={!!act} onOpenChange={(o) => !o && setAct(null)} title={act?.[1]} stepUp={act?.[2]} busy={busy} destructive={act?.[0] === "reject"}
          description={act?.[0] === "initiate" ? (r?.method === "RAZORPAY" ? "This submits a real refund to Razorpay." : "This marks the payout as due. A second person must then record the bank/UPI reference.") : "This step is recorded in the audit log with your name."}
          onConfirm={run} confirmLabel="Confirm" testid="refund-action-dialog">
          <div className="space-y-2">
            {act?.[0] === "record_payout" && <Input placeholder="Bank / UPI transaction reference (UTR)" value={ref} onChange={(e) => setRef(e.target.value)} className="st-mono" data-testid="refund-payout-ref-input" />}
            <Textarea rows={2} placeholder={act?.[0] === "reject" ? "Reason for rejecting (required)" : "Note (optional)"} value={note} onChange={(e) => setNote(e.target.value)} data-testid="refund-action-note" />
          </div>
        </ConfirmDialog>
      </SheetContent>
    </Sheet>
  );
}

export function Refunds() {
  const { can } = useStudio();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("OPEN");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const [create, setCreate] = useState(false);
  const dq = useDebounced(q);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "refunds", dq, status, page], placeholderData: keepPreviousData,
    queryFn: () => sapi.get("/studio/refunds", { params: { q: dq || undefined, status: status || undefined, page, page_size: PAGE } }).then((r) => r.data) });
  return (
    <>
      <PageHeader overline="Finance" title="Refunds & Returns" desc="Requested → verified → approved by a second person → initiated → confirmed by the provider or payout reference."
        actions={(can("refunds.manage") || can("support.manage")) && <Button className={btnPrimary} onClick={() => setCreate(true)} data-testid="refund-create-button"><Plus className="mr-1.5 h-4 w-4" />New request</Button>} />
      {data && !data.razorpay_configured && <div className="mb-4 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-[13px] text-[#78350F]" data-testid="razorpay-not-configured">Razorpay keys are not configured on the server. Online refunds can't be initiated until they are; COD refunds use the manual payout path.</div>}
      <Panel>
        <Toolbar>
          <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Refund, order or ticket number" testid="refunds-search-input" />
          <FilterPills value={status} onChange={(v) => { setStatus(v); setPage(1); }} counts={data?.counts} options={[["OPEN", "Open"], ["REQUESTED", "Requested"], ["VERIFIED", "Needs approval"], ["INITIATING", "Initiating"], ["PROCESSING", "Processing"], ["COMPLETED", "Completed"], ["REJECTED", "Rejected"], ["", "All"]]} testid="refunds-status-filter" />
        </Toolbar>
        <DataTable onRowClick={(r) => setOpen(r.id)} loading={isLoading} error={error && apiError(error)} rows={data?.items} empty="No refund requests" testid="refunds-table" columns={[
          { key: "refund_number", label: "Refund", render: (r) => <span className="st-mono font-semibold">{r.refund_number}</span> },
          { key: "order_number", label: "Order", render: (r) => <span className="st-mono">{r.order_number}</span> },
          { key: "reason", label: "Reason", render: (r) => REASONS[r.reason] || r.reason },
          { key: "amount", label: "Amount", render: (r) => <b>{inr(r.amount)}</b> },
          { key: "method", label: "Method", render: (r) => refundMethodLabel(r) },
          { key: "created_at", label: "Created", render: (r) => when(r.created_at) },
          { key: "status", label: "Status", render: (r) => <Pill>{r.status}</Pill> },
        ]} />
        <Pager page={page} pageSize={PAGE} total={data?.total} onPage={setPage} />
      </Panel>
      <RefundSheet id={open} onClose={() => setOpen(null)} />
      {create && <RefundCreateDialog open onOpenChange={setCreate} onDone={() => qc.invalidateQueries({ queryKey: ["studio", "refunds"] })} />}
    </>
  );
}
