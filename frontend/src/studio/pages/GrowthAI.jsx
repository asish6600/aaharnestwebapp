/**
 * Search & AI Growth Studio — OAuth connection, AI suggestions (human approval), GEO visibility,
 * monitoring alerts, catalogue sync log, reviewed translations and performance history.
 * Every number comes from the API; empty states say what is missing instead of showing samples.
 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Sparkles, Check, X, RefreshCw, Link2, Unlink, AlertTriangle, Plus, Trash2, Bell, Play, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { sapi, apiError } from "@/studio/api";
import { Panel, Pill, Field, btnPrimary, when } from "@/studio/ui";
import { safeExternalHref } from "@/lib/url";
import { useStudio } from "@/studio/auth";

export const H = ({ children }) => <h3 className="st-serif mb-3 text-lg text-[#121E17]">{children}</h3>;
export const Muted = ({ children, testid }) => <p className="text-[12.5px] text-[#6B7D72]" data-testid={testid}>{children}</p>;
const sel = "h-9 w-full rounded-md border border-[#DCE5DE] bg-white px-2 text-sm";
const q = (path) => ({ queryKey: ["studio", "seo", path], queryFn: () => sapi.get(`/studio/seo/${path}`).then((r) => r.data), retry: false });

function useBusy() {
  const [busy, setBusy] = useState(false);
  const run = async (fn, ok) => { setBusy(true); try { const r = await fn(); if (ok) toast.success(ok); return r; } catch (e) { toast.error(apiError(e)); } finally { setBusy(false); } };
  return [busy, run];
}

/* ---------------- Google OAuth ---------------- */
export function GoogleConnect() {
  const qc = useQueryClient();
  const { staff } = useStudio();
  const { data } = useQuery(q("google/oauth"));
  const [busy, run] = useBusy();
  const isSuper = (staff?.roles || []).includes("super_admin");
  useEffect(() => {
    const p = new URLSearchParams(window.location.search).get("google");
    if (!p) return;
    const msg = { connected: "Google account connected", denied: "Google consent was cancelled", invalid_state: "Connection link expired — try again",
      exchange_failed: "Google rejected the authorisation code — check the OAuth client and redirect URI", no_refresh_token: "Google did not return offline access — remove the app from your Google account permissions and connect again" }[p];
    p === "connected" ? toast.success(msg) : toast.error(msg || p);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  if (!data) return null;
  // REMINDER: DO NOT HARDCODE THE URL, OR ADD ANY FALLBACKS OR REDIRECT URLS, THIS BREAKS THE AUTH
  const connect = () => run(async () => { const r = (await sapi.post("/studio/seo/google/oauth/start", { origin: window.location.origin })).data; window.location.href = r.auth_url; });
  const disconnect = () => run(async () => { await sapi.post("/studio/seo/google/oauth/disconnect"); qc.invalidateQueries({ queryKey: ["studio", "seo"] }); }, "Google disconnected and access revoked");
  return (
    <Panel className="p-4" testid="google-oauth-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <H>Company Google account (OAuth)</H>
        <Pill tone={data.connected ? "success" : data.client_configured ? "warning" : undefined} testid="google-oauth-state">
          {data.connected ? "Connected" : data.client_configured ? "Not connected" : "OAuth client not configured"}</Pill>
      </div>
      {data.connected ? <dl className="grid gap-x-4 gap-y-1 text-[12.5px] sm:grid-cols-3">
        <div><dt className="text-[#6B7D72]">Google account</dt><dd className="st-mono" data-testid="google-oauth-email">{data.google_email || "—"}</dd></div>
        <div><dt className="text-[#6B7D72]">Connected</dt><dd>{when(data.connected_at)} by {data.connected_by}</dd></div>
        <div><dt className="text-[#6B7D72]">Access</dt><dd>Search Console, Analytics (read-only), Merchant Center</dd></div>
      </dl> : <Muted>One sign-in gives the Studio read access to Search Console and GA4 reports and Merchant Center product status. Tokens are encrypted on the server and never reach the browser.</Muted>}
      {data.last_error && <p className="mt-2 text-[12.5px] text-[#B91C1C]" data-testid="google-oauth-error">{data.last_error}</p>}
      {!data.client_configured && <div className="mt-2 rounded-md bg-[#FFF7E6] p-2 text-[12px] text-[#8A6212]" data-testid="google-oauth-setup">
        Needs GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET server secrets (Google Cloud Console → APIs &amp; Services → Credentials → OAuth client, type “Web application”).
        Authorised redirect URIs: {data.allowed_origins.map((o) => <span key={o} className="st-mono block break-all">{o}{data.redirect_path}</span>)}</div>}
      <div className="mt-3 flex gap-2">
        {!data.connected && <Button size="sm" className={btnPrimary} disabled={busy || !data.client_configured || !isSuper} onClick={connect} data-testid="google-oauth-connect"><Link2 className="mr-1 h-3.5 w-3.5" />Connect Google account</Button>}
        {data.connected && <Button size="sm" variant="outline" disabled={busy || !isSuper} onClick={disconnect} data-testid="google-oauth-disconnect"><Unlink className="mr-1 h-3.5 w-3.5" />Disconnect &amp; revoke</Button>}
        {!isSuper && <Muted>Only a Super Admin can connect or disconnect.</Muted>}
      </div>
    </Panel>
  );
}

/* ---------------- AI assistant ---------------- */
const KIND_LABEL = { meta: "SEO title & meta", faq: "Product FAQs (AEO)", description: "Product description", keywords: "Keyword plan", article: "Article draft", translation: "Translation" };

function PayloadEditor({ kind, value, onChange }) {
  const set = (k, v) => onChange({ ...value, [k]: v });
  if (kind === "translation") return <div className="grid gap-2">
    <Field label="Translated name"><Input value={value.name || ""} onChange={(e) => set("name", e.target.value)} data-testid="ai-edit-tr-name" /></Field>
    <Field label="Translated description"><Textarea rows={5} value={value.description || ""} onChange={(e) => set("description", e.target.value)} data-testid="ai-edit-tr-description" /></Field>
    <Field label="English back-translation (for checking meaning — update if you change the text)"><Textarea rows={3} value={value.back_translation || ""} onChange={(e) => set("back_translation", e.target.value)} data-testid="ai-edit-tr-back" /></Field>
    <p className="rounded-md bg-[#FFF7E6] p-2 text-[12px] text-[#8A6212]">Approve only if a fluent reader has checked the translated text against the English source. Approving publishes this language version.</p></div>;
  if (kind === "article") return <div className="grid gap-2">
    <Field label={`Title (${(value.title || "").length}/70)`}><Input value={value.title || ""} onChange={(e) => set("title", e.target.value)} data-testid="ai-edit-article-title" /></Field>
    <Field label={`Summary / meta description (${(value.summary || "").length}/160)`}><Textarea rows={2} value={value.summary || ""} onChange={(e) => set("summary", e.target.value)} data-testid="ai-edit-article-summary" /></Field>
    <Field label="Linked products (slugs, one per line — only real published products are kept)"><Textarea rows={3} className="st-mono text-[12px]" value={(value.linked_products || []).join("\n")}
      onChange={(e) => set("linked_products", e.target.value.split(/\s+/).filter(Boolean))} data-testid="ai-edit-article-products" /></Field>
    {value._removed_unknown_products?.length > 0 && <Muted>Removed suggestions that are not in the catalogue: {value._removed_unknown_products.join(", ")}</Muted>}
    <div className="space-y-1.5" data-testid="ai-edit-article-sections">{(value.sections || []).map((b, i) => {
      const up = (v) => set("sections", value.sections.map((x, j) => (j === i ? { ...x, ...v } : x)));
      return <div key={i} className="flex gap-2"><span className="mt-2 w-6 shrink-0 text-[11px] font-bold uppercase text-[#6B7D72]">{b.type}</span>
        {b.type === "ul" ? <Textarea rows={Math.max(2, (b.items || []).length)} value={(b.items || []).join("\n")} onChange={(e) => up({ items: e.target.value.split("\n") })} />
          : <Textarea rows={b.type === "h" ? 1 : 3} value={b.text || ""} onChange={(e) => up({ text: e.target.value })} />}
        <Button size="sm" variant="ghost" onClick={() => set("sections", value.sections.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button></div>; })}</div></div>;
  if (kind === "meta") return <div className="grid gap-2">
    <Field label={`SEO title (${(value.seo_title || "").length}/60)`}><Input value={value.seo_title || ""} onChange={(e) => set("seo_title", e.target.value)} data-testid="ai-edit-seo_title" /></Field>
    <Field label={`Meta description (${(value.meta_description || "").length}/158)`}><Textarea rows={2} value={value.meta_description || ""} onChange={(e) => set("meta_description", e.target.value)} data-testid="ai-edit-meta_description" /></Field>
    <Field label="Image alt"><Input value={value.image_alt || ""} onChange={(e) => set("image_alt", e.target.value)} data-testid="ai-edit-image_alt" /></Field></div>;
  if (kind === "description") return <Field label="Description"><Textarea rows={6} value={value.description || ""} onChange={(e) => set("description", e.target.value)} data-testid="ai-edit-description" /></Field>;
  if (kind === "faq") { const faqs = value.faqs || []; const up = (i, k, v) => set("faqs", faqs.map((f, j) => (j === i ? { ...f, [k]: v } : f)));
    return <div className="space-y-2">{faqs.map((f, i) => <div key={i} className="rounded-md border border-[#E5E8E2] p-2" data-testid={`ai-faq-${i}`}>
      <div className="flex gap-2"><Input value={f.q} onChange={(e) => up(i, "q", e.target.value)} data-testid={`ai-faq-q-${i}`} />
        <Button size="sm" variant="ghost" onClick={() => set("faqs", faqs.filter((_, j) => j !== i))} data-testid={`ai-faq-remove-${i}`}><Trash2 className="h-3.5 w-3.5" /></Button></div>
      <Textarea className="mt-1" rows={2} value={f.a} onChange={(e) => up(i, "a", e.target.value)} data-testid={`ai-faq-a-${i}`} /></div>)}</div>; }
  return <Field label="JSON (edit carefully)"><Textarea rows={10} className="st-mono text-[12px]" defaultValue={JSON.stringify(value, null, 2)}
    onChange={(e) => { try { onChange(JSON.parse(e.target.value)); } catch { /* keep last valid */ } }} data-testid="ai-edit-json" /></Field>;
}

function SuggestionCard({ s, onDone }) {
  const [val, setVal] = useState(s.payload);
  const [busy, run] = useBusy();
  const pending = s.status === "PENDING";
  return (
    <div className="rounded-lg border border-[#E5E8E2] bg-white p-3" data-testid={`ai-suggestion-${s.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
        <span><b>{s.target.label}</b> · {KIND_LABEL[s.kind]} <span className="text-[11.5px] text-[#6B7D72]">· {when(s.created_at)} by {s.created_by} · {s.model}</span></span>
        <Pill tone={pending ? "warning" : s.status === "APPROVED" ? "success" : undefined}>{s.status}</Pill>
      </div>
      {s.flags?.length > 0 && <div className="mt-2 rounded-md bg-[#FEE2E2] p-2 text-[12px] text-[#7F1D1D]" data-testid={`ai-flags-${s.id}`}>
        <AlertTriangle className="mr-1 inline h-3.5 w-3.5" />Unverified claims detected — edit them out before approving:
        <ul className="mt-1 list-disc pl-5">{s.flags.map((f, i) => <li key={i}><b>{f.type}</b> “{f.text}”{f.context ? <span className="block text-[11.5px] italic">…{f.context}…</span> : null}</li>)}</ul></div>}
      {pending ? <div className="mt-2"><PayloadEditor kind={s.kind} value={val} onChange={setVal} /></div>
        : <pre className="mt-2 max-h-40 overflow-auto rounded bg-[#F1F4EF] p-2 text-[11px]">{JSON.stringify(s.approved_payload || s.payload, null, 2)}</pre>}
      {pending && s.current && Object.keys(s.current).length > 0 && <details className="mt-2 text-[12px]"><summary className="cursor-pointer text-[#1B4D3E]">Currently live</summary>
        <pre className="mt-1 max-h-40 overflow-auto rounded bg-[#F8F5EC] p-2 text-[11px]">{JSON.stringify(s.current, null, 2)}</pre></details>}
      {pending && <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        <Muted>Approving applies: {s.apply_label}</Muted>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => sapi.post(`/studio/seo/ai/suggestions/${s.id}/reject`), "Rejected").then(onDone)} data-testid={`ai-reject-${s.id}`}><X className="mr-1 h-3.5 w-3.5" />Reject</Button>
        <Button size="sm" className={btnPrimary} disabled={busy} onClick={() => run(() => sapi.post(`/studio/seo/ai/suggestions/${s.id}/approve`, { payload: val })).then((r) => r && (toast.success(r.data.result?.message || "Approved and applied"), onDone()))} data-testid={`ai-approve-${s.id}`}><Check className="mr-1 h-3.5 w-3.5" />Approve &amp; apply</Button>
      </div>}
    </div>
  );
}

const LANGS_ALL = { hi: "Hindi", or: "Odia", bn: "Bengali", gu: "Gujarati", ta: "Tamil", te: "Telugu" };

function BatchPanel({ onQueued }) {
  const [lang, setLang] = useState("or");
  const { data } = useQuery(q(`ai/presets?lang=${lang}&limit=20`));
  const [topics, setTopics] = useState(null);
  const [picked, setPicked] = useState(null);
  const [job, setJob] = useState(null);
  const [busy, run] = useBusy();
  useEffect(() => { if (data && topics === null) setTopics(data.article_topics.join("\n")); }, [data, topics]);
  useEffect(() => { if (data) setPicked(data.top_products.filter((p) => !p.translated && !p.draft_pending).map((p) => p.slug)); }, [data]);
  useEffect(() => {
    if (!job || job.status === "DONE") return undefined;
    const t = setInterval(async () => { const j = (await sapi.get(`/studio/seo/ai/batch/${job.id}`)).data; setJob(j); if (j.status === "DONE") { onQueued(); toast.success(`${j.done} drafts ready for review${j.failed ? `, ${j.failed} failed` : ""}`); } }, 4000);
    return () => clearInterval(t);
  }, [job, onQueued]);
  const start = (body) => run(async () => setJob((await sapi.post("/studio/seo/ai/batch", body)).data));
  if (!data) return null;
  const toggle = (slug) => setPicked((x) => (x.includes(slug) ? x.filter((y) => y !== slug) : [...x, slug]));
  return (
    <Panel className="p-4" testid="ai-batch-panel">
      <H>Batch drafts</H>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <p className="mb-1 text-[13px] font-semibold">Guides: mustard oil &amp; Odisha millets</p>
          <Textarea rows={7} value={topics || ""} onChange={(e) => setTopics(e.target.value)} data-testid="ai-batch-topics" />
          <Muted>One topic per line (max 10). Each becomes an article draft linked only to real catalogue products; approving saves it as a DRAFT article — publish it from Recipes &amp; Articles.</Muted>
          <Button size="sm" className={`mt-2 ${btnPrimary}`} disabled={busy || (job && job.status !== "DONE")} onClick={() => start({ kind: "article", topics: (topics || "").split("\n").filter((t) => t.trim()) })} data-testid="ai-batch-articles">Draft these articles</Button>
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between"><p className="text-[13px] font-semibold">Translations for top products</p>
            <select className="h-8 rounded-md border border-[#DCE5DE] bg-white px-2 text-[12.5px]" value={lang} onChange={(e) => setLang(e.target.value)} data-testid="ai-batch-lang">
              {Object.entries(LANGS_ALL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          <ul className="max-h-48 overflow-y-auto rounded-md border border-[#E5E8E2] p-2 text-[12.5px]" data-testid="ai-batch-products">{data.top_products.map((p) => <li key={p.slug} className="flex items-center gap-2 py-0.5">
            <input type="checkbox" checked={(picked || []).includes(p.slug)} disabled={p.translated} onChange={() => toggle(p.slug)} data-testid={`ai-batch-pick-${p.slug}`} />
            <span className="flex-1">{p.name}{p.odia_name ? <span className="text-[#6B7D72]"> · {p.odia_name}</span> : null}</span>
            {p.translated ? <Pill tone="success">Live</Pill> : p.draft_pending ? <Pill tone="warning">Draft waiting</Pill> : null}</li>)}</ul>
          <Muted>{data.ranking_note} AI drafts are never published automatically — a fluent {LANGS_ALL[lang]} reader must review and approve each one.</Muted>
          <Button size="sm" className={`mt-2 ${btnPrimary}`} disabled={busy || !picked?.length || (job && job.status !== "DONE")} onClick={() => start({ kind: "translation", lang, slugs: picked })} data-testid="ai-batch-translations">Draft {picked?.length || 0} {LANGS_ALL[lang]} translations</Button>
        </div>
      </div>
      {job && <p className="mt-3 text-[12.5px]" data-testid="ai-batch-progress">{job.status === "DONE" ? "Finished" : "Drafting…"} {job.done + job.failed}/{job.total}{job.failed ? ` · ${job.failed} failed: ${job.errors.slice(0, 3).join("; ")}` : ""}</p>}
    </Panel>
  );
}

export function AiAssistant() {
  const qc = useQueryClient();
  const [status, setStatus] = useState("PENDING");
  const [kind, setKind] = useState("");
  const { data } = useQuery({ ...q(`ai/suggestions?status=${status}${kind ? `&kind=${kind}` : ""}`) });
  const { data: prods } = useQuery(q("products"));
  const [f, setF] = useState({ kind: "meta", slug: "", topic: "", lang: "or", notes: "" });
  const [busy, run] = useBusy();
  const refresh = () => qc.invalidateQueries({ queryKey: ["studio", "seo"] });
  const gen = () => run(() => sapi.post("/studio/seo/ai/generate", { ...f, slug: f.slug || null, topic: f.topic || null, lang: f.kind === "translation" ? f.lang : null }), "Suggestion ready for review").then((r) => r && (setStatus("PENDING"), refresh()));
  return (
    <div className="space-y-4">
      <Panel className="p-4" testid="ai-generate-panel">
        <H><Sparkles className="mr-1 inline h-4 w-4 text-[#B45309]" />AI suggestions (Claude Sonnet 5.5)</H>
        <div className="grid gap-2 sm:grid-cols-4">
          <Field label="What to draft"><select className={sel} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} data-testid="ai-kind">
            {Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          {f.kind === "article"
            ? <div className="sm:col-span-2"><Field label="Article topic"><Input value={f.topic} placeholder="e.g. How wooden cold-pressed mustard oil is made" onChange={(e) => setF({ ...f, topic: e.target.value })} data-testid="ai-topic" /></Field></div>
            : <div className={`flex gap-2 sm:col-span-2`}><div className="flex-1"><Field label="Product"><select className={sel} value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value })} data-testid="ai-product">
              <option value="">Choose a product…</option>{(prods?.products || []).map((p) => <option key={p.slug} value={p.slug}>{p.name}</option>)}</select></Field></div>
              {f.kind === "translation" && <Field label="Language"><select className={sel} value={f.lang} onChange={(e) => setF({ ...f, lang: e.target.value })} data-testid="ai-lang">
                {Object.entries(LANGS_ALL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>}</div>}
          <div className="flex items-end"><Button className={`w-full ${btnPrimary}`} disabled={busy || (f.kind === "article" ? !f.topic : !f.slug)} onClick={gen} data-testid="ai-generate">{busy ? "Drafting…" : "Draft suggestion"}</Button></div>
          <div className="sm:col-span-4"><Field label="Notes for the AI (optional)"><Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="e.g. mention the Odia name; focus on breakfast use" data-testid="ai-notes" /></Field></div>
        </div>
        <Muted>Drafts use only recorded product facts. Nothing is published until a staff member approves it; unverified claims (organic, FSSAI, ISO, health, ratings, nutrition figures) are blocked server-side. Articles are saved as drafts in Recipes &amp; Articles.</Muted>
      </Panel>
      <BatchPanel onQueued={refresh} />
      <div className="flex flex-wrap items-center gap-1.5" data-testid="ai-status-filter">
        {["PENDING", "APPROVED", "REJECTED", "ALL"].map((s) => <button key={s} onClick={() => setStatus(s)} data-testid={`ai-status-${s.toLowerCase()}`}
          className={`rounded-full px-3 py-1 text-[12.5px] font-semibold ${status === s ? "bg-[#1B4D3E] text-white" : "bg-white ring-1 ring-[#D9DED6]"}`}>{s}{data?.counts?.[s] != null ? ` ${data.counts[s]}` : ""}</button>)}
        <select className="ml-2 h-8 rounded-md border border-[#DCE5DE] bg-white px-2 text-[12.5px]" value={kind} onChange={(e) => setKind(e.target.value)} data-testid="ai-kind-filter">
          <option value="">All types</option>{Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </div>
      <div className="space-y-3">{(data?.suggestions || []).map((s) => <SuggestionCard key={s.id} s={s} onDone={refresh} />)}
        {data && !data.suggestions.length && <Muted testid="ai-empty">No suggestions in this list.</Muted>}</div>
    </div>
  );
}

/* ---------------- GEO / AI visibility ---------------- */
export function GeoVisibility() {
  const qc = useQueryClient();
  const { data: cfg } = useQuery(q("geo/prompts"));
  const { data: sum } = useQuery(q("geo/summary"));
  const [prompt, setPrompt] = useState("");
  const [obs, setObs] = useState({ prompt_id: "", platform: "chatgpt", source: "manual", mentioned: false, aaharnest_cited: false, excerpt: "", evidence_url: "", cited_urls: "" });
  const [busy, run] = useBusy();
  const refresh = () => qc.invalidateQueries({ queryKey: ["studio", "seo"] });
  if (!cfg) return <Muted>Loading…</Muted>;
  const save = () => run(() => sapi.post("/studio/seo/geo/observations", { ...obs, cited_urls: obs.cited_urls.split(/\s+/).filter(Boolean) }), "Observation recorded").then((r) => r && (setObs({ ...obs, excerpt: "", evidence_url: "", cited_urls: "" }), refresh()));
  return (
    <div className="space-y-4">
      <Panel className="p-4" testid="geo-summary">
        <H>AI platform visibility</H>
        <div className="grid gap-3 sm:grid-cols-5">{sum?.platforms.map((p) => <div key={p.platform} className="rounded-lg bg-[#F1F4EF] p-3" data-testid={`geo-platform-${p.platform}`}>
          <p className="text-[11px] uppercase text-[#6B7D72]">{p.label}</p>
          {p.observations ? <><p className="text-xl font-bold">{Math.round((p.mentioned / p.observations) * 100)}%</p><Muted>mentioned in {p.mentioned}/{p.observations} · cited {p.cited}</Muted>
            <Muted>{Object.entries(p.sources).map(([k, v]) => `${v} ${k.replace("_", " ")}`).join(" · ")}</Muted></> : <Muted>No observations yet</Muted>}</div>)}</div>
        <div className="mt-2"><Muted>{sum?.note}</Muted></div>
      </Panel>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel className="p-4" testid="geo-prompts">
          <H>Tracked prompts</H>
          <div className="flex gap-2"><Input value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="e.g. where to buy wooden cold pressed mustard oil from Odisha" data-testid="geo-prompt-input" />
            <Button size="sm" className={btnPrimary} disabled={busy || prompt.length < 5} onClick={() => run(() => sapi.post("/studio/seo/geo/prompts", { prompt }), "Prompt added").then((r) => r && (setPrompt(""), refresh()))} data-testid="geo-prompt-add"><Plus className="h-4 w-4" /></Button></div>
          <ul className="mt-2 divide-y divide-[#E5E8E2] text-[13px]">{cfg.prompts.map((p) => <li key={p.id} className="flex items-center justify-between py-1.5" data-testid={`geo-prompt-${p.id}`}>{p.prompt}
            <Button size="sm" variant="ghost" onClick={() => run(() => sapi.delete(`/studio/seo/geo/prompts/${p.id}`)).then(refresh)} data-testid={`geo-prompt-delete-${p.id}`}><Trash2 className="h-3.5 w-3.5" /></Button></li>)}</ul>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Pill tone={cfg.perplexity_configured ? "success" : undefined} testid="geo-perplexity-state">{cfg.perplexity_configured ? "Perplexity API key set" : "Perplexity API not configured"}</Pill>
            <Button size="sm" variant="outline" disabled={busy || !cfg.perplexity_configured || !cfg.prompts.length} onClick={() => run(() => sapi.post("/studio/seo/geo/perplexity/run"), "Perplexity check queued — results appear in a minute").then(refresh)} data-testid="geo-perplexity-run"><Play className="mr-1 h-3.5 w-3.5" />Run Perplexity check</Button>
          </div>
          <div className="mt-2"><Muted>{cfg.cost_note} Scheduled weekly (Monday 05:00 IST) when the key is set.</Muted></div>
        </Panel>
        <Panel className="p-4" testid="geo-manual-form">
          <H>Record a manual test</H>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Prompt"><select className={sel} value={obs.prompt_id} onChange={(e) => setObs({ ...obs, prompt_id: e.target.value })} data-testid="geo-obs-prompt"><option value="">Choose…</option>{cfg.prompts.map((p) => <option key={p.id} value={p.id}>{p.prompt}</option>)}</select></Field>
            <Field label="Platform"><select className={sel} value={obs.platform} onChange={(e) => setObs({ ...obs, platform: e.target.value })} data-testid="geo-obs-platform">{Object.entries(cfg.platforms).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <Field label="Evidence type"><select className={sel} value={obs.source} onChange={(e) => setObs({ ...obs, source: e.target.value })} data-testid="geo-obs-source"><option value="manual">Manual test by staff</option><option value="third_party">Third-party estimate</option></select></Field>
            <div className="flex items-end gap-4 text-[13px]">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={obs.mentioned} onChange={(e) => setObs({ ...obs, mentioned: e.target.checked })} data-testid="geo-obs-mentioned" />AaharNest mentioned</label>
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={obs.aaharnest_cited} onChange={(e) => setObs({ ...obs, aaharnest_cited: e.target.checked })} data-testid="geo-obs-cited" />Our site cited</label></div>
            <div className="sm:col-span-2"><Field label="Answer excerpt"><Textarea rows={3} value={obs.excerpt} onChange={(e) => setObs({ ...obs, excerpt: e.target.value })} data-testid="geo-obs-excerpt" /></Field></div>
            <Field label="Cited URLs (space separated)"><Input value={obs.cited_urls} onChange={(e) => setObs({ ...obs, cited_urls: e.target.value })} data-testid="geo-obs-urls" /></Field>
            <Field label="Evidence link (screenshot / share URL)"><Input value={obs.evidence_url} onChange={(e) => setObs({ ...obs, evidence_url: e.target.value })} data-testid="geo-obs-evidence" /></Field>
          </div>
          <Button size="sm" className={`mt-3 ${btnPrimary}`} disabled={busy || !obs.prompt_id} onClick={save} data-testid="geo-obs-save">Save observation</Button>
        </Panel>
      </div>
      <Panel className="p-4" testid="geo-recent"><H>Recent evidence</H>
        <table className="w-full text-[12.5px]"><thead><tr className="text-left text-[#6B7D72]"><th>When</th><th>Platform</th><th>Prompt</th><th>Mentioned</th><th>Evidence</th></tr></thead>
          <tbody>{(sum?.recent || []).map((r) => <tr key={r.id} className="border-t align-top"><td className="py-1">{when(r.observed_at)}</td><td>{cfg.platforms[r.platform]}<span className="block text-[11px] text-[#6B7D72]">{cfg.sources[r.source]}</span></td>
            <td className="max-w-xs">{r.prompt}</td><td>{r.mentioned ? <Pill tone="success">Yes</Pill> : <Pill>No</Pill>}{r.aaharnest_cited && <Pill tone="info">Cited</Pill>}</td>
            <td className="max-w-sm"><span className="line-clamp-3">{r.excerpt}</span>{safeExternalHref(r.evidence_url) && <a href={safeExternalHref(r.evidence_url)} target="_blank" rel="noopener noreferrer" className="text-[#1B4D3E] underline">evidence</a>}</td></tr>)}</tbody></table>
        {!sum?.recent?.length && <Muted>No observations recorded yet.</Muted>}</Panel>
    </div>
  );
}

/* ---------------- Alerts & monitoring ---------------- */
export function AlertsMonitor() {
  const qc = useQueryClient();
  const [all, setAll] = useState(false);
  const { data } = useQuery(q(`alerts?include_resolved=${all}`));
  const [busy, run] = useBusy();
  const refresh = () => qc.invalidateQueries({ queryKey: ["studio", "seo"] });
  return (
    <div className="space-y-4">
      <Panel className="p-4" testid="seo-alerts">
        <div className="flex flex-wrap items-center justify-between gap-2"><H><Bell className="mr-1 inline h-4 w-4" />Alerts</H>
          <div className="flex gap-2"><label className="flex items-center gap-1.5 text-[12.5px]"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} data-testid="alerts-include-resolved" />Show resolved</label>
            <Button size="sm" className={btnPrimary} disabled={busy} onClick={() => run(() => sapi.post("/studio/seo/monitor/run"), "Monitoring run complete").then(refresh)} data-testid="monitor-run"><RefreshCw className="mr-1 h-3.5 w-3.5" />{busy ? "Running…" : "Run checks now"}</Button></div></div>
        <Muted>{data?.schedule} New critical alerts are e-mailed to the admin address.</Muted>
        <ul className="mt-2 divide-y divide-[#E5E8E2]">{(data?.alerts || []).map((a) => <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[13px]" data-testid="seo-alert-row">
          <span><Pill tone={a.severity === "high" ? "danger" : a.severity === "medium" ? "warning" : undefined}>{a.severity}</Pill> <b>{a.kind.replace(/_/g, " ")}</b> — {a.message}
            <span className="block text-[11.5px] text-[#6B7D72]">first seen {when(a.created_at)} · last {when(a.last_seen)}{a.resolved_at ? ` · resolved ${when(a.resolved_at)}` : ""}{a.acknowledged_by ? ` · acknowledged by ${a.acknowledged_by}` : ""}</span></span>
          {!a.resolved_at && !a.acknowledged_by && <Button size="sm" variant="outline" onClick={() => run(() => sapi.post(`/studio/seo/alerts/${a.id}/ack`)).then(refresh)} data-testid={`alert-ack-${a.id}`}>Acknowledge</Button>}</li>)}</ul>
        {data && !data.alerts.length && <Muted testid="alerts-empty">No open alerts.</Muted>}
      </Panel>
      <Panel className="p-4" testid="monitor-runs"><H>Monitoring history</H>
        <table className="w-full text-[12.5px]"><thead><tr className="text-left text-[#6B7D72]"><th>When</th><th>Trigger</th><th>Audit (high/med/low)</th><th>Feed</th><th>New critical</th></tr></thead>
          <tbody>{(data?.runs || []).map((r) => <tr key={r.id} className="border-t"><td className="py-1">{when(r.started_at)}</td><td>{r.trigger}</td><td>{r.audit_counts.high}/{r.audit_counts.medium}/{r.audit_counts.low}</td><td>{r.feed.eligible} eligible · {r.feed.excluded} excluded</td><td>{r.new_high_alerts}</td></tr>)}</tbody></table>
        {!data?.runs?.length && <Muted>No monitoring runs yet.</Muted>}</Panel>
    </div>
  );
}

/* ---------------- Sync log ---------------- */
export function SyncLog() {
  const qc = useQueryClient();
  const { data } = useQuery(q("sync/log"));
  const [busy, run] = useBusy();
  return (
    <div className="space-y-4">
      <Panel className="p-4" testid="seo-sync">
        <div className="flex flex-wrap items-center justify-between gap-2"><H>Catalogue → SEO &amp; Merchant sync</H>
          <Button size="sm" className={btnPrimary} disabled={busy} onClick={() => run(async () => { const r = (await sapi.post("/studio/seo/sync/run")).data; toast.success(r.status === "queued" ? "A sync is already running — queued" : r.change_count ? `Synced ${r.change_count} change(s)` : "No catalogue changes since the last sync"); }).then(() => qc.invalidateQueries({ queryKey: ["studio", "seo"] }))} data-testid="sync-run"><RefreshCw className="mr-1 h-3.5 w-3.5" />Sync now</Button></div>
        <Muted>Runs automatically a few seconds after any product, price, stock, publish/unpublish, article or recipe change in the Studio, plus every 30 minutes. <b data-testid="sync-indexed">{data?.indexed ?? "—"}</b> products are indexable.</Muted>
        <table className="mt-3 w-full text-[12.5px]"><thead><tr className="text-left text-[#6B7D72]"><th>When</th><th>Trigger</th><th>Changes</th><th>Merchant</th></tr></thead>
          <tbody>{(data?.log || []).map((r) => <tr key={r.id} className="border-t align-top" data-testid="sync-log-row"><td className="py-1">{when(r.started_at)}</td><td className="st-mono max-w-[200px] truncate">{r.reason}</td>
            <td>{r.initial ? `Initial index (${r.change_count})` : r.changes.slice(0, 6).map((c) => `${c.change}: ${c.name}`).join(", ") + (r.change_count > 6 ? ` +${r.change_count - 6}` : "")}</td>
            <td>{r.merchant.status}{r.merchant.reason ? <span className="block text-[11px] text-[#6B7D72]">{r.merchant.reason}</span> : null}{r.merchant.failed?.length ? <span className="block text-[11px] text-[#B91C1C]">{r.merchant.failed.join("; ")}</span> : null}</td></tr>)}</tbody></table>
      </Panel>
      <Panel className="p-4" testid="seo-product-health"><H>Products needing attention ({data?.products_with_issues?.length || 0})</H>
        <ul className="max-h-80 space-y-1 overflow-y-auto text-[12.5px]">{(data?.products_with_issues || []).map((h) => <li key={h.slug}><b>{h.name}</b>: {h.issues.map((i) => i.message).join(" · ")}</li>)}</ul></Panel>
    </div>
  );
}

/* ---------------- Reviewed translations ---------------- */
const LANG_NAME = { hi: "Hindi", or: "Odia", bn: "Bengali", gu: "Gujarati", ta: "Tamil", te: "Telugu" };
export function Translations() {
  const qc = useQueryClient();
  const { data } = useQuery(q("translations"));
  const [edit, setEdit] = useState(null);
  const [filter, setFilter] = useState("");
  const [busy, run] = useBusy();
  if (!data) return <Muted>Loading…</Muted>;
  const save = () => run(() => sapi.put(`/studio/seo/translations/${edit.slug}/${edit.lang}`, edit.form), edit.form.reviewed ? "Reviewed translation published" : "Saved as unreviewed draft (not published)")
    .then((r) => r && (setEdit(null), qc.invalidateQueries({ queryKey: ["studio", "seo", "translations"] })));
  const rows = data.products.filter((p) => p.name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <Panel className="p-4" testid="seo-translations">
      <H>Reviewed product translations &amp; hreflang</H>
      <Muted>{data.policy}</Muted>
      <Input className="my-3 max-w-xs" placeholder="Search products" value={filter} onChange={(e) => setFilter(e.target.value)} data-testid="tr-search" />
      <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-[12.5px]"><thead><tr className="text-left text-[#6B7D72]"><th>Product</th>{data.langs.map((l) => <th key={l}>{LANG_NAME[l]}</th>)}</tr></thead>
        <tbody>{rows.map((p) => <tr key={p.slug} className="border-t"><td className="py-1">{p.name}<span className="block text-[11px] text-[#6B7D72]">{p.pack_size} · {p.slug}</span></td>{data.langs.map((l) => { const t = p.langs[l];
          return <td key={l}><button className="text-left" onClick={() => setEdit({ slug: p.slug, name: p.name, lang: l, form: { name: t?.name || "", description: t?.description || "", reviewed: !!t?.reviewed } })} data-testid={`tr-${p.slug}-${l}`}>
            {t ? <Pill tone={t.reviewed ? "success" : "warning"}>{t.reviewed ? "Live" : "Draft"}</Pill> : <span className="text-[#9AA89F]">+ add</span>}</button></td>; })}</tr>)}</tbody></table></div>
      {edit && <div className="mt-3 rounded-lg bg-[#F8F5EC] p-3" data-testid="tr-editor">
        <p className="mb-2 text-[13px] font-semibold">{edit.name} — {LANG_NAME[edit.lang]}</p>
        <Field label="Translated product name"><Input value={edit.form.name} onChange={(e) => setEdit({ ...edit, form: { ...edit.form, name: e.target.value } })} data-testid="tr-name" /></Field>
        <div className="mt-2"><Field label="Translated description"><Textarea rows={4} value={edit.form.description} onChange={(e) => setEdit({ ...edit, form: { ...edit.form, description: e.target.value } })} data-testid="tr-description" /></Field></div>
        <label className="mt-2 flex items-center gap-2 text-[12.5px]"><input type="checkbox" checked={edit.form.reviewed} onChange={(e) => setEdit({ ...edit, form: { ...edit.form, reviewed: e.target.checked } })} data-testid="tr-reviewed" /><ShieldCheck className="h-3.5 w-3.5" />A fluent reviewer checked this translation — publish it (adds the language to hreflang and the sitemap)</label>
        <div className="mt-2 flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
          <Button size="sm" className={btnPrimary} disabled={busy || edit.form.name.length < 2 || edit.form.description.length < 20} onClick={save} data-testid="tr-save">Save</Button></div>
      </div>}
    </Panel>
  );
}

/* ---------------- Performance history ---------------- */
export function Performance({ integ }) {
  const { data: hist } = useQuery(q("gsc/history"));
  const [ga, setGa] = useState(null);
  const [md, setMd] = useState(null);
  const [busy, run] = useBusy();
  const st = (k) => integ?.services?.find((s) => s.service === k)?.state;
  const rows = hist?.rows || [];
  const max = Math.max(1, ...rows.map((r) => r.clicks));
  const sum = (k) => rows.slice(-28).reduce((a, r) => a + r[k], 0);
  return (
    <div className="space-y-4">
      <Panel className="p-4" testid="perf-gsc-history"><H>Organic search history (Search Console)</H>
        {rows.length ? <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[["Clicks (28d)", sum("clicks")], ["Impressions (28d)", sum("impressions")],
            ["CTR (28d)", `${((sum("clicks") / Math.max(1, sum("impressions"))) * 100).toFixed(2)}%`], ["Days stored", rows.length]].map(([l, v]) => <div key={l} className="rounded-lg bg-[#F1F4EF] p-3"><p className="text-[11px] uppercase text-[#6B7D72]">{l}</p><p className="text-xl font-bold">{v}</p></div>)}</div>
          <div className="mt-3 flex h-28 items-end gap-[2px]" data-testid="perf-gsc-bars">{rows.slice(-90).map((r) => <div key={r.date} title={`${r.date}: ${r.clicks} clicks, ${r.impressions} impressions`} className="flex-1 rounded-t bg-[#1B4D3E]" style={{ height: `${(r.clicks / max) * 100}%`, minHeight: 2 }} />)}</div>
        </> : <Muted testid="perf-gsc-empty">No stored history. Connect Search Console — the daily monitor then stores clicks, impressions, CTR and position per day.</Muted>}
        <div className="mt-2"><Muted>{hist?.note}</Muted></div></Panel>
      <Panel className="p-4" testid="perf-ga4"><div className="flex items-center justify-between"><H>Organic conversions (GA4)</H>
        <Button size="sm" variant="outline" disabled={busy || st("ga4") !== "connected"} onClick={() => run(async () => setGa((await sapi.post("/studio/seo/ga4/organic", { days: 28 })).data))} data-testid="perf-ga4-load">Load last 28 days</Button></div>
        {ga ? <table className="w-full text-[12.5px]"><thead><tr className="text-left text-[#6B7D72]"><th>Channel</th><th>Sessions</th><th>Engaged</th><th>Key events</th><th>Purchases</th><th>Revenue (₹)</th></tr></thead>
          <tbody>{ga.rows.map((r) => <tr key={r.channel} className={`border-t ${r.channel === "Organic Search" ? "font-semibold" : ""}`}><td className="py-1">{r.channel}</td><td>{r.sessions}</td><td>{r.engagedSessions}</td><td>{r.keyEvents}</td><td>{r.ecommercePurchases}</td><td>{r.purchaseRevenue.toLocaleString("en-IN")}</td></tr>)}</tbody></table>
          : <Muted>{st("ga4") === "connected" ? "Press Load to query the GA4 Data API." : "Available once GA4 reporting access is verified (Integrations)."}</Muted>}</Panel>
      <Panel className="p-4" testid="perf-merchant"><div className="flex items-center justify-between"><H>Merchant Center diagnostics</H>
        <Button size="sm" variant="outline" disabled={busy || st("merchant") !== "connected"} onClick={() => run(async () => setMd((await sapi.get("/studio/seo/merchant/diagnostics")).data))} data-testid="perf-merchant-load">Load from Merchant API</Button></div>
        {md ? <><p className="text-[13px]">{md.products} products in Merchant Center · {Object.entries(md.statuses).map(([k, v]) => `${v} ${k.replace("Countries", "")}`).join(" · ") || "no destination status yet"}</p>
          <ul className="mt-2 text-[12.5px]">{md.issues.map((i) => <li key={i.issue}>• <b>{i.issue}</b> ({i.severity}) — {i.count} items, e.g. {i.examples.join(", ")}</li>)}</ul></>
          : <Muted>{st("merchant") === "connected" ? "Press Load for approval status and item issues." : "Available once Merchant Center access is verified (Integrations)."}</Muted>}</Panel>
    </div>
  );
}
