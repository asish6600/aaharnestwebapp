import { useState } from "react";
import { useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { Plus, Bot, Trash2, AlertTriangle, Send, Siren, Clock, Lock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { sapi, apiError } from "@/studio/api";
import { useStudio } from "@/studio/auth";
import { RefundCreateDialog } from "@/studio/pages/Orders";
import { PageHeader, Panel, Toolbar, SearchBox, FilterPills, DataTable, Pager, Pill, Field, ConfirmDialog, when, mins, useDebounced, btnPrimary } from "@/studio/ui";

const PAGE = 20;

function TicketSheet({ number, assignees, onClose }) {
  const qc = useQueryClient();
  const { can } = useStudio();
  const [note, setNote] = useState("");
  const [reply, setReply] = useState("");
  const [refund, setRefund] = useState(false);
  const [busy, setBusy] = useState(false);
  const { data, isLoading } = useQuery({ queryKey: ["studio", "ticket", number], enabled: !!number, queryFn: () => sapi.get(`/studio/tickets/${number}`).then((r) => r.data) });
  const t = data?.ticket;
  const refresh = () => { qc.invalidateQueries({ queryKey: ["studio", "ticket", number] }); qc.invalidateQueries({ queryKey: ["studio", "tickets"] }); qc.invalidateQueries({ queryKey: ["studio", "dashboard"] }); };
  const patch = async (body, msg) => {
    try { await sapi.patch(`/studio/tickets/${number}`, body); toast.success(msg); refresh(); } catch (e) { toast.error(apiError(e)); }
  };
  const send = async () => {
    setBusy(true);
    try { await sapi.post(`/admin/tickets/${number}/reply`, { message: reply, status: "IN_PROGRESS" }); toast.success("Reply emailed to the customer"); setReply(""); refresh(); }
    catch (e) { toast.error(apiError(e, "Reply could not be sent.")); } finally { setBusy(false); }
  };
  return (
    <Sheet open={!!number} onOpenChange={(v) => !v && onClose()}>
      <SheetContent className="studio-root w-full overflow-y-auto sm:max-w-2xl" data-testid="ticket-detail-sheet">
        <SheetHeader><SheetTitle className="st-serif text-[22px]">Ticket <span className="st-mono">{number}</span></SheetTitle></SheetHeader>
        {isLoading && <div className="py-10">Loading…</div>}
        {t && <div className="mt-4 space-y-4 text-[13.5px]">
          <div className="flex flex-wrap items-center gap-2">
            <Pill testid="ticket-detail-status">{t.status}</Pill><Pill>{t.priority}</Pill><Pill tone="neutral">{t.category}</Pill>
            {t.escalated && <Pill tone="danger">Escalated</Pill>}
            <span className="ml-auto flex items-center gap-1 text-[12px] text-[#526359]"><Clock className="h-3.5 w-3.5" />First reply {mins(t.first_response_minutes)} · Resolved {mins(t.resolution_minutes)}</span>
          </div>
          <div className="st-card p-4">
            <div className="st-overline mb-1.5 flex items-center gap-1.5"><Bot className="h-3.5 w-3.5" />AI summary</div>
            <p className="text-[#22352B]">{t.summary}</p>
            <div className="mt-2 text-[12.5px] text-[#526359]">
              {t.name} · {t.email}
              {t.pii_masked && <span className="ml-1.5 inline-flex items-center gap-1 text-[#B45309]"><Lock className="h-3 w-3" />masked for your role</span>}
              {" "}· Orders: <span className="st-mono">{(t.order_numbers || []).join(", ") || "—"}</span>
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <Select value={t.status} onValueChange={(v) => patch({ status: v }, "Status updated")}><SelectTrigger data-testid="ticket-status-select"><SelectValue /></SelectTrigger><SelectContent>{["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"].map((s) => <SelectItem key={s} value={s}>{s.replace("_", " ")}</SelectItem>)}</SelectContent></Select>
            <Select value={t.priority} onValueChange={(v) => patch({ priority: v }, "Priority updated")}><SelectTrigger data-testid="ticket-priority-select"><SelectValue /></SelectTrigger><SelectContent>{["LOW", "NORMAL", "HIGH", "URGENT"].map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent></Select>
            <Select value={t.assigned_to || "none"} onValueChange={(v) => patch({ assigned_to: v === "none" ? "" : v }, "Assignment updated")}><SelectTrigger data-testid="ticket-assignee-select"><SelectValue placeholder="Unassigned" /></SelectTrigger>
              <SelectContent><SelectItem value="none">Unassigned</SelectItem>{assignees?.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent></Select>
          </div>
          <div className="flex flex-wrap gap-2">
            {!t.escalated && <Button variant="outline" className="border-[#FECACA] text-[#B91C1C]" onClick={() => patch({ escalated: true, internal_note: "Escalated to senior support" }, "Escalated")} data-testid="ticket-escalate"><Siren className="mr-1.5 h-4 w-4" />Escalate</Button>}
            {(can("refunds.manage") || can("support.manage")) && ["REFUND", "TRANSACTION", "DAMAGED", "QUALITY"].some((k) => (t.intent || "").includes(k)) && <Button variant="outline" onClick={() => setRefund(true)} data-testid="ticket-create-refund"><Plus className="mr-1 h-4 w-4" />Refund request</Button>}
          </div>
          {data.refunds?.length > 0 && <div className="text-[12.5px]">Linked refunds: {data.refunds.map((r) => <span key={r.id} className="st-mono mr-2">{r.refund_number} ({r.status})</span>)}</div>}
          <div className="st-card p-4">
            <div className="st-overline mb-2">Reply to customer (email)</div>
            <Textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Write a reply…" data-testid="ticket-reply-input" />
            <Button className={`mt-2 ${btnPrimary}`} disabled={busy || reply.trim().length < 2} onClick={send} data-testid="ticket-reply-send"><Send className="mr-1.5 h-4 w-4" />Send reply</Button>
          </div>
          <div className="st-card p-4">
            <div className="st-overline mb-2">Internal note (staff only)</div>
            <div className="flex gap-2"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note" data-testid="ticket-note-input" />
              <Button variant="outline" disabled={!note.trim()} onClick={() => patch({ internal_note: note }, "Note added").then(() => setNote(""))} data-testid="ticket-note-add">Add</Button></div>
          </div>
          <div className="st-card p-4">
            <div className="st-overline mb-2">Activity</div>
            <ul className="space-y-2 text-[12.5px]">
              {[...(t.replies || []).map((r) => ({ ...r, kind: "Reply" })), ...(t.notes || []).map((n) => ({ ...n, kind: "Note" }))].sort((a, b) => String(a.at).localeCompare(String(b.at))).map((x, i) => (
                <li key={i} className={`rounded-lg p-2.5 ${x.kind === "Reply" ? "bg-[#EAF3EF]" : "bg-[#FFFBEB]"}`}><div className="flex justify-between font-semibold"><span>{x.kind} · {x.by || x.admin || "staff"}</span><span className="font-normal text-[#6B7D72]">{when(x.at)}</span></div><div className="mt-1 whitespace-pre-wrap">{x.message || x.note}</div></li>
              ))}
              {!(t.replies?.length || t.notes?.length) && <li className="text-[#6B7D72]">No activity yet</li>}
            </ul>
          </div>
          <details className="st-card p-4"><summary className="cursor-pointer st-overline">Chat transcript ({t.transcript?.length || 0})</summary>
            <ul className="mt-2 space-y-1.5 text-[12.5px]">{(t.transcript || []).map((m, i) => <li key={i}><b>{m.role === "user" ? "Customer" : "AI"}:</b> {m.text}</li>)}</ul></details>
        </div>}
        {refund && <RefundCreateDialog open onOpenChange={setRefund} order={t?.order_numbers?.[0] || ""} ticket={t?.ticket_number} onDone={refresh} />}
      </SheetContent>
    </Sheet>
  );
}

export function Support() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [assignee, setAssignee] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const dq = useDebounced(q);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "tickets", dq, status, assignee, page], placeholderData: keepPreviousData,
    queryFn: () => sapi.get("/studio/tickets", { params: { q: dq || undefined, status: status || undefined, assignee: assignee || undefined, page, page_size: PAGE } }).then((r) => r.data) });
  return (
    <>
      <PageHeader overline="Customer care" title="Customer Support" desc="Tickets from the AI assistant and staff. Payment, refund, damaged, incorrect and food-quality complaints are always reviewed by a person." />
      <Panel>
        <Toolbar>
          <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Ticket, name, email, order" testid="tickets-search-input" />
          <div className="flex flex-wrap gap-3">
            <FilterPills value={status} onChange={(v) => { setStatus(v); setPage(1); }} counts={data?.counts} options={[["", "All"], ["OPEN", "Open"], ["IN_PROGRESS", "In progress"], ["RESOLVED", "Resolved"], ["CLOSED", "Closed"]]} testid="tickets-status-filter" />
            <FilterPills value={assignee} onChange={setAssignee} options={[["", "Anyone"], ["me", "Mine"], ["unassigned", "Unassigned"]]} testid="tickets-assignee-filter" />
          </div>
        </Toolbar>
        <DataTable rowKey="ticket_number" onRowClick={(t) => setOpen(t.ticket_number)} loading={isLoading} error={error && apiError(error)} rows={data?.items} empty="No tickets" emptyHint="Tickets created by the AI chat assistant appear here." testid="tickets-table" columns={[
          { key: "ticket_number", label: "Ticket", render: (t) => <span className="st-mono font-semibold">{t.ticket_number}</span> },
          { key: "category", label: "Type" },
          { key: "summary", label: "Summary", render: (t) => <span className="line-clamp-2 max-w-md text-[12.5px]">{t.summary}</span> },
          { key: "priority", label: "Priority", render: (t) => <Pill>{t.priority}</Pill> },
          { key: "assigned", label: "Assignee", render: (t) => t.assigned_to_email || "—" },
          { key: "created_at", label: "Opened", render: (t) => when(t.created_at) },
          { key: "status", label: "Status", render: (t) => <Pill>{t.status}</Pill> },
        ]} />
        <Pager page={page} pageSize={PAGE} total={data?.total} onPage={setPage} />
      </Panel>
      <TicketSheet number={open} assignees={data?.assignees} onClose={() => setOpen(null)} />
    </>
  );
}

export function Chatbot() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const [summary, setSummary] = useState("");
  const [intent, setIntent] = useState("OTHER");
  const [assignee, setAssignee] = useState("");
  const [busy, setBusy] = useState(false);
  const dq = useDebounced(q);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "chats", dq, page], placeholderData: keepPreviousData, queryFn: () => sapi.get("/studio/chats", { params: { q: dq || undefined, page, page_size: PAGE } }).then((r) => r.data) });
  const { data: chat } = useQuery({ queryKey: ["studio", "chat", open], enabled: !!open, queryFn: () => sapi.get(`/studio/chats/${open}`).then((r) => r.data) });
  const stats = data?.stats || { chats: 0, tickets_from_ai: 0, escalated: 0 };
  const guardrails = data?.guardrails || [];

  const invChat = () => {
    qc.invalidateQueries({ queryKey: ["studio", "chats"] });
    qc.invalidateQueries({ queryKey: ["studio", "chat", open] });
    qc.invalidateQueries({ queryKey: ["studio", "tickets"] });
    qc.invalidateQueries({ queryKey: ["studio", "dashboard"] });
  };

  const escalate = async () => {
    setBusy(true);
    try {
      const { data: res } = await sapi.post(`/studio/chats/${open}/escalate`, {
        summary,
        intent,
        assigned_to: assignee || undefined,
      });
      toast.success(`Escalated to human support — ticket ${res.ticket_number} created`);
      setSummary("");
      invChat();
    } catch (e) { toast.error(apiError(e)); } finally { setBusy(false); }
  };

  const patchEsc = async (body, msg) => {
    try {
      await sapi.patch(`/studio/chats/${open}/escalation`, body);
      toast.success(msg);
      invChat();
    } catch (e) { toast.error(apiError(e)); }
  };

  return (
    <>
      <PageHeader overline="Customer care" title="AI Chatbot Management" desc="Review assistant transcripts, enforce server support guardrails, and escalate conversations to human care staff." />
      {data && <div className="mb-5 grid gap-4 sm:grid-cols-3">
        {[["Conversations", stats.chats ?? 0], ["Tickets filed by AI", stats.tickets_from_ai ?? 0], ["Escalated", stats.escalated ?? 0]].map(([l, v]) => <div key={l} className="st-card p-4"><div className="st-overline">{l}</div><div className="st-serif mt-1 text-[26px] font-semibold">{v}</div></div>)}
      </div>}
      {guardrails.length > 0 && <Panel className="mb-5 p-4" testid="ai-guardrails"><div className="st-overline mb-2">Guardrails (enforced on the server)</div><ul className="list-disc space-y-1 pl-5 text-[13px] text-[#36493E]">{guardrails.map((g) => <li key={g}>{g}</li>)}</ul></Panel>}
      <Panel>
        <Toolbar><SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Customer name or email" testid="chats-search-input" /></Toolbar>
        <DataTable onRowClick={(c) => { setOpen(c.id); setSummary(""); setAssignee(c.assigned_to || ""); }} loading={isLoading} error={error && apiError(error)} rows={data?.items} empty="No conversations yet" testid="chats-table" columns={[
          { key: "customer", label: "Customer", render: (c) => <div><div>{c.customer?.name}</div><div className="text-[11.5px] text-[#6B7D72]">{c.customer?.email}</div></div> },
          { key: "escalation_status", label: "Escalation", render: (c) => c.escalation_status ? <Pill tone={c.escalation_status === "RESOLVED" ? "success" : "danger"}>{c.escalation_status}</Pill> : (c.last_intent || "—") },
          { key: "message_count", label: "Messages" },
          { key: "ticket_count", label: "Tickets" },
          { key: "updated_at", label: "Last active", render: (c) => when(c.updated_at) },
        ]} />
        <Pager page={page} pageSize={PAGE} total={data?.total} onPage={setPage} />
      </Panel>
      <Sheet open={!!open} onOpenChange={(v) => !v && setOpen(null)}>
        <SheetContent className="studio-root w-full overflow-y-auto sm:max-w-xl" data-testid="chat-detail-sheet">
          <SheetHeader><SheetTitle className="st-serif">Conversation</SheetTitle></SheetHeader>
          {chat && <div className="mt-4 space-y-4 text-[13px]">
            {(chat.tickets || []).length > 0 && <div className="flex flex-wrap items-center gap-2">
              <span className="st-overline">Linked tickets:</span>
              {(chat.tickets || []).map((t) => <Pill key={t.ticket_number} tone={t.escalated ? "danger" : "neutral"}>{`${t.ticket_number} · ${t.status}`}</Pill>)}
            </div>}
            <div className="space-y-2">{(chat.messages || []).map((m, i) => <div key={i} className={`max-w-[85%] rounded-xl px-3 py-2 ${m.role === "user" ? "ml-auto bg-[#1B4D3E] text-white" : "bg-[#EDF2EE]"}`}>{m.text}</div>)}</div>

            {chat.chat?.escalated && (
              <div className="st-card grid gap-2 p-3 sm:grid-cols-2" data-testid="chat-escalation-controls">
                <Field label="Escalation status">
                  <Select value={chat.chat.escalation_status || "ESCALATED"} onValueChange={(v) => patchEsc({ escalation_status: v }, "Escalation status updated")}>
                    <SelectTrigger data-testid="chat-escalation-status-select"><SelectValue /></SelectTrigger>
                    <SelectContent>{["ESCALATED", "IN_REVIEW", "RESOLVED", "NONE"].map((s) => <SelectItem key={s} value={s}>{s.replace("_", " ")}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
                <Field label="Assigned staff">
                  <Select value={chat.chat.assigned_to || "none"} onValueChange={(v) => patchEsc({ assigned_to: v === "none" ? "" : v }, "Staff assignment updated")}>
                    <SelectTrigger data-testid="chat-escalation-assignee-select"><SelectValue placeholder="Unassigned" /></SelectTrigger>
                    <SelectContent><SelectItem value="none">Unassigned</SelectItem>{(chat.assignees || []).map((a) => <SelectItem key={a.id} value={a.id}>{a.name} ({a.email})</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
              </div>
            )}

            <div className="st-card space-y-3 border-[#FDE68A] bg-[#FFFBEB] p-4" data-testid="chat-escalate-box">
              <div className="st-overline flex items-center gap-1.5 text-[#92400E]"><Siren className="h-3.5 w-3.5" />Escalate to human support</div>
              <Textarea rows={2} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Summarize the customer issue for the human care ticket…" data-testid="chat-escalate-summary" />
              <div className="grid gap-2 sm:grid-cols-2">
                <Select value={intent} onValueChange={setIntent}>
                  <SelectTrigger data-testid="chat-escalate-intent"><SelectValue /></SelectTrigger>
                  <SelectContent>{["OTHER", "REFUND", "DAMAGED", "PAYMENT", "DELIVERY", "QUALITY"].map((k) => <SelectItem key={k} value={k}>{k}</SelectItem>)}</SelectContent>
                </Select>
                <Select value={assignee || "none"} onValueChange={(v) => setAssignee(v === "none" ? "" : v)}>
                  <SelectTrigger data-testid="chat-escalate-assignee"><SelectValue placeholder="Assign to (optional)" /></SelectTrigger>
                  <SelectContent><SelectItem value="none">Unassigned</SelectItem>{(chat.assignees || []).map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <Button className={btnPrimary} disabled={busy || summary.trim().length < 5} onClick={escalate} data-testid="chat-escalate-btn">Create & escalate ticket</Button>
            </div>
          </div>}
        </SheetContent>
      </Sheet>
    </>
  );
}

export function Reviews() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [del, setDel] = useState(null);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "reviews"], queryFn: () => sapi.get("/admin/reviews").then((r) => r.data.reviews) });
  const rows = (data || []).filter((r) => !q || `${r.product_name} ${r.author_name || r.name || ""} ${r.body || r.text || ""}`.toLowerCase().includes(q.toLowerCase()));
  const remove = async () => {
    try { await sapi.delete(`/admin/reviews/${del.id}`); toast.success("Review removed and rating recalculated"); qc.invalidateQueries({ queryKey: ["studio", "reviews"] }); setDel(null); } catch (e) { toast.error(apiError(e)); }
  };
  return (
    <>
      <PageHeader overline="Customer care" title="Customer Reviews" desc="Moderate published reviews. Removing a review recalculates the product rating on the storefront." />
      <Panel>
        <Toolbar><SearchBox value={q} onChange={setQ} placeholder="Product, author or text" testid="reviews-search-input" /></Toolbar>
        <DataTable loading={isLoading} error={error && apiError(error)} rows={rows} empty="No reviews yet" testid="reviews-table" columns={[
          { key: "product_name", label: "Product", render: (r) => <span className="font-semibold">{r.product_name}</span> },
          { key: "rating", label: "Rating", render: (r) => `${r.rating}★` },
          { key: "body", label: "Review", render: (r) => <span className="line-clamp-2 max-w-md text-[12.5px]">{r.title ? <b>{r.title}. </b> : null}{r.body || r.text || r.comment}</span> },
          { key: "author", label: "By", render: (r) => r.author_name || r.name || r.display_name || "—" },
          { key: "created_at", label: "Date", render: (r) => when(r.created_at) },
          { key: "a", label: "", render: (r) => <Button size="sm" variant="ghost" onClick={() => setDel(r)} data-testid={`review-delete-${r.id}`}><Trash2 className="h-4 w-4 text-[#B91C1C]" /></Button> },
        ]} />
      </Panel>
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} destructive title="Remove this review?" description="It disappears from the product page. This is audit-logged." confirmLabel="Remove" onConfirm={remove} testid="review-delete-dialog" />
    </>
  );
}

const G_NEXT = { RECEIVED: "ACKNOWLEDGED", ACKNOWLEDGED: "UNDER_REVIEW", UNDER_REVIEW: "RESOLVED", RESOLVED: "CLOSED" };

export function Grievances() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [create, setCreate] = useState(null);
  const [sel, setSel] = useState(null);
  const [note, setNote] = useState("");
  const [resolution, setResolution] = useState("");
  const dq = useDebounced(q);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "grievances", dq, status, page], placeholderData: keepPreviousData,
    queryFn: () => sapi.get("/studio/grievances", { params: { q: dq || undefined, status: status || undefined, page, page_size: PAGE } }).then((r) => r.data) });
  const inv = () => { qc.invalidateQueries({ queryKey: ["studio", "grievances"] }); qc.invalidateQueries({ queryKey: ["studio", "dashboard"] }); };
  const save = async () => {
    try { await sapi.post("/studio/grievances", create); toast.success("Grievance logged — acknowledge within 48 hours"); inv(); setCreate(null); } catch (e) { toast.error(apiError(e)); }
  };
  const advance = async (st) => {
    try { const { data: d } = await sapi.patch(`/studio/grievances/${sel.id}`, { status: st, note, resolution: resolution || undefined }); setSel(d.grievance); setNote(""); toast.success("Grievance updated"); inv(); } catch (e) { toast.error(apiError(e)); }
  };
  return (
    <>
      <PageHeader overline="Compliance" title="Grievance Management" desc="Consumer Protection (E-Commerce) Rules: acknowledge within 48 hours, resolve within one month. Overdue items are flagged."
        actions={<Button className={btnPrimary} onClick={() => setCreate({ complainant_name: "", complainant_email: "", channel: "EMAIL", category: "OTHER", description: "", order_number: "" })} data-testid="grievance-create-button"><Plus className="mr-1.5 h-4 w-4" />Log grievance</Button>} />
      <Panel>
        <Toolbar>
          <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Number, name, email, order" testid="grievances-search-input" />
          <FilterPills value={status} onChange={(v) => { setStatus(v); setPage(1); }} counts={data?.counts} options={[["", "All"], ["RECEIVED", "Received"], ["ACKNOWLEDGED", "Acknowledged"], ["UNDER_REVIEW", "Under review"], ["RESOLVED", "Resolved"], ["CLOSED", "Closed"]]} testid="grievances-status-filter" />
        </Toolbar>
        <DataTable onRowClick={(g) => { setSel(g); setResolution(g.resolution || ""); }} loading={isLoading} error={error && apiError(error)} rows={data?.items} empty="No grievances logged" emptyHint="Log grievances received by email, phone or letter so deadlines are tracked." testid="grievances-table" columns={[
          { key: "number", label: "Number", render: (g) => <span className="st-mono font-semibold">{g.number}</span> },
          { key: "complainant_name", label: "Complainant" },
          { key: "category", label: "Category" },
          { key: "due", label: "Deadline", render: (g) => (g.ack_overdue || g.resolution_overdue) ? <span className="flex items-center gap-1 font-semibold text-[#B91C1C]"><AlertTriangle className="h-3.5 w-3.5" />{g.ack_overdue ? "Ack overdue" : "Resolution overdue"}</span> : when(g.resolve_due_at).split(",")[0] },
          { key: "status", label: "Status", render: (g) => <Pill>{g.status}</Pill> },
        ]} />
        <Pager page={page} pageSize={PAGE} total={data?.total} onPage={setPage} />
      </Panel>
      <Dialog open={!!create} onOpenChange={(o) => !o && setCreate(null)}>
        <DialogContent className="studio-root max-w-lg" data-testid="grievance-dialog">
          <DialogHeader><DialogTitle className="st-serif">Log a grievance</DialogTitle></DialogHeader>
          {create && <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Complainant name"><Input value={create.complainant_name} onChange={(e) => setCreate({ ...create, complainant_name: e.target.value })} data-testid="grievance-name-input" /></Field>
            <Field label="Email"><Input value={create.complainant_email} onChange={(e) => setCreate({ ...create, complainant_email: e.target.value })} data-testid="grievance-email-input" /></Field>
            <Field label="Channel"><Select value={create.channel} onValueChange={(v) => setCreate({ ...create, channel: v })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{["EMAIL", "PHONE", "LETTER", "WEBSITE", "NCH"].map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent></Select></Field>
            <Field label="Order number (optional)"><Input value={create.order_number} onChange={(e) => setCreate({ ...create, order_number: e.target.value })} data-testid="grievance-order-input" /></Field>
            <div className="sm:col-span-2"><Field label="Description"><Textarea rows={3} value={create.description} onChange={(e) => setCreate({ ...create, description: e.target.value })} data-testid="grievance-description-input" /></Field></div>
          </div>}
          <DialogFooter><Button variant="outline" onClick={() => setCreate(null)}>Cancel</Button><Button className={btnPrimary} onClick={save} data-testid="grievance-save">Log grievance</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      <Sheet open={!!sel} onOpenChange={(v) => !v && setSel(null)}>
        <SheetContent className="studio-root w-full overflow-y-auto sm:max-w-lg" data-testid="grievance-detail-sheet">
          <SheetHeader><SheetTitle className="st-serif">Grievance <span className="st-mono">{sel?.number}</span></SheetTitle></SheetHeader>
          {sel && <div className="mt-4 space-y-4 text-[13.5px]">
            <Pill testid="grievance-detail-status">{sel.status}</Pill>
            <div className="st-card p-4"><div>{sel.complainant_name} · {sel.complainant_email}</div><p className="mt-2 text-[#36493E]">{sel.description}</p>
              <div className="mt-2 text-[12px] text-[#6B7D72]">Acknowledge by {when(sel.ack_due_at)} · Resolve by {when(sel.resolve_due_at)}</div></div>
            <Field label="Resolution"><Textarea rows={3} value={resolution} onChange={(e) => setResolution(e.target.value)} data-testid="grievance-resolution-input" /></Field>
            <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} data-testid="grievance-note-input" /></Field>
            {G_NEXT[sel.status] && <Button className={btnPrimary} onClick={() => advance(G_NEXT[sel.status])} data-testid="grievance-advance">Move to {G_NEXT[sel.status].replace("_", " ").toLowerCase()}</Button>}
            <ol className="space-y-1.5 text-[12.5px]">{sel.history?.map((h, i) => <li key={i} className="flex justify-between"><span><Pill>{h.status}</Pill> {h.note}</span><span className="text-[#6B7D72]">{h.by} · {when(h.at)}</span></li>)}</ol>
          </div>}
        </SheetContent>
      </Sheet>
    </>
  );
}
