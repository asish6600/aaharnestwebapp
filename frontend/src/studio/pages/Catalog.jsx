import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { Plus, Pencil, Trash2, Upload, Loader2, Star, Eye, EyeOff, ArrowUp, ArrowDown, Minus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { sapi, apiError } from "@/studio/api";
import { PageHeader, Panel, Toolbar, SearchBox, FilterPills, DataTable, Pager, Pill, Field, ConfirmDialog, inr, useDebounced, btnPrimary } from "@/studio/ui";

const PAGE = 20;
const thumb = (src) => (src ? <img src={src.startsWith("/api") ? `${process.env.REACT_APP_BACKEND_URL || ""}${src}` : src} alt="" className="h-9 w-9 min-w-[36px] shrink-0 rounded-md object-cover" /> : <div className="h-9 w-9 min-w-[36px] shrink-0 rounded-md bg-[#EDF2EE]" />);

function useInvalidate() {
  const qc = useQueryClient();
  return (...keys) => keys.forEach((k) => qc.invalidateQueries({ queryKey: ["studio", k] }));
}

async function uploadImage(file) {
  const fd = new FormData();
  fd.append("file", file);
  const { data } = await sapi.post("/admin/upload-image", fd);
  return data.url;
}

/* Fields sent back to PUT /admin/products — computed storefront values (live deal
   price, derived out_of_stock) are swapped for the stored ones so nothing drifts. */
function toPayload(p) {
  return { ...p, price: p.regular_price ?? p.price, out_of_stock: p.manual_out_of_stock ?? p.out_of_stock, stock: p.stock_on_hand ?? p.stock };
}

const BLANK = { name: "", category: "", subcategory: "", price: 0, mrp: 0, stock: 0, pack_size: "", image: "", short_description: "", description: "", status: "DRAFT", featured: false, is_new: true, sku: "" };

function ComboBuilder({ items, discountPct, onChange }) {
  const [pick, setPick] = useState("");
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const { data: candidates } = useQuery({
    queryKey: ["studio", "combo-candidates"],
    queryFn: () => sapi.get("/studio/products", { params: { page_size: 200, combos: false } }).then((r) => r.data.items || []),
  });

  const itemsKey = JSON.stringify(items || []);
  useEffect(() => {
    let active = true;
    setBusy(true);
    sapi
      .post("/admin/combos/preview", { items: JSON.parse(itemsKey), discount_pct: Number(discountPct || 0) })
      .then((r) => {
        if (!active) return;
        setPreview(r.data);
        if (r.data.members?.length) {
          const summary = r.data.members.map((m) => `${m.qty > 1 ? `${m.qty}× ` : ""}${m.name}${m.pack_size ? ` (${m.pack_size})` : ""}`).join(", ");
          onChange({
            items: r.data.members.map((m) => ({ slug: m.slug, qty: m.qty })),
            discount_pct: r.data.discount_pct,
            price: r.data.combo_price,
            mrp: r.data.items_total,
            net_quantity: summary,
          });
        }
      })
      .catch(() => {})
      .finally(() => active && setBusy(false));
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsKey, discountPct]);

  const addMember = (slug) => {
    if (!slug) return;
    const next = [...(items || [])];
    const ex = next.find((x) => x.slug === slug);
    if (ex) ex.qty = Number(ex.qty || 1) + 1;
    else next.push({ slug, qty: 1 });
    onChange({ items: next });
    setPick("");
  };
  const setQty = (slug, qty) => {
    const q = Number(qty || 0);
    const next = q <= 0 ? (items || []).filter((x) => x.slug !== slug) : (items || []).map((x) => (x.slug === slug ? { ...x, qty: q } : x));
    onChange({ items: next });
  };

  return (
    <div className="sm:col-span-2 rounded-xl border border-[#DCE5DE] bg-[#F8FAF7] p-4 space-y-3" data-testid="combo-builder">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[13.5px] font-semibold text-[#121E17]">Combo Box Contents &amp; Bundle Pricing</p>
          <p className="text-[12px] text-[#6B7D72]">Select products to include and preview the bundle discount automatically.</p>
        </div>
        {busy && <Loader2 className="h-4 w-4 animate-spin text-[#1B4D3E]" />}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex-1 min-w-[220px]">
          <Field label="Add product">
            <Select value={pick} onValueChange={addMember}>
              <SelectTrigger data-testid="combo-add-select"><SelectValue placeholder="Pick a product to add" /></SelectTrigger>
              <SelectContent className="max-h-72">
                {(candidates || []).filter((c) => c.status === "PUBLISHED").map((c) => (
                  <SelectItem key={c.slug} value={c.slug}>{c.name}{c.pack_size ? ` · ${c.pack_size}` : ""} · {inr(c.regular_price ?? c.price)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <div className="w-32">
          <Field label="Bundle discount %">
            <Input type="number" min={0} max={50} value={discountPct ?? 10} onChange={(e) => onChange({ discount_pct: Math.max(0, Math.min(50, Number(e.target.value || 0))) })} data-testid="combo-discount-input" />
          </Field>
        </div>
      </div>
      {(preview?.members || items || []).length > 0 ? (
        <ul className="space-y-1.5" data-testid="combo-members-list">
          {(preview?.members?.length ? preview.members : items || []).map((m) => (
            <li key={m.slug} className="flex items-center justify-between gap-2 rounded-lg border border-[#E5EBE6] bg-white px-3 py-2 text-[13px]" data-testid={`combo-member-${m.slug}`}>
              <div className="min-w-0 flex-1">
                <span className="font-semibold">{m.name || m.slug}</span>
                {m.pack_size && <span className="ml-1.5 text-[12px] text-[#6B7D72]">({m.pack_size})</span>}
                {m.line_total !== undefined && <span className="ml-2 text-[12px] text-[#4B5E53]">· {inr(m.line_total)}</span>}
              </div>
              <div className="flex items-center gap-1">
                <Button type="button" size="sm" variant="outline" className="h-7 w-7 p-0" onClick={() => setQty(m.slug, Number(m.qty || 1) - 1)} data-testid={`combo-qty-dec-${m.slug}`}><Minus className="h-3 w-3" /></Button>
                <span className="w-7 text-center font-semibold">{m.qty || 1}</span>
                <Button type="button" size="sm" variant="outline" className="h-7 w-7 p-0" onClick={() => setQty(m.slug, Number(m.qty || 1) + 1)} data-testid={`combo-qty-inc-${m.slug}`}><Plus className="h-3 w-3" /></Button>
                <Button type="button" size="sm" variant="ghost" className="h-7 w-7 p-0 text-[#B91C1C]" onClick={() => setQty(m.slug, 0)} data-testid={`combo-member-remove-${m.slug}`}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12.5px] text-[#6B7D72]">No items added yet.</p>
      )}
      {preview && preview.members?.length > 0 && (
        <div className="flex flex-wrap items-center gap-4 rounded-lg bg-[#EAF3EF] px-3 py-2 text-[13px] font-medium text-[#174B36]" data-testid="combo-pricing-preview">
          <span>Items total (MRP): <b>{inr(preview.items_total)}</b></span>
          <span>Combo price ({preview.discount_pct}% off): <b>{inr(preview.combo_price)}</b></span>
          <span>Customer saves: <b>{inr(preview.savings)}</b></span>
        </div>
      )}
    </div>
  );
}

function ProductDialog({ open, onOpenChange, product, combo, onSaved }) {
  const isNew = !product?.slug;
  const [f, setF] = useState(() => (product ? toPayload(product) : { ...BLANK, category: combo ? "combos" : "", is_combo: !!combo, combo_items: [], combo_discount_pct: 10 }));
  const [busy, setBusy] = useState(false);
  const [upl, setUpl] = useState(false);
  const [pendingFile, setPendingFile] = useState(null);
  const { data: cats } = useQuery({ queryKey: ["studio", "categories"], queryFn: () => sapi.get("/studio/categories").then((r) => r.data.items) });
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e?.target ? (e.target.type === "number" ? Number(e.target.value) : e.target.value) : e }));
  const cat = cats?.find((c) => c.slug === f.category);
  const save = async () => {
    setBusy(true);
    try {
      const { odia_name, hindi_name, bengali_name, aliases, aliases_norm, alias_tokens, image_set, legacy_images, ...rest } = f; // saved by their own editors / the image pipeline
      const body = { ...rest, mrp: f.mrp || f.price };
      let slug = product?.slug;
      if (isNew) slug = (await sapi.post("/admin/products", body)).data?.product?.slug; else await sapi.put(`/admin/products/${product.slug}`, body);
      if (pendingFile && slug) {
        const fd = new FormData(); fd.append("product_slug", slug); fd.append("as_primary", true); fd.append("allow_duplicate", true); fd.append("files", pendingFile);
        await sapi.post("/studio/images/upload", fd).catch(() => toast.error("Product saved, but the photo couldn't be sent to Product Images."));
      }
      toast.success(isNew ? "Product created" : "Product saved — live on the storefront");
      onSaved(); onOpenChange(false);
    } catch (e) { toast.error(apiError(e, "Could not save the product.")); } finally { setBusy(false); }
  };
  const onFile = async (e) => {
    const file = e.target.files?.[0];
    if (file && !isNew) {
      // existing product → straight into the central image pipeline (review in Product Images)
      e.target.value = "";
      setUpl(true);
      try {
        const fd = new FormData(); fd.append("product_slug", product.slug); fd.append("as_primary", true); fd.append("files", file);
        const { data } = await sapi.post("/studio/images/upload", fd);
        const r = data.results[0];
        if (r.status === "queued") toast.success("Photo sent for enhancement & watermarking — approve it in Product Images");
        else if (r.status === "duplicate") toast.error(`This photo already exists (${r.duplicates[0].match}). Use Product Images to upload it anyway.`);
        else toast.error(r.detail || "Upload failed.");
      } catch (er) { toast.error(apiError(er, "Upload failed.")); } finally { setUpl(false); }
      return;
    }
    if (file) setPendingFile(file);
    if (!file) return;
    setUpl(true);
    try { const url = await uploadImage(file); setF((x) => ({ ...x, image: url, images: [url, ...(x.images || []).filter((i) => i !== x.image)] })); toast.success("Image uploaded"); }
    catch (er) { toast.error(apiError(er, "Upload failed.")); } finally { setUpl(false); e.target.value = ""; }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="studio-root max-h-[90vh] max-w-2xl overflow-y-auto" data-testid="product-dialog">
        <DialogHeader><DialogTitle className="st-serif text-[21px]">{isNew ? (combo ? "New combo box" : "New product") : `Edit ${product.name}`}</DialogTitle></DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Name"><Input value={f.name} onChange={set("name")} data-testid="product-name-input" /></Field></div>
          <Field label="Category">
            <Select value={f.category || ""} onValueChange={(v) => setF((x) => ({ ...x, category: v, subcategory: "" }))}>
              <SelectTrigger data-testid="product-category-select"><SelectValue placeholder="Choose" /></SelectTrigger>
              <SelectContent>{cats?.map((c) => <SelectItem key={c.slug} value={c.slug}>{c.name}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Subcategory">
            <Select value={f.subcategory || ""} onValueChange={set("subcategory")} disabled={!cat?.subcategories?.length}>
              <SelectTrigger data-testid="product-subcategory-select"><SelectValue placeholder="—" /></SelectTrigger>
              <SelectContent>{cat?.subcategories?.map((s) => { const v = typeof s === "string" ? s : s.slug || s.name; return <SelectItem key={v} value={v}>{typeof s === "string" ? s : s.name}</SelectItem>; })}</SelectContent>
            </Select>
          </Field>
          <Field label="Selling price (₹)"><Input type="number" min={0} value={f.price} onChange={set("price")} data-testid="product-price-input" /></Field>
          <Field label="MRP (₹)"><Input type="number" min={0} value={f.mrp || 0} onChange={set("mrp")} data-testid="product-mrp-input" /></Field>
          <Field label="Stock on hand"><Input type="number" min={0} value={f.stock} onChange={set("stock")} data-testid="product-stock-input" /></Field>
          <Field label="Pack size"><Input value={f.pack_size || ""} onChange={set("pack_size")} placeholder="500 g" data-testid="product-pack-input" /></Field>
          <Field label="SKU"><Input value={f.sku || ""} onChange={set("sku")} data-testid="product-sku-input" /></Field>
          <Field label="Status">
            <Select value={f.status} onValueChange={set("status")}>
              <SelectTrigger data-testid="product-status-select"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="PUBLISHED">Published</SelectItem><SelectItem value="DRAFT">Draft (hidden)</SelectItem></SelectContent>
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <Field label="Main image" hint="JPG, PNG, WEBP or GIF up to 8 MB. Content is checked on the server.">
              <div className="flex items-center gap-3">
                {thumb(f.image)}
                <Input value={f.image || ""} onChange={set("image")} className="flex-1" data-testid="product-image-input" />
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#DCE5DE] bg-white px-3 py-2 text-[12.5px] font-semibold hover:border-[#1B4D3E]/50" data-testid="product-image-upload">
                  {upl ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}Upload
                  <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={onFile} />
                </label>
              </div>
            </Field>
          </div>
          <div className="sm:col-span-2"><Field label="Short description"><Input value={f.short_description || ""} onChange={set("short_description")} data-testid="product-short-desc-input" /></Field></div>
          <div className="sm:col-span-2"><Field label="Description"><Textarea rows={4} value={f.description || ""} onChange={set("description")} data-testid="product-desc-input" /></Field></div>
          {(combo || f.is_combo) && (
            <ComboBuilder
              items={f.combo_items || []}
              discountPct={f.combo_discount_pct ?? 10}
              onChange={(patch) =>
                setF((x) => ({
                  ...x,
                  ...(patch.items !== undefined ? { combo_items: patch.items } : {}),
                  ...(patch.discount_pct !== undefined ? { combo_discount_pct: patch.discount_pct } : {}),
                  ...(patch.price !== undefined ? { price: patch.price } : {}),
                  ...(patch.mrp !== undefined ? { mrp: patch.mrp } : {}),
                  ...(patch.net_quantity !== undefined ? { net_quantity: patch.net_quantity } : {}),
                }))
              }
            />
          )}
          {!isNew && <div className="sm:col-span-2"><AliasEditor slug={product.slug} /></div>}
          {!isNew && <div className="sm:col-span-2"><LocalNamesEditor slug={product.slug} /></div>}
          <label className="flex items-center gap-2 text-[13px]"><Switch checked={!!f.featured} onCheckedChange={set("featured")} data-testid="product-featured-switch" />Featured on homepage</label>
          <label className="flex items-center gap-2 text-[13px]"><Switch checked={!!f.is_new} onCheckedChange={set("is_new")} data-testid="product-new-switch" />Mark as new</label>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} data-testid="product-dialog-cancel">Cancel</Button>
          <Button onClick={save} disabled={busy || !f.name || !f.category} className={btnPrimary} data-testid="product-dialog-save">{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* Search aliases — approved alternative names (e.g. "Mandia" for Ragi). Saved
   separately with its own audit event; applies to every pack size of the product. */
function AliasEditor({ slug }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["studio", "aliases", slug], queryFn: () => sapi.get(`/studio/products/${slug}/aliases`).then((r) => r.data.aliases) });
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const list = data || [];
  const save = async (next) => {
    setBusy(true);
    try {
      await sapi.put(`/studio/products/${slug}/aliases`, { aliases: next });
      qc.invalidateQueries({ queryKey: ["studio", "aliases", slug] });
      toast.success("Search aliases saved");
      setDraft("");
    } catch (e) { toast.error(apiError(e, "Could not save aliases.")); } finally { setBusy(false); }
  };
  return (
    <Field label="Search aliases" hint="Only add verified alternative or regional names. Matches rank below the exact product name.">
      <div className="flex flex-wrap gap-1.5" data-testid="alias-list">
        {list.length === 0 && <span className="text-[12.5px] text-[#637465]">No aliases yet.</span>}
        {list.map((a) => (
          <span key={a} className="inline-flex items-center gap-1 rounded-full bg-[#E9EDE4] px-2.5 py-1 text-[12.5px] font-semibold text-[#174B36]" data-testid={`alias-chip-${a}`}>
            {a}<button type="button" disabled={busy} onClick={() => save(list.filter((x) => x !== a))} aria-label={`Remove ${a}`} data-testid={`alias-remove-${a}`}><Trash2 className="h-3 w-3" /></button>
          </span>
        ))}
      </div>
      <div className="mt-2 flex gap-2">
        <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="e.g. Mandia" data-testid="alias-input"
          onKeyDown={(e) => { if (e.key === "Enter" && draft.trim()) { e.preventDefault(); save([...list, draft.trim()]); } }} />
        <Button type="button" variant="outline" disabled={busy || !draft.trim()} onClick={() => save([...list, draft.trim()])} data-testid="alias-add">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}Add
        </Button>
      </div>
    </Field>
  );
}

/* Up to 3 categories rotate in the mobile Categories page's featured banner. */
function FeaturedCategoriesPanel({ cats }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["studio", "featured-categories"], queryFn: () => sapi.get("/studio/featured-categories").then((r) => r.data.slugs) });
  const [busy, setBusy] = useState(false);
  const sel = data || [];
  const toggle = async (slug) => {
    const next = sel.includes(slug) ? sel.filter((s) => s !== slug) : [...sel, slug];
    if (next.length > 3) { toast.error("You can feature up to 3 categories."); return; }
    if (!next.length) { toast.error("Keep at least one featured category."); return; }
    setBusy(true);
    try { await sapi.put("/studio/featured-categories", { slugs: next }); qc.invalidateQueries({ queryKey: ["studio", "featured-categories"] }); toast.success("Featured categories saved"); }
    catch (e) { toast.error(apiError(e)); } finally { setBusy(false); }
  };
  return (
    <Panel className="mb-4" testid="featured-categories-panel">
      <div className="p-4">
        <p className="font-semibold">Featured on mobile Categories page</p>
        <p className="text-[12.5px] text-[#6B7D72]">Pick up to 3 — they rotate in the banner, in the order chosen.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {(cats || []).map((c) => {
            const i = sel.indexOf(c.slug);
            return (
              <button key={c.slug} type="button" disabled={busy} onClick={() => toggle(c.slug)} data-testid={`featured-cat-toggle-${c.slug}`}
                className={`rounded-full border px-3 py-1 text-[12.5px] font-semibold ${i >= 0 ? "border-[#174B36] bg-[#174B36] text-white" : "border-[#D9E0DA] bg-white text-[#203B2C]"}`}>
                {i >= 0 ? `${i + 1}. ` : ""}{c.name}
              </button>
            );
          })}
        </div>
      </div>
    </Panel>
  );
}

/* Odia / Hindi / Bengali names typed by an admin (any script). Searchable; never auto-translated. */
function LocalNamesEditor({ slug }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["studio", "local-names", slug], queryFn: () => sapi.get(`/studio/products/${slug}/local-names`).then((r) => r.data) });
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const v = draft || data || { odia_name: "", hindi_name: "", bengali_name: "" };
  const set = (k) => (e) => setDraft({ ...v, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try {
      await sapi.put(`/studio/products/${slug}/local-names`, { odia_name: v.odia_name, hindi_name: v.hindi_name, bengali_name: v.bengali_name });
      qc.invalidateQueries({ queryKey: ["studio", "local-names", slug] }); setDraft(null); toast.success("Local names saved");
    } catch (e) { toast.error(apiError(e)); } finally { setBusy(false); }
  };
  return (
    <Field label="Local-language names" hint="Verified names only, in Odia, Hindi or Bengali script or English letters. Shoppers can search by these.">
      <div className="grid gap-2 sm:grid-cols-3">
        <Input value={v.odia_name} onChange={set("odia_name")} placeholder="Odia (e.g. Mandia)" data-testid="local-name-odia" />
        <Input value={v.hindi_name} onChange={set("hindi_name")} placeholder="Hindi" data-testid="local-name-hindi" />
        <Input value={v.bengali_name} onChange={set("bengali_name")} placeholder="Bengali" data-testid="local-name-bengali" />
      </div>
      <Button type="button" variant="outline" className="mt-2" disabled={busy || !draft} onClick={save} data-testid="local-names-save">
        {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save local names
      </Button>
    </Field>
  );
}

function ProductTable({ combos = false }) {
  const inv = useInvalidate();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [edit, setEdit] = useState(null);
  const [del, setDel] = useState(null);
  const dq = useDebounced(q);
  const key = ["studio", "products", { dq, status, page, combos }];
  const { data, isLoading, error } = useQuery({ queryKey: key, placeholderData: keepPreviousData,
    queryFn: () => sapi.get("/studio/products", { params: { q: dq || undefined, status: status || undefined, page, page_size: PAGE, combos } }).then((r) => r.data) });
  const toggle = useMutation({
    mutationFn: (p) => sapi.put(`/studio/products/${p.slug}/status`, { status: p.status === "PUBLISHED" ? "DRAFT" : "PUBLISHED" }),
    onSuccess: (_, p) => { toast.success(p.status === "PUBLISHED" ? "Unpublished — hidden from storefront" : "Published to storefront"); inv("products", "dashboard"); },
    onError: (e) => toast.error(apiError(e)),
  });
  const feature = useMutation({
    mutationFn: (p) => sapi.put(`/admin/products/${p.slug}/flags`, { featured: !p.featured }),
    onSuccess: () => { toast.success("Homepage selection updated"); inv("products"); }, onError: (e) => toast.error(apiError(e)),
  });
  const remove = async () => {
    try { await sapi.delete(`/admin/products/${del.slug}`); toast.success("Product deleted"); inv("products", "dashboard"); setDel(null); }
    catch (e) { toast.error(apiError(e)); }
  };
  const cols = [
    { key: "img", label: "", render: (p) => thumb(p.image), className: "w-12" },
    { key: "name", label: combos ? "Combo" : "Product", render: (p) => <div><div className="font-semibold">{p.name}</div><div className="st-mono text-[11.5px] text-[#6B7D72]">{p.sku || p.slug}</div></div> },
    { key: "category", label: "Category" },
    { key: "price", label: "Price", render: (p) => <div><b>{inr(p.regular_price)}</b>{p.mrp > p.regular_price && <span className="ml-1.5 text-[12px] text-[#6B7D72] line-through">{inr(p.mrp)}</span>}{p.deal?.live && <div className="text-[11px] font-semibold text-[#B45309]">Deal {inr(p.deal.price)}</div>}</div> },
    { key: "stock", label: "Stock", render: (p) => <span className={p.out_of_stock ? "font-semibold text-[#B91C1C]" : ""}>{p.stock_on_hand}</span> },
    { key: "status", label: "Status", render: (p) => <Pill testid={`product-status-${p.slug}`}>{p.status}</Pill> },
    { key: "act", label: "", className: "text-right", render: (p) => (
      <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
        <Button size="sm" variant="ghost" title="Featured" onClick={() => feature.mutate(p)} data-testid={`product-feature-${p.slug}`}><Star className={`h-4 w-4 ${p.featured ? "fill-[#D97706] text-[#D97706]" : "text-[#6B7D72]"}`} /></Button>
        <Button size="sm" variant="ghost" title={p.status === "PUBLISHED" ? "Unpublish" : "Publish"} onClick={() => toggle.mutate(p)} data-testid={`product-toggle-publish-${p.slug}`}>{p.status === "PUBLISHED" ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</Button>
        <Button size="sm" variant="ghost" onClick={() => setEdit(p)} data-testid={`product-edit-${p.slug}`}><Pencil className="h-4 w-4" /></Button>
        <Button size="sm" variant="ghost" onClick={() => setDel(p)} data-testid={`product-delete-${p.slug}`}><Trash2 className="h-4 w-4 text-[#B91C1C]" /></Button>
      </div>) },
  ];
  return (
    <>
      <PageHeader overline="Catalogue" title={combos ? "Combo Boxes" : "Products"} desc={combos ? "Bundles are regular products with member items — they share the same storefront records." : "Every change here updates the same product records the storefront reads. No duplicate lists."}
        actions={<Button className={btnPrimary} onClick={() => setEdit({})} data-testid="product-create-button"><Plus className="mr-1.5 h-4 w-4" />{combos ? "New combo" : "New product"}</Button>} />
      <Panel>
        <Toolbar>
          <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search name, SKU or slug" testid="product-search-input" />
          <FilterPills value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={[["", "All"], ["PUBLISHED", "Published"], ["DRAFT", "Draft"]]} testid="product-status-filter" />
        </Toolbar>
        <DataTable columns={cols} rows={data?.items} loading={isLoading} error={error && apiError(error)} rowKey="slug" empty={combos ? "No combo boxes yet" : "No products match"} testid="products-table" />
        <Pager page={page} pageSize={PAGE} total={data?.total} onPage={setPage} />
      </Panel>
      {edit && <ProductDialog open onOpenChange={(o) => !o && setEdit(null)} product={edit.slug ? edit : null} combo={combos} onSaved={() => inv("products", "dashboard")} />}
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} destructive title={`Delete ${del?.name}?`} description="This permanently removes the product from the catalogue and storefront. Prefer Unpublish if you may sell it again. This action is audit-logged." confirmLabel="Delete product" onConfirm={remove} testid="product-delete-dialog" />
    </>
  );
}

export const Products = () => <ProductTable />;
export const Combos = () => <ProductTable combos />;

export function Categories() {
  const inv = useInvalidate();
  const [edit, setEdit] = useState(null);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "categories"], queryFn: () => sapi.get("/studio/categories").then((r) => r.data.items) });
  const save = async () => {
    const body = { ...edit, subcategories: typeof edit.subcategories === "string" ? edit.subcategories.split(",").map((s) => s.trim()).filter(Boolean) : edit.subcategories };
    try {
      if (edit._new) await sapi.post("/studio/categories", body); else await sapi.put(`/studio/categories/${edit.slug}`, body);
      toast.success("Category saved"); inv("categories"); setEdit(null);
    } catch (e) { toast.error(apiError(e)); }
  };
  const subs = (c) => (c.subcategories || []).map((s) => (typeof s === "string" ? s : s.name)).join(", ");
  const editable = edit && edit.subcategories?.some?.((s) => typeof s !== "string");
  return (
    <>
      <PageHeader overline="Catalogue" title="Categories" desc="Category records are shared with the storefront menus and shop filters."
        actions={<Button className={btnPrimary} onClick={() => setEdit({ _new: true, name: "", note: "", image: "", subcategories: "", status: "PUBLISHED" })} data-testid="category-create-button"><Plus className="mr-1.5 h-4 w-4" />New category</Button>} />
      <FeaturedCategoriesPanel cats={data} />
      <Panel>
        <DataTable rowKey="slug" loading={isLoading} error={error && apiError(error)} rows={data} testid="categories-table" columns={[
          { key: "img", label: "", render: (c) => thumb(c.image), className: "w-12" },
          { key: "name", label: "Name", render: (c) => <div><div className="font-semibold">{c.name}</div><div className="st-mono text-[11.5px] text-[#6B7D72]">{c.slug}</div></div> },
          { key: "subs", label: "Subcategories", render: (c) => <span className="line-clamp-2 text-[12.5px] text-[#4B5E53]">{subs(c) || "—"}</span> },
          { key: "product_count", label: "Products" },
          { key: "status", label: "Status", render: (c) => <Pill>{c.status}</Pill> },
          { key: "a", label: "", render: (c) => <Button size="sm" variant="ghost" onClick={() => setEdit({ ...c })} data-testid={`category-edit-${c.slug}`}><Pencil className="h-4 w-4" /></Button> },
        ]} />
      </Panel>
      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="studio-root max-w-lg" data-testid="category-dialog">
          <DialogHeader><DialogTitle className="st-serif">{edit?._new ? "New category" : `Edit ${edit?.name}`}</DialogTitle></DialogHeader>
          {edit && <div className="space-y-3">
            <Field label="Name"><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} data-testid="category-name-input" /></Field>
            <Field label="Short note"><Input value={edit.note || ""} onChange={(e) => setEdit({ ...edit, note: e.target.value })} data-testid="category-note-input" /></Field>
            <Field label="Image URL"><Input value={edit.image || ""} onChange={(e) => setEdit({ ...edit, image: e.target.value })} data-testid="category-image-input" /></Field>
            {!editable && <Field label="Subcategories" hint="Comma-separated"><Input value={typeof edit.subcategories === "string" ? edit.subcategories : subs(edit)} onChange={(e) => setEdit({ ...edit, subcategories: e.target.value })} data-testid="category-subs-input" /></Field>}
            {editable && <p className="text-[12px] text-[#6B7D72]">Subcategories for this category are structured records and are kept as-is.</p>}
            <Field label="Status"><Select value={edit.status} onValueChange={(v) => setEdit({ ...edit, status: v })}><SelectTrigger data-testid="category-status-select"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="PUBLISHED">Published</SelectItem><SelectItem value="DRAFT">Hidden</SelectItem></SelectContent></Select></Field>
          </div>}
          <DialogFooter><Button variant="outline" onClick={() => setEdit(null)}>Cancel</Button><Button className={btnPrimary} onClick={save} data-testid="category-save">Save</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function StockRow({ p, onSaved }) {
  const [stock, setStock] = useState(p.stock_on_hand ?? p.stock);
  const [sku, setSku] = useState(p.sku || "");
  const dirty = Number(stock) !== Number(p.stock_on_hand ?? p.stock) || sku !== (p.sku || "");
  const patch = async (body, msg) => {
    try { await sapi.patch(`/admin/inventory/${p.slug}`, body); toast.success(msg); onSaved(); } catch (e) { toast.error(apiError(e)); }
  };
  return (
    <tr className="st-row border-b border-[#EEF2EF]" data-testid={`inventory-row-${p.slug}`}>
      <td className="px-4 py-2.5"><div className="flex items-center gap-3">{thumb(p.image)}<div><div className="font-semibold">{p.name}</div><div className="text-[11.5px] text-[#6B7D72]">{p.pack_size}</div></div></div></td>
      <td className="px-4 py-2.5"><Input value={sku} onChange={(e) => setSku(e.target.value)} className="st-mono h-8 w-36 text-[12.5px]" data-testid={`inventory-sku-${p.slug}`} /></td>
      <td className="px-4 py-2.5"><Input type="number" min={0} value={stock} onChange={(e) => setStock(e.target.value)} className="h-8 w-24" data-testid={`inventory-stock-${p.slug}`} /></td>
      <td className="px-4 py-2.5">{p.out_of_stock ? <Pill tone="danger">Out of stock</Pill> : p.low_stock ? <Pill tone="warning">Low</Pill> : <Pill tone="success">In stock</Pill>}</td>
      <td className="px-4 py-2.5"><label className="flex items-center gap-2 text-[12.5px]"><Switch checked={!!p.manual_out_of_stock} onCheckedChange={(v) => patch({ out_of_stock: v }, v ? "Marked out of stock" : "Back on sale")} data-testid={`inventory-oos-${p.slug}`} />Force off-sale</label></td>
      <td className="px-4 py-2.5 text-right"><Button size="sm" disabled={!dirty} className={btnPrimary} onClick={() => patch({ stock: Number(stock), sku }, "Stock updated")} data-testid={`inventory-save-${p.slug}`}>Save</Button></td>
    </tr>
  );
}

export function Inventory() {
  const inv = useInvalidate();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const dq = useDebounced(q);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "inventory", dq, filter], queryFn: () => sapi.get("/admin/inventory", { params: { q: dq || undefined, filter: filter || undefined } }).then((r) => r.data) });
  const rows = data?.items?.slice((page - 1) * PAGE, page * PAGE);
  return (
    <>
      <PageHeader overline="Operations" title="Inventory" desc="Stock changes apply to the storefront immediately and are recorded in the audit log with before/after values." />
      <Panel>
        <Toolbar>
          <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search product or SKU" testid="inventory-search-input" />
          <FilterPills value={filter} onChange={(v) => { setFilter(v); setPage(1); }} counts={data?.counts} options={[["", "All"], ["low", "Low"], ["out", "Out"], ["in", "In stock"]]} testid="inventory-filter" />
        </Toolbar>
        {isLoading || error || !rows?.length ? (
          <DataTable columns={[{ key: "a", label: "Product" }, { key: "b", label: "SKU" }, { key: "c", label: "Stock" }]} rows={rows || []} loading={isLoading} error={error && apiError(error)} empty="No products match" testid="inventory-table" />
        ) : (
          <div className="overflow-x-auto" data-testid="inventory-table">
            <table className="w-full min-w-[860px] text-left text-[13.5px]">
              <thead><tr className="border-b border-[#E5EBE6] bg-[#F8FAF7] text-[11px] uppercase tracking-wider text-[#4B5E53]">{["Product", "SKU", "On hand", "Status", "Override", ""].map((h) => <th key={h} className="px-4 py-3 font-semibold">{h}</th>)}</tr></thead>
              <tbody>{rows.map((p) => <StockRow key={`${p.slug}-${p.stock_on_hand ?? p.stock}-${p.sku}`} p={p} onSaved={() => inv("inventory", "products", "dashboard")} />)}</tbody>
            </table>
          </div>
        )}
        <Pager page={page} pageSize={PAGE} total={data?.items?.length} onPage={setPage} />
      </Panel>
    </>
  );
}

function toIstLocal(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const istMs = d.getTime() + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 16);
}

function fmtIst(iso) {
  if (!iso) return "Always";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Always";
  return d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function Deals() {
  const inv = useInvalidate();
  const [modal, setModal] = useState(null);
  const [rm, setRm] = useState(null);
  const { data, isLoading, error } = useQuery({ queryKey: ["studio", "deals"], queryFn: () => sapi.get("/admin/deals").then((r) => r.data) });
  const act = async (fn, msg) => { try { await fn(); toast.success(msg); inv("deals", "dashboard", "products"); } catch (e) { toast.error(apiError(e)); } };

  const openAdd = () => setModal({
    mode: "add",
    slug: "",
    deal_discount: 15,
    deal_badge: "Today's Deal",
    deal_stock: "",
    deal_start_at: "",
    deal_end_at: "",
  });

  const openEdit = (p) => setModal({
    mode: "edit",
    slug: p.slug,
    name: p.name,
    regular_price: p.regular_price ?? p.price,
    mrp: p.mrp,
    deal_discount: p.deal_discount ?? "",
    deal_price: p.deal?.price ?? p.deal_price ?? "",
    deal_badge: p.deal_badge || "Today's Deal",
    deal_stock: p.deal_stock ?? "",
    deal_start_at: toIstLocal(p.deal_start_at),
    deal_end_at: toIstLocal(p.deal_end_at),
    clear_dates: false,
    clear_stock: false,
  });

  const saveModal = async () => {
    if (!modal) return;
    if (modal.mode === "add") {
      const payload = {
        slug: modal.slug,
        deal_discount: Number(modal.deal_discount),
        deal_badge: modal.deal_badge,
        deal_stock: modal.deal_stock === "" ? null : Number(modal.deal_stock),
        deal_start_at: modal.deal_start_at || null,
        deal_end_at: modal.deal_end_at || null,
      };
      await act(() => sapi.post("/admin/deals", payload), "Deal added");
    } else {
      const payload = {
        deal_badge: modal.deal_badge,
        deal_start_at: modal.clear_dates ? null : (modal.deal_start_at || null),
        deal_end_at: modal.clear_dates ? null : (modal.deal_end_at || null),
        clear_dates: !!modal.clear_dates,
        clear_stock: modal.clear_stock || modal.deal_stock === "",
        deal_stock: modal.clear_stock || modal.deal_stock === "" ? null : Number(modal.deal_stock),
      };
      if (modal.deal_discount !== "" && modal.deal_discount != null) payload.deal_discount = Number(modal.deal_discount);
      else if (modal.deal_price !== "" && modal.deal_price != null) payload.deal_price = Number(modal.deal_price);
      await act(() => sapi.put(`/admin/deals/${modal.slug}`, payload), "Deal updated");
    }
    setModal(null);
  };

  const move = (idx, dir) => {
    const list = [...(data?.deals || [])];
    const target = idx + dir;
    if (target < 0 || target >= list.length) return;
    const [item] = list.splice(idx, 1);
    list.splice(target, 0, item);
    act(() => sapi.put("/admin/deals/reorder", { slugs: list.map((x) => x.slug) }), "Deal order updated");
  };

  const dealsList = data?.deals || [];
  return (
    <>
      <PageHeader overline="Merchandising" title="Today's Deals" desc="Deals control flash pricing, badges, optional caps and IST schedules on the storefront Today's Deals section."
        actions={<Button className={btnPrimary} onClick={openAdd} data-testid="deal-add-button"><Plus className="mr-1.5 h-4 w-4" />Add deal</Button>} />
      <Panel>
        <DataTable rowKey="slug" loading={isLoading} error={error && apiError(error)} rows={dealsList} empty="No deals configured" emptyHint="Add a product to start a deal." testid="deals-table" columns={[
          { key: "ord", label: "#", className: "w-20", render: (p) => {
            const idx = dealsList.findIndex((x) => x.slug === p.slug);
            return (
              <div className="flex items-center gap-0.5">
                <Button size="sm" variant="ghost" className="h-7 w-7 p-0" disabled={idx <= 0} onClick={() => move(idx, -1)} title="Move up" data-testid={`deal-up-${p.slug}`}><ArrowUp className="h-3.5 w-3.5" /></Button>
                <Button size="sm" variant="ghost" className="h-7 w-7 p-0" disabled={idx === -1 || idx >= dealsList.length - 1} onClick={() => move(idx, 1)} title="Move down" data-testid={`deal-down-${p.slug}`}><ArrowDown className="h-3.5 w-3.5" /></Button>
              </div>
            );
          } },
          { key: "img", label: "", render: (p) => thumb(p.image), className: "w-12" },
          { key: "name", label: "Product", render: (p) => <div><div className="font-semibold">{p.name}</div><div className="text-[11.5px] text-[#6B7D72]">{p.deal_badge || "Today's Deal"}{p.deal_stock != null ? ` · Cap ${p.deal_stock}` : ""}</div></div> },
          { key: "price", label: "Deal price", render: (p) => <span><b>{inr(p.deal?.price ?? p.deal_price)}</b> <span className="text-[12px] text-[#6B7D72]">was {inr(p.regular_price)}</span></span> },
          { key: "sched", label: "Schedule (IST)", render: (p) => <span className="text-[12px] text-[#4B5E53]">{p.deal_start_at || p.deal_end_at ? `${fmtIst(p.deal_start_at)} → ${fmtIst(p.deal_end_at)}` : "Always / Midnight IST"}</span> },
          { key: "st", label: "State", render: (p) => <Pill tone={p.deal?.live ? "success" : "neutral"}>{p.deal?.status || (p.deal_visible ? "visible" : "hidden")}</Pill> },
          { key: "vis", label: "Visible", render: (p) => <Switch checked={!!p.deal_visible} onCheckedChange={(v) => act(() => sapi.put(`/admin/deals/${p.slug}`, { deal_visible: v }), v ? "Deal shown" : "Deal hidden")} data-testid={`deal-visible-${p.slug}`} /> },
          { key: "a", label: "", render: (p) => (
            <div className="flex items-center gap-1">
              <Button size="sm" variant="ghost" onClick={() => openEdit(p)} data-testid={`deal-edit-${p.slug}`}><Pencil className="h-4 w-4" /></Button>
              <Button size="sm" variant="ghost" onClick={() => setRm(p)} data-testid={`deal-remove-${p.slug}`}><Trash2 className="h-4 w-4 text-[#B91C1C]" /></Button>
            </div>
          ) },
        ]} />
      </Panel>
      <Dialog open={!!modal} onOpenChange={(o) => !o && setModal(null)}>
        <DialogContent className="studio-root max-w-lg" data-testid="deal-dialog">
          <DialogHeader><DialogTitle className="st-serif">{modal?.mode === "edit" ? `Edit deal · ${modal.name}` : "Add a deal"}</DialogTitle></DialogHeader>
          {modal && <div className="grid gap-3 sm:grid-cols-2">
            {modal.mode === "add" && (
              <div className="sm:col-span-2">
                <Field label="Product">
                  <Select value={modal.slug} onValueChange={(v) => setModal({ ...modal, slug: v })}>
                    <SelectTrigger data-testid="deal-product-select"><SelectValue placeholder="Choose a product" /></SelectTrigger>
                    <SelectContent className="max-h-72">{data?.candidates?.map((c) => <SelectItem key={c.slug} value={c.slug}>{c.name} · {inr(c.price)}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
              </div>
            )}
            <Field label="Discount % (off MRP)"><Input type="number" min={1} max={90} value={modal.deal_discount} onChange={(e) => setModal({ ...modal, deal_discount: e.target.value })} data-testid="deal-discount-input" /></Field>
            <Field label="Deal badge"><Input value={modal.deal_badge} onChange={(e) => setModal({ ...modal, deal_badge: e.target.value })} placeholder="Flash Deal" data-testid="deal-badge-input" /></Field>
            <Field label="Deal stock cap" hint="Leave empty for unlimited"><Input type="number" min={0} value={modal.deal_stock} onChange={(e) => setModal({ ...modal, deal_stock: e.target.value, clear_stock: false })} placeholder="Unlimited" data-testid="deal-stock-input" /></Field>
            <div className="flex items-end pb-1"><Button type="button" variant="outline" size="sm" onClick={() => setModal({ ...modal, deal_stock: "", clear_stock: true })} data-testid="deal-clear-stock">Clear stock cap</Button></div>
            <Field label="Start time (IST)"><Input type="datetime-local" value={modal.deal_start_at} onChange={(e) => setModal({ ...modal, deal_start_at: e.target.value, clear_dates: false })} data-testid="deal-start-input" /></Field>
            <Field label="End time (IST)"><Input type="datetime-local" value={modal.deal_end_at} onChange={(e) => setModal({ ...modal, deal_end_at: e.target.value, clear_dates: false })} data-testid="deal-end-input" /></Field>
            <div className="sm:col-span-2"><Button type="button" variant="outline" size="sm" onClick={() => setModal({ ...modal, deal_start_at: "", deal_end_at: "", clear_dates: true })} data-testid="deal-clear-dates">Clear start/end dates</Button></div>
          </div>}
          <DialogFooter><Button variant="outline" onClick={() => setModal(null)}>Cancel</Button>
            <Button className={btnPrimary} disabled={modal?.mode === "add" && !modal?.slug} onClick={saveModal} data-testid="deal-save">{modal?.mode === "edit" ? "Save deal" : "Add deal"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={!!rm} onOpenChange={(o) => !o && setRm(null)} title={`End the deal on ${rm?.name}?`} description="The product stays in the catalogue at its regular price." confirmLabel="End deal" destructive
        onConfirm={() => act(() => sapi.delete(`/admin/deals/${rm.slug}`), "Deal ended").then(() => setRm(null))} testid="deal-remove-dialog" />
    </>
  );
}
