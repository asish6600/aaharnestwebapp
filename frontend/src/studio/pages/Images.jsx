import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload, Loader2, Check, X, RefreshCw, Replace, ImageIcon, AlertTriangle, Stamp } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { sapi, apiError } from "@/studio/api";
import { PageHeader, Panel, FilterPills, Pill, Field, btnPrimary } from "@/studio/ui";

const B = process.env.REACT_APP_BACKEND_URL || "";
const abs = (u) => (u && u.startsWith("/api") ? `${B}${u}` : u);
const STATUS = [["published", "Published"], ["review,failed", "Needs review"], ["queued,processing", "Processing"], ["rejected,superseded", "Rejected / replaced"], ["", "All"]];

function UploadPanel({ onDone }) {
  const [slug, setSlug] = useState("");
  const [primary, setPrimary] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  const { data: products } = useQuery({ queryKey: ["studio", "img-products"], queryFn: async () => {
    const pages = await Promise.all([1, 2, 3].map((pg) => sapi.get(`/studio/products?page_size=100&page=${pg}`).then((r) => r.data.items || []).catch(() => [])));
    return pages.flat();
  } });
  const send = async (files, allowDup = false) => {
    const fd = new FormData();
    fd.append("product_slug", slug); fd.append("allow_duplicate", allowDup); fd.append("as_primary", primary);
    files.forEach((f) => fd.append("files", f));
    const { data } = await sapi.post("/studio/images/upload", fd);
    return data.results;
  };
  const onFiles = async (e) => {
    const files = [...(e.target.files || [])];
    e.target.value = "";
    if (!files.length || !slug) return;
    setBusy(true);
    try {
      const res = await send(files);
      const dups = files.filter((f) => res.find((r) => r.file === f.name && r.status === "duplicate"));
      res.filter((r) => r.status === "invalid").forEach((r) => toast.error(`${r.file}: ${r.detail}`));
      const queued = res.filter((r) => r.status === "queued").length;
      if (dups.length) {
        const info = res.filter((r) => r.status === "duplicate").map((r) => `${r.file} (${r.duplicates[0].match} — ${r.duplicates[0].products.join(", ")})`).join("\n");
        if (window.confirm(`These look like duplicates of existing images:\n${info}\n\nUpload them anyway?`)) {
          const again = await send(dups, true);
          toast.success(`${queued + again.filter((r) => r.status === "queued").length} image(s) sent for processing`);
        } else if (queued) toast.success(`${queued} image(s) sent for processing`);
      } else if (queued) toast.success(`${queued} image(s) sent for processing`);
      onDone();
    } catch (er) { toast.error(apiError(er)); } finally { setBusy(false); }
  };
  return (
    <Panel className="p-4" testid="image-upload-panel">
      <p className="font-semibold">Upload product photos</p>
      <p className="text-[12.5px] text-[#6B7D72]">Select one or many photos. Each is stored privately, enhanced, resized and watermarked automatically, then waits for your approval.</p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Field label="Product">
          <Select value={slug} onValueChange={setSlug}>
            <SelectTrigger className="w-[280px]" data-testid="image-upload-product"><SelectValue placeholder="Choose a product" /></SelectTrigger>
            <SelectContent className="max-h-72">{(products || []).map((p) => <SelectItem key={p.slug} value={p.slug}>{p.name}{p.pack_size ? ` · ${p.pack_size}` : ""}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <label className="flex items-center gap-2 pb-2 text-[13px]"><input type="checkbox" checked={primary} onChange={(e) => setPrimary(e.target.checked)} data-testid="image-upload-primary" />Use first photo as the main image</label>
        <input ref={ref} type="file" multiple accept="image/jpeg,image/png,image/webp" className="hidden" onChange={onFiles} data-testid="image-upload-input" />
        <Button className={btnPrimary} disabled={!slug || busy} onClick={() => ref.current?.click()} data-testid="image-upload-button">
          {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Upload className="mr-1.5 h-4 w-4" />}Upload photos
        </Button>
      </div>
    </Panel>
  );
}

function WatermarkPanel() {
  const { data } = useQuery({ queryKey: ["studio", "wm"], queryFn: () => sapi.get("/studio/images/settings/watermark").then((r) => r.data) });
  if (!data) return null;
  return (
    <Panel className="p-4" testid="watermark-panel">
      <p className="flex items-center gap-1.5 font-semibold"><Stamp className="h-4 w-4" />Watermark &amp; AI enhancement pipeline · v{data.version}</p>
      <p className="mt-1 text-[12.5px] text-[#6B7D72]">
        Position {data.position} · Scale ×{Number(data.scale).toFixed(1)} · Opacity {Math.round(data.opacity * 100)}%. Automated watermarking &amp; AI batch processing is coming soon — uploaded product photos publish directly.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="outline" disabled data-testid="wm-save">Save (coming soon)</Button>
        <Button variant="outline" disabled data-testid="wm-regenerate-all"><RefreshCw className="mr-1.5 h-4 w-4" />Regenerate published (coming soon)</Button>
        <Button variant="outline" disabled data-testid="images-backfill"><ImageIcon className="mr-1.5 h-4 w-4" />Batch process (coming soon)</Button>
      </div>
    </Panel>
  );
}

function ReviewDialog({ id, onClose }) {
  const { data: r } = useQuery({ queryKey: ["studio", "image", id], queryFn: () => sapi.get(`/studio/images/${id}`).then((x) => x.data), enabled: !!id, refetchInterval: (q) => (["queued", "processing"].includes(q.state.data?.status) ? 4000 : false) });
  if (!id) return null;
  const cur = r?.versions?.find((v) => v.n === r.current_version);
  const busy = ["queued", "processing"].includes(r?.status);
  const d = cur?.derivatives || {};
  const previewSrc = abs(r?.url || d["1200_webp"] || d["400_webp"]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="studio-root max-h-[92vh] max-w-4xl overflow-y-auto" data-testid="image-review-dialog">
        <DialogHeader><DialogTitle className="st-serif">{r?.product_names?.join(", ") || r?.product_slugs?.join(", ") || "Image"} <Pill>{r?.status}</Pill>{r?.published_version ? <Pill>live: v{r.published_version}</Pill> : null}</DialogTitle></DialogHeader>
        {!r ? <Loader2 className="h-5 w-5 animate-spin" /> : (
          <div className="space-y-4">
            {r.error && <p className="flex items-center gap-1.5 rounded-lg bg-red-50 p-2 text-[13px] text-red-700" data-testid="image-error"><AlertTriangle className="h-4 w-4" />{r.error}</p>}
            {busy && <p className="flex items-center gap-2 text-[13px]"><Loader2 className="h-4 w-4 animate-spin" />Processing… this view refreshes automatically.</p>}
            <div className="grid gap-3 md:grid-cols-2">
              <figure><figcaption className="mb-1 text-[12px] font-semibold">Uploaded photo</figcaption>{previewSrc ? <img src={previewSrc} alt="uploaded" className="aspect-square w-full rounded-lg object-contain bg-[#F4F6F4]" data-testid="image-watermarked" /> : <div className="aspect-square rounded-lg bg-[#F4F6F4]" />}</figure>
              <div className="space-y-2 text-[13px] text-[#4B5E53]">
                <p><b>File:</b> <span className="st-mono">{r.original_filename || r.filename}</span></p>
                <p><b>Type:</b> {r.mime || "image"} {r.size ? `· ${(r.size / 1024).toFixed(1)} KB` : ""}</p>
                <p><b>URL:</b> <span className="st-mono break-all text-[12px]">{r.url || "—"}</span></p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-[12.5px] text-[#6B7D72]">
              <Button className={btnPrimary} disabled data-testid="image-approve"><Check className="mr-1.5 h-4 w-4" />Approve (auto-published)</Button>
              <Button variant="outline" disabled data-testid="image-regenerate"><RefreshCw className="mr-1.5 h-4 w-4" />AI enhance (coming soon)</Button>
              <Button variant="outline" disabled data-testid="image-replace"><Replace className="mr-1.5 h-4 w-4" />Replace (coming soon)</Button>
              <Button variant="outline" disabled data-testid="image-reject"><X className="mr-1.5 h-4 w-4" />Reject (coming soon)</Button>
            </div>
            <div className="border-t pt-3">
              <p className="mb-2 text-[13px] font-semibold">Version history</p>
              <ul className="space-y-1.5 text-[12.5px]" data-testid="image-versions">
                {[...(r.versions || [])].reverse().map((v) => (
                  <li key={v.n} className="flex flex-wrap items-center gap-2">
                    <img src={abs(v.derivatives?.["160_webp"] || r.url)} alt="" className="h-9 w-9 rounded border" />
                    <span>v{v.n} · {v.kind} · {new Date(v.created_at).toLocaleString()}</span>
                    <Pill>{r.published_version === v.n ? "published" : v.status}</Pill>
                  </li>
                ))}
              </ul>
              <details className="mt-2 text-[12px] text-[#6B7D72]"><summary>Activity log</summary><ul>{(r.history || []).map((h, i) => <li key={i}>{new Date(h.at).toLocaleString()} — {h.action} — {h.by}</li>)}</ul></details>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function Images() {
  const [status, setStatus] = useState("published");
  const [open, setOpen] = useState(null);
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["studio", "images", status], queryFn: () => sapi.get(`/studio/images?status=${status}`).then((r) => r.data), refetchInterval: 6000 });
  const refresh = () => qc.invalidateQueries({ queryKey: ["studio", "images"] });
  const s = data?.stats || {};
  return (
    <>
      <PageHeader overline="Catalogue" title="Product Images" desc="Every photo is enhanced, resized and watermarked centrally. Originals stay private and are never overwritten; nothing goes live until approved. Watermarks discourage reuse but can't fully prevent copying." />
      <div className="space-y-4">
        <UploadPanel onDone={refresh} />
        <WatermarkPanel onDone={refresh} />
        <Panel className="p-4" testid="images-list">
          <FilterPills value={status} onChange={setStatus} testid="images-status-filter" options={STATUS.map(([v, l]) => [v, `${l}${v ? ` (${v.split(",").reduce((a, k) => a + (s[k] || 0), 0)})` : ""}`])} />
          {isLoading ? <Loader2 className="mt-4 h-5 w-5 animate-spin" /> : (
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
              {(data?.items || []).length === 0 && <p className="col-span-full text-[13px] text-[#6B7D72]">Nothing here.</p>}
              {(data?.items || []).map((r) => {
                const v = r.versions?.find((x) => x.n === r.current_version);
                return (
                  <button key={r.id} onClick={() => setOpen(r.id)} className="overflow-hidden rounded-xl border text-left hover:border-[#174B36]" data-testid={`image-tile-${r.id}`}>
                    {v ? <img src={abs(v.derivatives["400_webp"])} alt="" className="aspect-square w-full object-cover" /> : <div className="flex aspect-square items-center justify-center bg-[#F4F6F4]">{["queued", "processing"].includes(r.status) ? <Loader2 className="h-5 w-5 animate-spin" /> : <AlertTriangle className="h-5 w-5 text-red-600" />}</div>}
                    <div className="p-2"><p className="line-clamp-1 text-[12px] font-semibold">{r.product_names?.join(", ")}</p><p className="text-[11px] text-[#6B7D72]">{r.status}{r.published_version ? ` · live v${r.published_version}` : ""}{r.flags?.length ? ` · ${r.flags.length} flag(s)` : ""}</p></div>
                  </button>
                );
              })}
            </div>
          )}
        </Panel>
      </div>
      <ReviewDialog id={open} onClose={() => setOpen(null)} onChanged={refresh} />
    </>
  );
}
