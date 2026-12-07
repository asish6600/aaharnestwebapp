import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Upload, Eye, Pencil, Trash2, Archive, Globe, PauseCircle, ArrowUp, ArrowDown, Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { sapi, apiError, API } from "@/studio/api";
import { NEW_BANNER, toForm, toBody, BannerEditorDialog, BannerPreviewDialog } from "@/studio/pages/FestivalBannerEditor";
import { FESTIVAL_META } from "@/lib/festivalMeta";
import { PageHeader, Panel, Toolbar, SearchBox, FilterPills, DataTable, Pill, Field, EmptyState, ConfirmDialog, when, useDebounced, btnPrimary } from "@/studio/ui";

const useInv = () => { const qc = useQueryClient(); return (k) => qc.invalidateQueries({ queryKey: ["studio", k] }); };

/* ---------------- Homepage & Banners (campaigns) ---------------- */
const bannerState = (c) => {
  if (c.status === "archived") return ["Archived", "neutral"];
  if (c.is_live) return ["Live now", "success"];
  if (c.status === "paused") return ["Paused", "neutral"];
  if (c.status !== "active") return ["Draft", undefined];
  if (c.end_at && new Date(c.end_at) < new Date()) return ["Ended", undefined];
  return ["Scheduled", "warning"];
};

export function Banners() {
  const inv = useInv();
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(null);
  const [del, setDel] = useState(null);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "campaigns"], queryFn: () => sapi.get("/admin/campaigns").then((r) => r.data.campaigns) });
  const rows = (data || []).slice().sort((a, b) => (b.is_live - a.is_live) || ((a.status === "archived") - (b.status === "archived")) || ((b.priority || 0) - (a.priority || 0)));

  const save = async (publish) => {
    setSaving(true);
    try {
      const body = toBody(form, publish);
      if (form._new) await sapi.post("/admin/campaigns", body);
      else await sapi.put(`/admin/campaigns/${form.campaign_slug}`, body);
      toast.success(publish ? "Campaign saved & published" : "Campaign saved");
      setForm(null);
      inv("campaigns");
    } catch (e) { toast.error(apiError(e)); } finally { setSaving(false); }
  };

  const quickStatus = async (c, action, label) => {
    try {
      await sapi.post(`/admin/campaigns/${c.campaign_slug}/${action}`);
      toast.success(`Campaign ${label}`);
      inv("campaigns");
    } catch (e) { toast.error(apiError(e)); }
  };

  const remove = async () => {
    try {
      await sapi.delete(`/admin/campaigns/${del.campaign_slug}`);
      toast.success("Campaign deleted");
      setDel(null);
      inv("campaigns");
    } catch (e) { toast.error(apiError(e)); }
  };

  return (
    <>
      <PageHeader overline="Content" title="Homepage & Banners" desc="Create, edit, schedule (Asia/Kolkata), preview, publish or archive homepage & festival campaigns."
        actions={<Button className={btnPrimary} onClick={() => setForm({ ...NEW_BANNER })} data-testid="banner-create-button"><Plus className="mr-1.5 h-4 w-4" />New banner</Button>} />
      <Panel>
        <DataTable rowKey="campaign_slug" loading={isLoading} error={error && apiError(error)} rows={rows} empty="No campaigns" testid="banners-table" columns={[
          { key: "campaign_name", label: "Campaign", render: (c) => <div><div className="font-semibold">{c.campaign_name}</div><div className="st-mono text-[11.5px] text-[#6B7D72]">{c.campaign_slug}</div></div> },
          { key: "festival", label: "Festival", render: (c) => (c.festival ? <span data-testid={`banner-festival-${c.campaign_slug}`}>{FESTIVAL_META[c.festival]?.emoji} {FESTIVAL_META[c.festival]?.label}</span> : <span className="text-[#6B7D72]">—</span>) },
          { key: "priority", label: "Priority", render: (c) => c.priority ?? 0 },
          { key: "discount", label: "Discount", render: (c) => (c.discount_value ? `${c.discount_value}${c.discount_type === "percentage" ? "%" : "₹"}` : "—") },
          { key: "window", label: "Runs (IST)", render: (c) => <span className="text-[12px]">{c.start_at ? when(c.start_at).split(",")[0] : "—"} → {c.end_at ? when(c.end_at).split(",")[0] : "—"}</span> },
          { key: "status", label: "Status", render: (c) => { const [l, tone] = bannerState(c); return <Pill tone={tone} testid={`banner-state-${c.campaign_slug}`}>{l}</Pill>; } },
          { key: "a", label: "", render: (c) => <div className="flex justify-end gap-1">
            <Button size="sm" variant="ghost" title="Preview" onClick={() => setPreview(c)} data-testid={`banner-preview-${c.campaign_slug}`}><Eye className="h-4 w-4" /></Button>
            <Button size="sm" variant="ghost" title="Edit" onClick={() => setForm(toForm(c))} data-testid={`banner-edit-${c.campaign_slug}`}><Pencil className="h-4 w-4" /></Button>
            {c.status !== "archived" && (
              <Button size="sm" variant="ghost" title={c.status === "active" ? "Unpublish" : "Publish"} onClick={() => quickStatus(c, c.status === "active" ? "unpublish" : "publish", c.status === "active" ? "unpublished" : "published")} data-testid={`banner-toggle-${c.campaign_slug}`}>
                {c.status === "active" ? <PauseCircle className="h-4 w-4 text-[#B45309]" /> : <Globe className="h-4 w-4 text-[#15803D]" />}
              </Button>
            )}
            {c.status !== "archived" && (
              <Button size="sm" variant="ghost" title="Archive" onClick={() => quickStatus(c, "archive", "archived")} data-testid={`banner-archive-${c.campaign_slug}`}><Archive className="h-4 w-4 text-[#526359]" /></Button>
            )}
            <Button size="sm" variant="ghost" title="Delete" onClick={() => setDel(c)} data-testid={`banner-delete-${c.campaign_slug}`}><Trash2 className="h-4 w-4 text-[#B91C1C]" /></Button>
          </div> },
        ]} />
      </Panel>
      <BannerEditorDialog form={form} setForm={setForm} onSave={save} saving={saving} />
      <BannerPreviewDialog campaign={preview} onClose={() => setPreview(null)} />
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} destructive title={`Delete "${del?.campaign_name}"?`} description="Linked products will be unlinked from this campaign. Active live campaigns must be unpublished or archived first." confirmLabel="Delete" onConfirm={remove} testid="banner-delete-dialog" />
    </>
  );
}

/* ---------------- Recipes & Articles ---------------- */
const RECIPE_CATS = ["Breakfast", "Lunch", "Dinner", "Snacks"];
const ARTICLE_CATS = ["Wellness", "Nutrition", "Breakfast", "Weight Loss", "Heritage"];

function pieceSectionsFromBody(body) {
  const out = [];
  let para = [];
  const flush = () => { if (para.length) { out.push({ type: "p", text: para.join(" ").trim() }); para = []; } };
  for (const line of String(body || "").split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith("## ")) { flush(); out.push({ type: "h", text: t.slice(3).trim() }); }
    else if (t.startsWith("- ")) {
      flush();
      if (out.length && out[out.length - 1].type === "ul") out[out.length - 1].items.push(t.slice(2).trim());
      else out.push({ type: "ul", items: [t.slice(2).trim()] });
    } else if (!t) flush();
    else para.push(t);
  }
  flush();
  return out;
}

function PiecePreview({ kind, form }) {
  const sections = form.body ? pieceSectionsFromBody(form.body) : (form.sections || []);
  const ingredients = typeof form._ingText === "string" ? form._ingText.split("\n").map((s) => s.trim()).filter(Boolean) : (form.ingredients || []);
  const steps = typeof form._stepsText === "string" ? form._stepsText.split("\n").map((s) => s.trim()).filter(Boolean) : (form.steps || []);
  return (
    <div className="space-y-4 rounded-xl border border-[#E5EBE6] bg-[#FAFBF9] p-5 text-[13.5px]" data-testid="piece-preview-pane">
      <div className="flex flex-wrap items-center gap-2">
        <Pill>{form.status || "DRAFT"}</Pill>
        <span className="text-[11px] font-bold uppercase tracking-widest text-[#B45309]">{form.category || (kind === "recipes" ? "Breakfast" : "Wellness")}</span>
        {kind === "recipes" && (form.prep || form.cook || form.total) && (
          <span className="ml-auto text-[12px] text-[#526359]">
            {[form.prep && `Prep ${form.prep}`, form.cook && `Cook ${form.cook}`, form.total && `Total ${form.total}`].filter(Boolean).join(" · ")}
          </span>
        )}
      </div>
      <h2 className="st-serif text-[24px] font-semibold text-[#121E17]">{form.title || "Untitled preview"}</h2>
      {form.image && <img src={form.image} alt={form.imageAlt || form.title} className="h-44 w-full rounded-xl object-cover" />}
      {form.summary && <p className="text-[#36493E]">{form.summary}</p>}
      {kind === "recipes" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <h4 className="st-overline mb-1.5">Ingredients ({ingredients.length})</h4>
            <ul className="list-disc space-y-1 pl-4 text-[13px]">{ingredients.map((x, i) => <li key={i}>{x}</li>)}</ul>
          </div>
          <div>
            <h4 className="st-overline mb-1.5">Steps ({steps.length})</h4>
            <ol className="list-decimal space-y-1 pl-4 text-[13px]">{steps.map((x, i) => <li key={i}>{x}</li>)}</ol>
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          {sections.map((b, i) => {
            if (b.type === "h") return <h3 key={i} className="st-serif pt-2 text-[17px] font-semibold text-[#1B4D3E]">{b.text}</h3>;
            if (b.type === "ul") return <ul key={i} className="list-disc space-y-1 pl-5">{(b.items || []).map((it, j) => <li key={j}>{it}</li>)}</ul>;
            return <p key={i} className="leading-relaxed text-[#22352B]">{b.text}</p>;
          })}
          {(form.seo_title || form.seo_description) && (
            <div className="rounded-lg border border-[#DCE5DE] bg-white p-3 text-[12px]">
              <div className="st-overline mb-1">SEO snippet</div>
              <div className="font-semibold text-[#1B4D3E]">{form.seo_title || form.title}</div>
              <div className="text-[#526359]">{form.seo_description || form.summary}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const emptyPiece = (kind) => ({
  _new: true, title: "", slug: "", category: kind === "recipes" ? "Breakfast" : "Wellness", status: "DRAFT",
  summary: "", image: "", imageAlt: "", minutes: "", prep: "", cook: "", total: "", servings: "", difficulty: "Easy",
  notes: "", body: "", seo_title: "", seo_description: "", _ingText: "", _stepsText: "",
});

const toPieceForm = (r) => ({
  ...r, _new: false,
  _ingText: Array.isArray(r.ingredients) ? r.ingredients.join("\n") : "",
  _stepsText: Array.isArray(r.steps) ? r.steps.join("\n") : "",
  body: r.body || "", seo_title: r.seo_title || "", seo_description: r.seo_description || "",
  prep: r.prep || "", cook: r.cook || "", total: r.total || "", servings: r.servings || "", difficulty: r.difficulty || "Easy", notes: r.notes || "",
});

export function Recipes() {
  const inv = useInv();
  const [kind, setKind] = useState("recipes");
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [form, setForm] = useState(null);
  const [previewMode, setPreviewMode] = useState(false);
  const [previewItem, setPreviewItem] = useState(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);
  const dq = useDebounced(q);

  const { data, isLoading, error } = useQuery({
    queryKey: ["studio", "content", kind, dq, statusFilter],
    queryFn: () => sapi.get(`/studio/content/${kind}`, { params: { q: dq || undefined, status: statusFilter || undefined } }).then((r) => r.data.items),
  });

  const uploadImg = async (file) => {
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    setUploading(true);
    try {
      const { data: d } = await sapi.post("/admin/upload-image", fd);
      setForm((f) => ({ ...f, image: d.url }));
      toast.success("Image uploaded");
    } catch (e) { toast.error(apiError(e)); } finally { setUploading(false); }
  };

  const save = async (overrideStatus) => {
    setSaving(true);
    try {
      const { _new, _ingText, _stepsText, ...rest } = form;
      const payload = {
        ...rest,
        status: overrideStatus || form.status || "DRAFT",
        minutes: form.minutes === "" ? undefined : Number(form.minutes),
        ...(kind === "recipes" ? {
          ingredients: String(_ingText || "").split("\n").map((s) => s.trim()).filter(Boolean),
          steps: String(_stepsText || "").split("\n").map((s) => s.trim()).filter(Boolean),
        } : {}),
      };
      if (_new) await sapi.post(`/studio/content/${kind}`, payload);
      else await sapi.put(`/studio/content/${kind}/${form.slug}`, payload);
      toast.success(`${kind === "recipes" ? "Recipe" : "Article"} saved`);
      setForm(null);
      setPreviewMode(false);
      inv("content");
    } catch (e) { toast.error(apiError(e)); } finally { setSaving(false); }
  };

  const togglePub = async (row) => {
    const act = row.status === "PUBLISHED" ? "unpublish" : "publish";
    try {
      await sapi.post(`/studio/content/${kind}/${row.slug}/${act}`);
      toast.success(act === "publish" ? "Published to storefront" : "Moved to draft");
      inv("content");
    } catch (e) { toast.error(apiError(e)); }
  };

  return (
    <>
      <PageHeader overline="Content" title="Recipes & Articles" desc="Author and publish Odia recipes and wellness journal articles with ingredients, cook times, structured sections, and SEO metadata."
        actions={<Button className={btnPrimary} onClick={() => { setPreviewMode(false); setForm(emptyPiece(kind)); }} data-testid="piece-create-button"><Plus className="mr-1.5 h-4 w-4" />New {kind === "recipes" ? "recipe" : "article"}</Button>} />
      <div className="mb-4 flex gap-2">
        {[["recipes", "Recipes"], ["articles", "Articles"]].map(([k, label]) => (
          <button key={k} type="button" onClick={() => setKind(k)} data-testid={`content-tab-${k}`}
            className={`rounded-full px-4 py-1.5 text-[13px] font-semibold ${kind === k ? "bg-[#1B4D3E] text-white" : "bg-white text-[#36493E] ring-1 ring-[#DCE5DE]"}`}>{label}</button>
        ))}
      </div>
      <Panel>
        <Toolbar>
          <SearchBox value={q} onChange={setQ} placeholder={`Search ${kind}…`} testid="piece-search-input" />
          <FilterPills value={statusFilter} onChange={setStatusFilter} options={[["", "All"], ["PUBLISHED", "Published"], ["DRAFT", "Draft"]]} testid="piece-status-filter" />
        </Toolbar>
        <DataTable rowKey="slug" loading={isLoading} error={error && apiError(error)} rows={data} empty={`No ${kind} yet`} testid="pieces-table" columns={[
          { key: "title", label: "Title", render: (r) => <div className="flex items-center gap-3">
            {r.image ? <img src={r.image} alt="" className="h-9 w-12 shrink-0 rounded object-cover" /> : null}
            <div><div className="font-semibold">{r.title}</div><div className="st-mono text-[11.5px] text-[#6B7D72]">{r.slug}</div></div>
          </div> },
          { key: "category", label: "Category" },
          { key: "meta", label: kind === "recipes" ? "Prep / Cook" : "Read time", render: (r) => kind === "recipes" ? (r.total || [r.prep, r.cook].filter(Boolean).join(" / ") || (r.minutes ? `${r.minutes} min` : "—")) : (r.minutes ? `${r.minutes} min` : "—") },
          { key: "status", label: "Status", render: (r) => <Pill testid={`piece-status-${r.slug}`}>{r.status}</Pill> },
          { key: "updated_at", label: "Updated", render: (r) => when(r.updated_at || r.created_at) },
          { key: "a", label: "", render: (r) => <div className="flex justify-end gap-1">
            <Button size="sm" variant="ghost" title="Preview" onClick={() => setPreviewItem(toPieceForm(r))} data-testid={`piece-preview-${r.slug}`}><Eye className="h-4 w-4" /></Button>
            <Button size="sm" variant="ghost" title="Edit" onClick={() => { setPreviewMode(false); setForm(toPieceForm(r)); }} data-testid={`piece-edit-${r.slug}`}><Pencil className="h-4 w-4" /></Button>
            <Button size="sm" variant="ghost" title={r.status === "PUBLISHED" ? "Unpublish" : "Publish"} onClick={() => togglePub(r)} data-testid={`piece-toggle-${r.slug}`}>
              {r.status === "PUBLISHED" ? <PauseCircle className="h-4 w-4 text-[#B45309]" /> : <Globe className="h-4 w-4 text-[#15803D]" />}
            </Button>
          </div> },
        ]} />
      </Panel>

      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="studio-root max-h-[92vh] max-w-3xl overflow-y-auto" data-testid="piece-dialog">
          <DialogHeader>
            <div className="flex items-center justify-between pr-6">
              <DialogTitle className="st-serif">{form?._new ? `New ${kind === "recipes" ? "recipe" : "article"}` : `Edit · ${form?.title}`}</DialogTitle>
              <Button type="button" size="sm" variant="outline" onClick={() => setPreviewMode((p) => !p)} data-testid="piece-preview-toggle">
                <Eye className="mr-1 h-3.5 w-3.5" />{previewMode ? "Back to editor" : "Preview"}
              </Button>
            </div>
          </DialogHeader>
          {form && (previewMode ? <PiecePreview kind={kind} form={form} /> : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2"><Field label="Title"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} data-testid="piece-title-input" /></Field></div>
              <Field label="Slug (optional)"><Input value={form.slug} disabled={!form._new} onChange={(e) => setForm({ ...form, slug: e.target.value })} className="st-mono" data-testid="piece-slug-input" /></Field>
              <Field label="Category">
                <Select value={form.category} onValueChange={(v) => setForm({ ...form, category: v })}>
                  <SelectTrigger data-testid="piece-category-select"><SelectValue /></SelectTrigger>
                  <SelectContent>{(kind === "recipes" ? RECIPE_CATS : ARTICLE_CATS).map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <div className="sm:col-span-2"><Field label="Summary"><Textarea rows={2} value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} data-testid="piece-summary-input" /></Field></div>
              <div className="sm:col-span-2">
                <Field label="Featured image URL">
                  <div className="flex gap-2">
                    <Input value={form.image} onChange={(e) => setForm({ ...form, image: e.target.value })} placeholder="/images/dish-dalma.webp" data-testid="piece-image-input" />
                    <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; uploadImg(f); }} />
                    <Button type="button" variant="outline" disabled={uploading} onClick={() => fileRef.current?.click()} data-testid="piece-image-upload"><Upload className="mr-1 h-4 w-4" />{uploading ? "…" : "Upload"}</Button>
                  </div>
                </Field>
              </div>
              {kind === "recipes" ? (
                <>
                  <Field label="Prep time"><Input value={form.prep} onChange={(e) => setForm({ ...form, prep: e.target.value })} placeholder="e.g. 15 min" data-testid="piece-prep-input" /></Field>
                  <Field label="Cook time"><Input value={form.cook} onChange={(e) => setForm({ ...form, cook: e.target.value })} placeholder="e.g. 20 min" data-testid="piece-cook-input" /></Field>
                  <Field label="Total minutes"><Input type="number" min={0} value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })} data-testid="piece-minutes-input" /></Field>
                  <Field label="Servings"><Input value={form.servings} onChange={(e) => setForm({ ...form, servings: e.target.value })} placeholder="4" data-testid="piece-servings-input" /></Field>
                  <div className="sm:col-span-2"><Field label="Ingredients (one per line)"><Textarea rows={5} value={form._ingText} onChange={(e) => setForm({ ...form, _ingText: e.target.value })} data-testid="piece-ingredients-input" /></Field></div>
                  <div className="sm:col-span-2"><Field label="Preparation steps (one per line)"><Textarea rows={5} value={form._stepsText} onChange={(e) => setForm({ ...form, _stepsText: e.target.value })} data-testid="piece-steps-input" /></Field></div>
                  <div className="sm:col-span-2"><Field label="Chef's notes"><Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field></div>
                </>
              ) : (
                <>
                  <Field label="Read time (minutes)"><Input type="number" min={1} value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })} data-testid="piece-minutes-input" /></Field>
                  <Field label="Status">
                    <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v })}>
                      <SelectTrigger data-testid="piece-status-select"><SelectValue /></SelectTrigger>
                      <SelectContent><SelectItem value="DRAFT">Draft</SelectItem><SelectItem value="PUBLISHED">Published</SelectItem></SelectContent>
                    </Select>
                  </Field>
                  <div className="sm:col-span-2"><Field label="Article body (use ## Heading and - bullet items)"><Textarea rows={8} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} data-testid="piece-body-input" /></Field></div>
                  <Field label="SEO Title"><Input value={form.seo_title} onChange={(e) => setForm({ ...form, seo_title: e.target.value })} placeholder="Optional search title" data-testid="piece-seo-title-input" /></Field>
                  <Field label="SEO Meta Description"><Input value={form.seo_description} onChange={(e) => setForm({ ...form, seo_description: e.target.value })} placeholder="Optional search description" data-testid="piece-seo-desc-input" /></Field>
                </>
              )}
            </div>
          ))}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button variant="outline" disabled={saving} onClick={() => save("DRAFT")} data-testid="piece-save-draft">Save draft</Button>
            <Button className={btnPrimary} disabled={saving} onClick={() => save("PUBLISHED")} data-testid="piece-publish-btn">Publish</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!previewItem} onOpenChange={(o) => !o && setPreviewItem(null)}>
        <DialogContent className="studio-root max-h-[88vh] max-w-2xl overflow-y-auto" data-testid="piece-preview-dialog">
          <DialogHeader><DialogTitle className="st-serif">Preview · {previewItem?.title}</DialogTitle></DialogHeader>
          {previewItem && <PiecePreview kind={kind} form={previewItem} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ---------------- FAQs ---------------- */
const FAQ_GROUPS = ["Ordering & delivery", "Payments & refunds", "Quality & sourcing", "More questions"];

export function Faqs() {
  const inv = useInv();
  const [form, setForm] = useState(null);
  const [del, setDel] = useState(null);
  const [saving, setSaving] = useState(false);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "faqs"], queryFn: () => sapi.get("/studio/faqs").then((r) => r.data.items) });
  const rows = data || [];

  const save = async (overrideStatus) => {
    setSaving(true);
    try {
      const payload = { ...form, status: overrideStatus || form.status || "DRAFT", order: Number(form.order || 0) };
      if (form._new) await sapi.post("/studio/faqs", payload);
      else await sapi.put(`/studio/faqs/${form.id}`, payload);
      toast.success("FAQ saved");
      setForm(null);
      inv("faqs");
    } catch (e) { toast.error(apiError(e)); } finally { setSaving(false); }
  };

  const move = async (idx, dir) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= rows.length) return;
    const ids = rows.map((r) => r.id);
    [ids[idx], ids[nextIdx]] = [ids[nextIdx], ids[idx]];
    try {
      await sapi.put("/studio/faqs/reorder", { ids });
      inv("faqs");
    } catch (e) { toast.error(apiError(e)); }
  };

  const remove = async () => {
    try {
      await sapi.delete(`/studio/faqs/${del.id}`);
      toast.success("FAQ removed");
      setDel(null);
      inv("faqs");
    } catch (e) { toast.error(apiError(e)); }
  };

  return (
    <>
      <PageHeader overline="Content" title="FAQs" desc="Create, reorder, group, publish or draft custom FAQs appended to the storefront Help Centre."
        actions={<Button className={btnPrimary} onClick={() => setForm({ _new: true, question: "", answer: "", group: "More questions", order: rows.length + 1, status: "DRAFT" })} data-testid="faq-create-button"><Plus className="mr-1.5 h-4 w-4" />New FAQ</Button>} />
      <Panel>
        <DataTable loading={isLoading} error={error && apiError(error)} rows={rows} empty="No custom FAQs yet" emptyHint="The storefront still shows its built-in FAQ set." testid="faqs-table" columns={[
          { key: "order", label: "#", render: (f, i) => <div className="flex items-center gap-0.5">
            <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} data-testid={`faq-up-${f.id}`}><ArrowUp className="h-3.5 w-3.5" /></Button>
            <Button size="sm" variant="ghost" disabled={i === rows.length - 1} onClick={() => move(i, 1)} data-testid={`faq-down-${f.id}`}><ArrowDown className="h-3.5 w-3.5" /></Button>
          </div> },
          { key: "question", label: "Question", render: (f) => <div><div className="font-semibold">{f.question}</div><div className="line-clamp-1 text-[12px] text-[#6B7D72]">{f.answer}</div></div> },
          { key: "group", label: "Group" },
          { key: "status", label: "Status", render: (f) => <Pill testid={`faq-status-${f.id}`}>{f.status}</Pill> },
          { key: "updated_at", label: "Updated", render: (f) => when(f.updated_at) },
          { key: "a", label: "", render: (f) => <div className="flex justify-end gap-1">
            <Button size="sm" variant="ghost" onClick={() => setForm({ ...f, _new: false })} data-testid={`faq-edit-${f.id}`}><Pencil className="h-4 w-4" /></Button>
            <Button size="sm" variant="ghost" onClick={() => setDel(f)} data-testid={`faq-delete-${f.id}`}><Trash2 className="h-4 w-4 text-[#B91C1C]" /></Button>
          </div> },
        ]} />
      </Panel>
      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="studio-root max-w-xl" data-testid="faq-dialog">
          <DialogHeader><DialogTitle className="st-serif">{form?._new ? "New FAQ" : "Edit FAQ"}</DialogTitle></DialogHeader>
          {form && (
            <div className="space-y-3">
              <Field label="Question"><Input value={form.question} onChange={(e) => setForm({ ...form, question: e.target.value })} data-testid="faq-question-input" /></Field>
              <Field label="Answer"><Textarea rows={4} value={form.answer} onChange={(e) => setForm({ ...form, answer: e.target.value })} data-testid="faq-answer-input" /></Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Group"><Input list="faq-group-list" value={form.group} onChange={(e) => setForm({ ...form, group: e.target.value })} data-testid="faq-group-input" />
                  <datalist id="faq-group-list">{FAQ_GROUPS.map((g) => <option key={g} value={g} />)}</datalist>
                </Field>
                <Field label="Display order"><Input type="number" min={0} value={form.order} onChange={(e) => setForm({ ...form, order: e.target.value })} /></Field>
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
            <Button variant="outline" disabled={saving} onClick={() => save("DRAFT")} data-testid="faq-save-draft">Save draft</Button>
            <Button className={btnPrimary} disabled={saving} onClick={() => save("PUBLISHED")} data-testid="faq-publish-btn">Save & publish</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} destructive title="Remove this FAQ?" description="It disappears from the storefront Help Centre. This is audit-logged." confirmLabel="Remove" onConfirm={remove} testid="faq-delete-dialog" />
    </>
  );
}

/* ---------------- Legal pages ---------------- */
const LEGAL_LABEL = { privacy: "Privacy Policy", terms: "Terms of Use", shipping: "Shipping Policy", returns: "Return & Refund Policy", cancellation: "Cancellation Policy", disclaimer: "Disclaimer" };

export function Legal() {
  const inv = useInv();
  const [slug, setSlug] = useState(null);
  const [form, setForm] = useState(null);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unpubConfirm, setUnpubConfirm] = useState(false);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "legal"], queryFn: () => sapi.get("/studio/legal").then((r) => r.data.items) });
  const { data: pageDetail } = useQuery({ queryKey: ["studio", "legal", slug], enabled: !!slug, queryFn: () => sapi.get(`/studio/legal/${slug}`).then((r) => r.data.page) });

  const openEditor = async (s) => {
    setSlug(s);
    setPreview(false);
    try {
      const { data: d } = await sapi.get(`/studio/legal/${s}`);
      const p = d.page || {};
      const src = p.draft || p.published || { title: LEGAL_LABEL[s] || s, intro: "", sections: [{ heading: "", body: "" }] };
      setForm({ title: src.title || LEGAL_LABEL[s] || s, intro: src.intro || "", sections: src.sections?.length ? src.sections : [{ heading: "", body: "" }] });
    } catch (e) { toast.error(apiError(e)); }
  };

  const saveDraft = async () => {
    setBusy(true);
    try {
      await sapi.put(`/studio/legal/${slug}/draft`, form);
      toast.success("Policy draft saved");
      inv("legal");
    } catch (e) { toast.error(apiError(e)); } finally { setBusy(false); }
  };

  const publish = async () => {
    setBusy(true);
    try {
      await sapi.put(`/studio/legal/${slug}/draft`, form);
      await sapi.post(`/studio/legal/${slug}/publish`);
      toast.success("Policy override published to storefront");
      inv("legal");
      setSlug(null);
      setForm(null);
    } catch (e) { toast.error(apiError(e)); } finally { setBusy(false); }
  };

  const unpublish = async () => {
    try {
      await sapi.post(`/studio/legal/${slug}/unpublish`);
      toast.success("Unpublished — storefront reverted to built-in policy");
      setUnpubConfirm(false);
      inv("legal");
    } catch (e) { toast.error(apiError(e)); }
  };

  return (
    <>
      <PageHeader overline="Compliance" title="Legal Pages" desc="Draft, preview, publish and version storefront policy overrides. Drafts do not go live until explicitly published; every change is audit-logged." />
      <Panel>
        <DataTable rowKey="slug" loading={isLoading} error={error && apiError(error)} rows={data} testid="legal-table" columns={[
          { key: "slug", label: "Policy", render: (p) => <span className="font-semibold">{LEGAL_LABEL[p.slug] || p.slug}</span> },
          { key: "pub", label: "Storefront shows", render: (p) => (p.published ? <Pill tone="success" testid={`legal-state-${p.slug}`}>Studio version</Pill> : <Pill tone="neutral" testid={`legal-state-${p.slug}`}>Built-in text</Pill>) },
          { key: "when", label: "Last published", render: (p) => (p.published ? `${when(p.published.published_at)} · ${p.published.published_by}` : "—") },
          { key: "draft", label: "Draft", render: (p) => (p.draft ? when(p.draft.saved_at) : "—") },
          { key: "a", label: "", render: (p) => <div className="flex justify-end"><Button size="sm" variant="outline" onClick={() => openEditor(p.slug)} data-testid={`legal-edit-${p.slug}`}><Pencil className="mr-1.5 h-3.5 w-3.5" />Edit</Button></div> },
        ]} />
      </Panel>
      <Dialog open={!!slug && !!form} onOpenChange={(o) => { if (!o) { setSlug(null); setForm(null); } }}>
        <DialogContent className="studio-root max-h-[92vh] max-w-3xl overflow-y-auto" data-testid="legal-dialog">
          <DialogHeader>
            <div className="flex items-center justify-between pr-6">
              <DialogTitle className="st-serif">{LEGAL_LABEL[slug] || slug}</DialogTitle>
              <Button type="button" size="sm" variant="outline" onClick={() => setPreview((v) => !v)} data-testid="legal-preview-toggle">
                <Eye className="mr-1 h-3.5 w-3.5" />{preview ? "Edit" : "Preview"}
              </Button>
            </div>
          </DialogHeader>
          {form && (preview ? (
            <div className="space-y-4 rounded-xl border border-[#E5EBE6] bg-[#FAFBF9] p-5" data-testid="legal-preview-pane">
              <h2 className="st-serif text-[24px] font-semibold">{form.title}</h2>
              {form.intro && <p className="text-[13.5px] text-[#36493E]">{form.intro}</p>}
              {(form.sections || []).map((s, idx) => (
                <div key={idx}>
                  <h3 className="st-serif text-[17px] font-semibold text-[#1B4D3E]">{s.heading}</h3>
                  <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[13px] text-[#22352B]">
                    {String(s.body || "").split("\n").map((line) => line.trim()).filter(Boolean).map((line, j) => <li key={j}>{line}</li>)}
                  </ul>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-3">
              <Field label="Policy Title"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} data-testid="legal-title-input" /></Field>
              <Field label="Introduction"><Textarea rows={2} value={form.intro} onChange={(e) => setForm({ ...form, intro: e.target.value })} data-testid="legal-intro-input" /></Field>
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12.5px] font-semibold text-[#2B3E33]">Sections (one bullet point per line)</span>
                  <Button type="button" size="sm" variant="outline" onClick={() => setForm({ ...form, sections: [...form.sections, { heading: "", body: "" }] })} data-testid="legal-add-section"><Plus className="mr-1 h-3.5 w-3.5" />Add section</Button>
                </div>
                {form.sections.map((s, idx) => (
                  <div key={idx} className="space-y-2 rounded-lg border border-[#DCE5DE] p-3">
                    <div className="flex gap-2">
                      <Input placeholder="Section heading" value={s.heading} onChange={(e) => { const next = [...form.sections]; next[idx] = { ...s, heading: e.target.value }; setForm({ ...form, sections: next }); }} data-testid={`legal-sec-head-${idx}`} />
                      <Button type="button" size="sm" variant="ghost" onClick={() => setForm({ ...form, sections: form.sections.filter((_, j) => j !== idx) })}><Trash2 className="h-4 w-4 text-[#B91C1C]" /></Button>
                    </div>
                    <Textarea rows={3} placeholder="Section points (one per line)" value={s.body} onChange={(e) => { const next = [...form.sections]; next[idx] = { ...s, body: e.target.value }; setForm({ ...form, sections: next }); }} data-testid={`legal-sec-body-${idx}`} />
                  </div>
                ))}
              </div>
              {pageDetail?.versions?.length > 0 && (
                <details className="rounded-lg border border-[#E5EBE6] p-3 text-[12px]" data-testid="legal-versions">
                  <summary className="cursor-pointer font-semibold text-[#1B4D3E]">Version history ({pageDetail.versions.length})</summary>
                  <ul className="mt-2 space-y-1.5">
                    {[...pageDetail.versions].reverse().map((v, i) => (
                      <li key={i} className="flex items-center justify-between border-t border-[#EEF2EF] pt-1.5">
                        <span>v{v.version || pageDetail.versions.length - i} · {v.title} · {when(v.published_at)} by {v.published_by}</span>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setForm({ title: v.title, intro: v.intro || "", sections: v.sections || [] })}>Restore to draft</Button>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ))}
          <DialogFooter className="flex-wrap gap-2">
            {pageDetail?.published && (
              <Button type="button" variant="outline" className="mr-auto border-[#FECACA] text-[#B91C1C]" onClick={() => setUnpubConfirm(true)} data-testid="legal-unpublish-btn">Unpublish</Button>
            )}
            <Button variant="outline" onClick={() => { setSlug(null); setForm(null); }}>Close</Button>
            <Button variant="outline" disabled={busy} onClick={saveDraft} data-testid="legal-save-draft">Save draft</Button>
            <Button className={btnPrimary} disabled={busy} onClick={publish} data-testid="legal-publish-btn">Publish</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={unpubConfirm} onOpenChange={setUnpubConfirm} destructive title="Unpublish Studio policy?" description="The storefront will revert to the built-in policy text." confirmLabel="Unpublish" onConfirm={unpublish} testid="legal-unpublish-dialog" />
    </>
  );
}

/* ---------------- Certifications & supplier documents ---------------- */
const DOC_TYPE_LABEL = {
  ORGANIC_CERTIFICATE: "Organic certificate",
  FSSAI_LICENSE: "FSSAI licence",
  SUPPLIER_AGREEMENT: "Supplier agreement",
  LAB_REPORT: "Lab report",
  INVOICE: "Invoice",
  OTHER: "Other",
};

const emptyDoc = () => ({ title: "", doc_type: "ORGANIC_CERTIFICATE", supplier: "", number: "", issued_by: "", valid_until: "", product_slugs: "", file: null });

export function Documents() {
  const inv = useInv();
  const [q, setQ] = useState("");
  const [docType, setDocType] = useState("");
  const [modal, setModal] = useState(null);
  const [arch, setArch] = useState(null);
  const [busy, setBusy] = useState(false);
  const dq = useDebounced(q);
  const { data, isLoading, error } = useQuery({
    queryKey: ["studio", "documents", dq, docType],
    queryFn: () => sapi.get("/studio/documents", { params: { q: dq || undefined, doc_type: docType || undefined } }).then((r) => r.data),
  });
  const types = data?.types || Object.keys(DOC_TYPE_LABEL);

  const upload = async () => {
    if (!modal?.file) return toast.error("Select a PDF, PNG, JPG, or WEBP file.");
    const fd = new FormData();
    fd.append("file", modal.file);
    fd.append("title", modal.title || "");
    fd.append("doc_type", modal.doc_type || "OTHER");
    fd.append("supplier", modal.supplier || "");
    fd.append("number", modal.number || "");
    fd.append("issued_by", modal.issued_by || "");
    fd.append("valid_until", modal.valid_until || "");
    fd.append("product_slugs", modal.product_slugs || "");
    setBusy(true);
    try {
      await sapi.post("/studio/documents", fd);
      toast.success("Document stored in private compliance vault");
      setModal(null);
      inv("documents");
    } catch (e) { toast.error(apiError(e, "Upload failed.")); } finally { setBusy(false); }
  };

  const archive = async () => {
    try {
      await sapi.delete(`/studio/documents/${arch.id}`);
      toast.success("Document archived");
      setArch(null);
      inv("documents");
    } catch (e) { toast.error(apiError(e)); }
  };

  return (
    <>
      <PageHeader overline="Compliance" title="Organic Certifications & Supplier Documents" desc="Private compliance vault (PDF, JPG, PNG, WEBP up to 10 MB). Stored outside public routes; every upload, download and archive is audit-logged."
        actions={<Button className={btnPrimary} onClick={() => setModal(emptyDoc())} data-testid="document-upload-button"><Upload className="mr-1.5 h-4 w-4" />Upload document</Button>} />
      <Panel>
        <Toolbar>
          <SearchBox value={q} onChange={setQ} placeholder="Title, supplier, number, SKU…" testid="documents-search-input" />
          <FilterPills value={docType} onChange={setDocType} options={[["", "All"], ...types.map((t) => [t, DOC_TYPE_LABEL[t] || t])]} testid="documents-type-filter" />
        </Toolbar>
        <DataTable loading={isLoading} error={error && apiError(error)} rows={data?.items} empty="No compliance documents uploaded yet" emptyHint="Upload FSSAI licences, NPOP organic certificates, lab reports and supplier agreements." testid="documents-table" columns={[
          { key: "title", label: "Document", render: (d) => <div><div className="font-semibold">{d.title}</div><div className="st-mono text-[11.5px] text-[#6B7D72]">{d.original_filename}{d.number ? ` · ${d.number}` : ""}</div></div> },
          { key: "doc_type", label: "Type", render: (d) => DOC_TYPE_LABEL[d.doc_type] || d.doc_type },
          { key: "supplier", label: "Supplier / Issuer", render: (d) => <span>{d.supplier || d.issued_by || "—"}</span> },
          { key: "valid_until", label: "Valid until", render: (d) => <div className="flex items-center gap-2"><span>{d.valid_until || "—"}</span><Pill testid={`doc-validity-${d.id}`}>{d.validity}</Pill></div> },
          { key: "created_at", label: "Uploaded", render: (d) => when(d.created_at) },
          { key: "a", label: "", render: (d) => <div className="flex justify-end gap-1">
            <a href={`${API}/studio/documents/${d.id}/file`} download={d.original_filename || "document"} className="inline-flex h-8 items-center rounded-md px-2 text-[#1B4D3E] hover:bg-[#EDF2EE]" title="Authorized download" data-testid={`doc-download-${d.id}`}><Download className="h-4 w-4" /></a>
            <Button size="sm" variant="ghost" title="Archive" onClick={() => setArch(d)} data-testid={`doc-archive-${d.id}`}><Archive className="h-4 w-4 text-[#B91C1C]" /></Button>
          </div> },
        ]} />
      </Panel>
      <Dialog open={!!modal} onOpenChange={(o) => !o && setModal(null)}>
        <DialogContent className="studio-root max-w-xl" data-testid="doc-dialog">
          <DialogHeader><DialogTitle className="st-serif">Upload compliance document</DialogTitle></DialogHeader>
          {modal && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2"><Field label="Document title"><Input value={modal.title} onChange={(e) => setModal({ ...modal, title: e.target.value })} placeholder="e.g. Odisha NPOP Organic Scope Certificate 2026" data-testid="doc-title-input" /></Field></div>
              <Field label="Document type">
                <Select value={modal.doc_type} onValueChange={(v) => setModal({ ...modal, doc_type: v })}>
                  <SelectTrigger data-testid="doc-type-select"><SelectValue /></SelectTrigger>
                  <SelectContent>{types.map((t) => <SelectItem key={t} value={t}>{DOC_TYPE_LABEL[t] || t}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field label="Valid until (optional)"><Input type="date" value={modal.valid_until} onChange={(e) => setModal({ ...modal, valid_until: e.target.value })} data-testid="doc-valid-input" /></Field>
              <Field label="Supplier"><Input value={modal.supplier} onChange={(e) => setModal({ ...modal, supplier: e.target.value })} data-testid="doc-supplier-input" /></Field>
              <Field label="Certificate / Licence number"><Input value={modal.number} onChange={(e) => setModal({ ...modal, number: e.target.value })} className="st-mono" data-testid="doc-number-input" /></Field>
              <Field label="Issuing authority"><Input value={modal.issued_by} onChange={(e) => setModal({ ...modal, issued_by: e.target.value })} data-testid="doc-issuer-input" /></Field>
              <Field label="Product slugs (comma-separated)"><Input value={modal.product_slugs} onChange={(e) => setModal({ ...modal, product_slugs: e.target.value })} data-testid="doc-products-input" /></Field>
              <div className="sm:col-span-2"><Field label="File (PDF, PNG, JPG, WEBP · max 10 MB)">
                <Input type="file" accept=".pdf,application/pdf,image/png,image/jpeg,image/webp" onChange={(e) => setModal({ ...modal, file: e.target.files?.[0] || null })} data-testid="doc-file-input" />
              </Field></div>
            </div>
          )}
          <DialogFooter><Button variant="outline" onClick={() => setModal(null)}>Cancel</Button><Button className={btnPrimary} disabled={busy} onClick={upload} data-testid="doc-upload-submit">{busy ? "Uploading…" : "Upload securely"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={!!arch} onOpenChange={(o) => !o && setArch(null)} destructive title={`Archive "${arch?.title}"?`} description="The document is removed from the active vault list while keeping its audit record." confirmLabel="Archive" onConfirm={archive} testid="doc-archive-dialog" />
    </>
  );
}

/* ---------------- FSSAI & ISO trust marks ---------------- */
function TrustMarkCard({ k, m, onSaved }) {
  const [f, setF] = useState({ number: m.number || "", valid_until: m.valid_until || "", enabled: m.enabled });
  const [busy, setBusy] = useState(false);
  const [rm, setRm] = useState(false);
  const logoInputRef = useRef(null);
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
            <input ref={logoInputRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={upload} data-testid={`trust-logo-input-${k}`} />
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => logoInputRef.current?.click()} data-testid={`trust-logo-upload-${k}`}>
              <Upload className="mr-1.5 h-3.5 w-3.5" />{logo ? "Replace logo" : "Upload official logo"}
            </Button>
            {m.logo_url && (
              <Button type="button" size="sm" variant="ghost" className="text-[#B91C1C]" disabled={busy} onClick={() => setRm(true)} data-testid={`trust-logo-remove-${k}`}>
                <Trash2 className="mr-1 h-3.5 w-3.5" />Remove
              </Button>
            )}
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
      {data && <div className="grid gap-5 lg:grid-cols-3">{Object.entries(data).map(([k, m]) => <TrustMarkCard key={k} k={k} m={m} onSaved={() => inv("trust-marks")} />)}</div>}
    </>
  );
}
