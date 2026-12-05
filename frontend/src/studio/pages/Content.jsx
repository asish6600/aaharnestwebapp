import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Upload, Eye } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { sapi, apiError } from "@/studio/api";
import { BannerPreviewDialog } from "@/studio/pages/FestivalBannerEditor";
import { FESTIVAL_META } from "@/lib/festivalMeta";
import { PageHeader, Panel, DataTable, Pill, Field, EmptyState, when, btnPrimary } from "@/studio/ui";

const useInv = () => { const qc = useQueryClient(); return (k) => qc.invalidateQueries({ queryKey: ["studio", k] }); };

/* ---------------- Homepage & Banners (campaigns) ---------------- */
const bannerState = (c) => {
  if (c.is_live) return ["Live now", "success"];
  if (c.status !== "active") return ["Draft", undefined];
  if (c.end_at && new Date(c.end_at) < new Date()) return ["Ended", undefined];
  return ["Scheduled", "warning"];
};

export function Banners() {
  const [preview, setPreview] = useState(null);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "campaigns"], queryFn: () => sapi.get("/admin/campaigns").then((r) => r.data.campaigns) });
  const rows = (data || []).slice().sort((a, b) => (b.is_live - a.is_live) || ((b.priority || 0) - (a.priority || 0)));
  return (
    <>
      <PageHeader overline="Content" title="Homepage & Banners" desc="Campaign schedule & preview (read-only). Campaign authoring & publishing is coming soon."
        actions={<Button className={btnPrimary} disabled data-testid="banner-create-button"><Plus className="mr-1.5 h-4 w-4" />New banner (coming soon)</Button>} />
      <Panel>
        <DataTable rowKey="campaign_slug" loading={isLoading} error={error && apiError(error)} rows={rows} empty="No campaigns" testid="banners-table" columns={[
          { key: "campaign_name", label: "Campaign", render: (c) => <div><div className="font-semibold">{c.campaign_name}</div><div className="st-mono text-[11.5px] text-[#6B7D72]">{c.campaign_slug}</div></div> },
          { key: "festival", label: "Festival", render: (c) => (c.festival ? <span data-testid={`banner-festival-${c.campaign_slug}`}>{FESTIVAL_META[c.festival]?.emoji} {FESTIVAL_META[c.festival]?.label}</span> : <span className="text-[#6B7D72]">—</span>) },
          { key: "priority", label: "Priority", render: (c) => c.priority ?? 0 },
          { key: "discount", label: "Discount", render: (c) => (c.discount_value ? `${c.discount_value}${c.discount_type === "percentage" ? "%" : "₹"}` : "—") },
          { key: "window", label: "Runs (IST)", render: (c) => <span className="text-[12px]">{c.start_at ? when(c.start_at).split(",")[0] : "—"} → {c.end_at ? when(c.end_at).split(",")[0] : "—"}</span> },
          { key: "status", label: "Status", render: (c) => { const [l, tone] = bannerState(c); return <Pill tone={tone} testid={`banner-state-${c.campaign_slug}`}>{l}</Pill>; } },
          { key: "a", label: "", render: (c) => <div className="flex gap-1">
            <Button size="sm" variant="ghost" onClick={() => setPreview(c)} data-testid={`banner-preview-${c.campaign_slug}`}><Eye className="h-4 w-4" /></Button>
          </div> },
        ]} />
      </Panel>
      <BannerPreviewDialog campaign={preview} onClose={() => setPreview(null)} />
    </>
  );
}

/* ---------------- Recipes & Articles ---------------- */
export function Recipes() {
  return (
    <>
      <PageHeader overline="Content" title="Recipes & Articles" desc="Storefront recipes & articles are served directly from the seeded database. Studio editorial authoring is pending migration."
        actions={<Button className={btnPrimary} disabled data-testid="piece-create-button"><Plus className="mr-1.5 h-4 w-4" />New item (coming soon)</Button>} />
      <Panel className="p-8" testid="recipes-disabled-panel">
        <EmptyState title="Editorial CMS is coming soon" hint="All 34 recipes and 15 articles remain live on the storefront. Studio editing is disabled until the CMS write APIs are enabled." />
      </Panel>
    </>
  );
}

/* ---------------- FAQs ---------------- */
export function Faqs() {
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "faqs"], queryFn: () => sapi.get("/studio/faqs").then((r) => r.data.items) });
  return (
    <>
      <PageHeader overline="Content" title="FAQs" desc="Published custom FAQs (read-only). FAQ authoring is coming soon."
        actions={<Button className={btnPrimary} disabled data-testid="faq-create-button"><Plus className="mr-1.5 h-4 w-4" />New FAQ (coming soon)</Button>} />
      <Panel>
        <DataTable loading={isLoading} error={error && apiError(error)} rows={data} empty="No custom FAQs yet" emptyHint="The storefront still shows its built-in FAQ set." testid="faqs-table" columns={[
          { key: "question", label: "Question", render: (f) => <div><div className="font-semibold">{f.question}</div><div className="line-clamp-1 text-[12px] text-[#6B7D72]">{f.answer}</div></div> },
          { key: "group", label: "Group" },
          { key: "status", label: "Status", render: (f) => <Pill>{f.status}</Pill> },
          { key: "updated_at", label: "Updated", render: (f) => when(f.updated_at) },
        ]} />
      </Panel>
    </>
  );
}

/* ---------------- Legal pages ---------------- */
const LEGAL_LABEL = { privacy: "Privacy Policy", terms: "Terms of Use", shipping: "Shipping Policy", returns: "Return & Refund Policy", cancellation: "Cancellation Policy", disclaimer: "Disclaimer" };

export function Legal() {
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "legal"], queryFn: () => sapi.get("/studio/legal").then((r) => r.data.items) });
  return (
    <>
      <PageHeader overline="Compliance" title="Legal Pages" desc="Storefront policy overrides status (read-only). Draft & publish workflows are coming soon." />
      <Panel>
        <DataTable rowKey="slug" loading={isLoading} error={error && apiError(error)} rows={data} testid="legal-table" columns={[
          { key: "slug", label: "Policy", render: (p) => <span className="font-semibold">{LEGAL_LABEL[p.slug] || p.slug}</span> },
          { key: "pub", label: "Storefront shows", render: (p) => (p.published ? <Pill tone="success">Studio version</Pill> : <Pill tone="neutral">Built-in text</Pill>) },
          { key: "when", label: "Last published", render: (p) => (p.published ? `${when(p.published.published_at)} · ${p.published.published_by}` : "—") },
          { key: "draft", label: "Draft", render: (p) => (p.draft ? when(p.draft.saved_at) : "—") },
        ]} />
      </Panel>
    </>
  );
}

/* ---------------- Certifications & supplier documents ---------------- */
export function Documents() {
  return (
    <>
      <PageHeader overline="Compliance" title="Organic Certifications & Supplier Documents" desc="Compliance document vault is pending backend storage activation."
        actions={<Button className={btnPrimary} disabled data-testid="document-upload-button"><Upload className="mr-1.5 h-4 w-4" />Upload document (coming soon)</Button>} />
      <Panel className="p-8" testid="documents-disabled-panel">
        <EmptyState title="Document vault is coming soon" hint="Upload and private storage endpoints are disabled until compliance document storage is enabled." />
      </Panel>
    </>
  );
}

/* ---------------- FSSAI & ISO trust marks ---------------- */
function TrustMarkCard({ k, m, onSaved }) {
  const [f, setF] = useState({ number: m.number || "", valid_until: m.valid_until || "", enabled: m.enabled });
  const [busy, setBusy] = useState(false);
  const [rm, setRm] = useState(false);
  const logo = m.logo_url ? (m.logo_url.startsWith("/api") ? `${process.env.REACT_APP_BACKEND_URL || ""}${m.logo_url}` : m.logo_url) : "";
  const save = async () => {
    setBusy(true);
    try { await sapi.put(`/studio/trust-marks/${k}`, f); toast.success(f.number ? `${m.label} details saved — shown on the storefront when enabled` : `${m.label} saved as a placeholder — hidden on the live site until a real number is entered`); onSaved(); }
    catch (e) { toast.error(apiError(e)); } finally { setBusy(false); }
  };
  const upload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    setBusy(true);
    try { await sapi.post(`/studio/trust-marks/${k}/logo`, fd); toast.success("Official logo uploaded"); onSaved(); }
    catch (er) { toast.error(apiError(er, "Upload failed.")); } finally { setBusy(false); e.target.value = ""; }
  };
  return (
    <Panel className="p-5" testid={`trust-card-${k}`}>
      <div className="flex items-start gap-4">
        <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-[#E5EBE6] bg-white" data-testid={`trust-logo-preview-${k}`}>
          {logo ? <img src={logo} alt={`${m.label} logo`} className="h-full w-full object-contain p-1.5" /> : <span className="px-2 text-center text-[11px] text-[#6B7D72]">Placeholder mark in use</span>}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="st-serif text-[19px] font-semibold">{m.label}</h3>
            <div className="flex flex-wrap gap-1.5">
            {m.placeholder || m.expired ? null : <Pill tone={f.enabled ? "success" : "neutral"}>{f.enabled ? "Shown" : "Hidden"}</Pill>}
            {m.placeholder && <Pill tone="warning" testid={`trust-placeholder-${k}`}>Placeholder — hidden on the live site</Pill>}
            {m.expired && <Pill tone="danger" testid={`trust-expired-${k}`}>Expired — hidden on the live site</Pill>}
            </div>
          </div>
          <p className="text-[12.5px] text-[#526359]">{m.subtitle}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <span className="rounded-md border border-dashed border-[#DCE5DE] px-3 py-1 text-[12px] text-[#6B7D72]">Logo upload is coming soon</span>
          </div>
        </div>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label={k === "fssai" ? "FSSAI licence number (14 digits)" : "Certificate number"}>
          <Input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} className="st-mono" placeholder={k === "fssai" ? "10026XXXXXXXXX" : "e.g. IN-22000-1234"} data-testid={`trust-number-${k}`} />
        </Field>
        <Field label="Valid until"><Input type="date" value={f.valid_until} onChange={(e) => setF({ ...f, valid_until: e.target.value })} data-testid={`trust-valid-${k}`} /></Field>
      </div>
      <div className="mt-4 flex items-center justify-between">
        <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} className="h-4 w-4 accent-[#1B4D3E]" data-testid={`trust-enabled-${k}`} />Show on website</label>
        <Button className={btnPrimary} disabled={busy} onClick={save} data-testid={`trust-save-${k}`}>Save</Button>
      </div>
      {m.updated_by && <p className="mt-2 text-[11.5px] text-[#6B7D72]">Last updated {when(m.updated_at)} by {m.updated_by}</p>}
      <ConfirmDialog open={rm} onOpenChange={setRm} title={`Remove the ${m.label} logo?`} description="The website falls back to the placeholder mark." confirmLabel="Remove" destructive testid={`trust-logo-remove-dialog-${k}`}
        onConfirm={async () => { try { await sapi.delete(`/studio/trust-marks/${k}/logo`); toast.success("Logo removed"); onSaved(); setRm(false); } catch (e) { toast.error(apiError(e)); } }} />
    </Panel>
  );
}

export function TrustMarks() {
  const inv = useInv();
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "trust-marks"], queryFn: () => sapi.get("/studio/trust-marks").then((r) => r.data.marks) });
  return (
    <>
      <PageHeader overline="Compliance" title="FSSAI & ISO Marks" desc="Licence numbers and official logos shown in the website footer and on every product page. Logos: PNG, JPG or WEBP up to 2 MB. Changes are audit-logged." />
      {isLoading && <div className="grid gap-5 lg:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="st-card h-64 animate-pulse" />)}</div>}
      {error && <div className="text-[#B91C1C]">{apiError(error)}</div>}
      {data && <div className="grid gap-5 lg:grid-cols-3">{Object.entries(data).map(([k, m]) => <TrustMarkCard key={`${k}-${m.updated_at}-${m.logo_url}`} k={k} m={m} onSaved={() => inv("trust-marks")} />)}</div>}
    </>
  );
}
