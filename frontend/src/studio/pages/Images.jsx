import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload, Loader2, Check, X, RefreshCw, RotateCcw, Replace, ImageIcon, AlertTriangle, Stamp } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { sapi, apiError } from "@/studio/api";
import { PageHeader, Panel, FilterPills, Pill, Field, btnPrimary } from "@/studio/ui";

const B = process.env.REACT_APP_BACKEND_URL || "";
const abs = (u) => (u && u.startsWith("/api") ? `${B}${u}` : u);
const STATUS = [
  ["review,failed", "Needs review"],
  ["queued,processing", "Processing"],
  ["published", "Published"],
  ["rejected,superseded", "Rejected / replaced"],
  ["", "All"],
];
const POS = [
  ["bottom-right", "Bottom right"],
  ["bottom-left", "Bottom left"],
  ["top-right", "Top right"],
  ["top-left", "Top left"],
];

/* Private files need the staff session cookie, so they're fetched as blobs. */
function PrivateImg({ id, kind, className }) {
  const [url, setUrl] = useState(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let u;
    sapi
      .get(`/studio/images/${id}/file/${kind}`, { responseType: "blob" })
      .then((r) => {
        u = URL.createObjectURL(r.data);
        setUrl(u);
      })
      .catch(() => setErr(true));
    return () => u && URL.revokeObjectURL(u);
  }, [id, kind]);
  if (err) return <div className={`flex items-center justify-center bg-[#F4F6F4] text-[12px] text-[#6B7D72] ${className}`}>Not available</div>;
  return url ? <img src={url} alt={kind} className={className} /> : <div className={`animate-pulse bg-[#EDF2EE] ${className}`} />;
}

function UploadPanel({ onDone }) {
  const [slug, setSlug] = useState("");
  const [primary, setPrimary] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  const { data: products } = useQuery({
    queryKey: ["studio", "img-products"],
    queryFn: async () => {
      const pages = await Promise.all(
        [1, 2, 3].map((pg) => sapi.get(`/studio/products?page_size=100&page=${pg}`).then((r) => r.data.items || []).catch(() => []))
      );
      return pages.flat();
    },
  });
  const send = async (files, allowDup = false) => {
    const fd = new FormData();
    fd.append("product_slug", slug);
    fd.append("allow_duplicate", allowDup);
    fd.append("as_primary", primary);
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
        const info = res
          .filter((r) => r.status === "duplicate")
          .map((r) => `${r.file} (${r.duplicates[0].match} — ${r.duplicates[0].products.join(", ")})`)
          .join("\n");
        if (window.confirm(`These look like duplicates of existing images:\n${info}\n\nUpload them anyway?`)) {
          const again = await send(dups, true);
          toast.success(`${queued + again.filter((r) => r.status === "queued").length} image(s) processed into review`);
        } else if (queued) toast.success(`${queued} image(s) processed into review`);
      } else if (queued) toast.success(`${queued} image(s) processed into review`);
      onDone();
    } catch (er) {
      toast.error(apiError(er));
    } finally {
      setBusy(false);
    }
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

function WatermarkPanel({ onDone }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["studio", "wm"], queryFn: () => sapi.get("/studio/images/settings/watermark").then((r) => r.data) });
  const [d, setD] = useState(null);
  const v = d || data;
  if (!v) return null;
  const save = async () => {
    try {
      await sapi.put("/studio/images/settings/watermark", { position: v.position, scale: Number(v.scale), opacity: Number(v.opacity) });
      setD(null);
      qc.invalidateQueries({ queryKey: ["studio", "wm"] });
      toast.success("Watermark settings saved");
    } catch (e) {
      toast.error(apiError(e));
    }
  };
  const regen = async () => {
    if (!window.confirm("Re-render every published image with the current watermark? New versions will wait for approval; live images stay until approved.")) return;
    try {
      const { data: r } = await sapi.post("/studio/images/regenerate-watermarks");
      toast.success(`${r.queued} image(s) queued`);
      onDone();
    } catch (e) {
      toast.error(apiError(e));
    }
  };
  const backfill = async () => {
    if (!window.confirm("Process unimported legacy catalogue images? Each one is enhanced, resized and waits for approval — live images don't change until you approve.")) return;
    try {
      const { data: r } = await sapi.post("/studio/images/backfill");
      toast.success(`${r.queued} existing image(s) queued`);
      onDone();
    } catch (e) {
      toast.error(apiError(e));
    }
  };
  return (
    <Panel className="p-4" testid="watermark-panel">
      <p className="flex items-center gap-1.5 font-semibold"><Stamp className="h-4 w-4" />Watermark (central) · v{v.version}</p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Field label="Position">
          <Select value={v.position} onValueChange={(x) => setD({ ...v, position: x })}>
            <SelectTrigger className="w-[160px]" data-testid="wm-position"><SelectValue /></SelectTrigger>
            <SelectContent>{POS.map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        <Field label={`Size ×${Number(v.scale).toFixed(1)}`}>
          <input type="range" min="0.6" max="1.6" step="0.1" value={v.scale} onChange={(e) => setD({ ...v, scale: e.target.value })} data-testid="wm-scale" />
        </Field>
        <Field label={`Opacity ${Math.round(v.opacity * 100)}%`}>
          <input type="range" min="0.65" max="0.8" step="0.01" value={v.opacity} onChange={(e) => setD({ ...v, opacity: e.target.value })} data-testid="wm-opacity" />
        </Field>
        <Button variant="outline" disabled={!d} onClick={save} data-testid="wm-save">Save</Button>
        <Button variant="outline" onClick={regen} data-testid="wm-regenerate-all"><RefreshCw className="mr-1.5 h-4 w-4" />Regenerate published</Button>
        <Button variant="outline" onClick={backfill} data-testid="images-backfill"><ImageIcon className="mr-1.5 h-4 w-4" />Process existing catalogue images</Button>
      </div>
    </Panel>
  );
}

function ReviewDialog({ id, onClose, onChanged }) {
  const { data: r, refetch } = useQuery({
    queryKey: ["studio", "image", id],
    queryFn: () => sapi.get(`/studio/images/${id}`).then((x) => x.data),
    enabled: !!id,
    refetchInterval: (q) => (["queued", "processing"].includes(q.state.data?.status) ? 4000 : false),
  });
  const [wm, setWm] = useState(null);
  const repl = useRef(null);
  if (!id) return null;
  const cur = r?.versions?.find((v) => v.n === r.current_version);
  const act = async (fn, msg) => {
    try {
      await fn();
      toast.success(msg);
      refetch();
      onChanged();
    } catch (e) {
      toast.error(apiError(e));
    }
  };
  const post = (p, body = {}) => sapi.post(`/studio/images/${id}/${p}`, body);
  const busy = ["queued", "processing"].includes(r?.status);
  const d = cur?.derivatives || {};
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="studio-root max-h-[92vh] max-w-5xl overflow-y-auto" data-testid="image-review-dialog">
        <DialogHeader>
          <DialogTitle className="st-serif">
            {r?.product_names?.join(", ") || r?.product_slugs?.join(", ") || "Image"} <Pill>{r?.status}</Pill>
            {r?.published_version ? <Pill>live: v{r.published_version}</Pill> : null}
          </DialogTitle>
        </DialogHeader>
        {!r ? <Loader2 className="h-5 w-5 animate-spin" /> : (
          <div className="space-y-4">
            {r.error && <p className="flex items-center gap-1.5 rounded-lg bg-red-50 p-2 text-[13px] text-red-700" data-testid="image-error"><AlertTriangle className="h-4 w-4" />{r.error}</p>}
            {busy && <p className="flex items-center gap-2 text-[13px]"><Loader2 className="h-4 w-4 animate-spin" />Processing… this view refreshes automatically.</p>}
            {(cur?.quality?.flags || []).length > 0 && (
              <ul className="rounded-lg bg-amber-50 p-2 text-[12.5px] text-amber-800" data-testid="image-flags">{cur.quality.flags.map((f) => <li key={f}>• {f}</li>)}</ul>
            )}
            <div className="grid gap-3 md:grid-cols-3">
              <figure><figcaption className="mb-1 text-[12px] font-semibold">Original (private)</figcaption><PrivateImg id={id} kind="original" className="aspect-square w-full rounded-lg bg-[#F4F6F4] object-contain" /></figure>
              <figure>
                <figcaption className="mb-1 text-[12px] font-semibold">Enhanced ({r.enhancement?.mode || "—"})</figcaption>
                {r.has_enhanced ? <PrivateImg id={id} kind="enhanced" className="aspect-square w-full rounded-lg bg-[#F4F6F4] object-contain" />
                  : <div className="flex aspect-square items-center justify-center rounded-lg bg-[#F4F6F4] text-[12px]">{r.enhancement?.mode === "original" ? "No enhancement (original)" : "—"}</div>}
              </figure>
              <figure>
                <figcaption className="mb-1 text-[12px] font-semibold">Processed v{cur?.n || "—"}</figcaption>
                {d["1200_webp"] ? <img src={abs(d["1200_webp"])} alt="watermarked" className="aspect-square w-full rounded-lg object-contain" data-testid="image-watermarked" /> : <div className="aspect-square rounded-lg bg-[#F4F6F4]" />}
              </figure>
            </div>
            {d["400_webp"] && (
              <div className="flex flex-wrap gap-4">
                <div>
                  <p className="mb-1 text-[12px] font-semibold">Product card preview</p>
                  <div className="w-44 overflow-hidden rounded-2xl border bg-white" data-testid="image-card-preview">
                    <img src={abs(d["400_webp"])} alt="" className="aspect-square w-full object-cover" />
                    <div className="p-2 text-[12px] font-semibold">{r.product_names?.[0]}</div>
                  </div>
                </div>
                <div>
                  <p className="mb-1 text-[12px] font-semibold">Product page preview</p>
                  <div className="w-72 overflow-hidden rounded-2xl border bg-white" data-testid="image-pdp-preview"><img src={abs(d["800_webp"])} alt="" className="aspect-square w-full object-contain" /></div>
                </div>
                <div>
                  <p className="mb-1 text-[12px] font-semibold">Wide / thumbnail</p>
                  <img src={abs(d["l1200_webp"])} alt="" className="w-64 rounded-lg border" />
                  <img src={abs(d["160_webp"])} alt="" className="mt-2 h-12 w-12 rounded border" />
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-end gap-2 border-t pt-3">
              <Button className={btnPrimary} disabled={busy || !cur} onClick={() => act(() => post("approve", { version: cur.n }), "Approved & published")} data-testid="image-approve"><Check className="mr-1.5 h-4 w-4" />Approve & publish</Button>
              <Button variant="outline" disabled={busy} onClick={() => act(() => post("regenerate"), "Re-enhanced from original")} data-testid="image-regenerate"><RefreshCw className="mr-1.5 h-4 w-4" />Regenerate enhancement</Button>
              <Button variant="outline" disabled={busy || !r.original_meta} onClick={() => act(() => post("restore-original"), "Restored original photo")} data-testid="image-restore-original"><RotateCcw className="mr-1.5 h-4 w-4" />Restore original</Button>
              {r.status === "failed" && <Button variant="outline" onClick={() => act(() => post("retry"), "Retrying")} data-testid="image-retry">Retry</Button>}
              <input ref={repl} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; const fd = new FormData(); fd.append("file", f); act(() => sapi.post(`/studio/images/${id}/replace`, fd), "Replacement uploaded — open Needs review to approve"); }} data-testid="image-replace-input" />
              <Button variant="outline" onClick={() => repl.current?.click()} data-testid="image-replace"><Replace className="mr-1.5 h-4 w-4" />Replace image</Button>
              <Button variant="outline" className="text-red-700" disabled={busy} onClick={() => { const reason = window.prompt("Reason for rejecting?") ?? null; if (reason !== null) act(() => post("reject", { reason }), "Rejected"); }} data-testid="image-reject"><X className="mr-1.5 h-4 w-4" />Reject</Button>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Watermark position (this image)">
                <Select value={(wm || cur?.watermark || {}).position || "bottom-right"} onValueChange={(x) => setWm({ ...(wm || cur?.watermark || {}), position: x })}>
                  <SelectTrigger className="w-[160px]" data-testid="image-wm-position"><SelectValue /></SelectTrigger>
                  <SelectContent>{POS.map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field label={`Size ×${Number((wm || cur?.watermark || {}).scale || 1).toFixed(1)}`}>
                <input type="range" min="0.6" max="1.6" step="0.1" value={(wm || cur?.watermark || {}).scale || 1} onChange={(e) => setWm({ ...(wm || cur?.watermark || {}), scale: Number(e.target.value) })} data-testid="image-wm-scale" />
              </Field>
              <Button variant="outline" disabled={!wm || busy} onClick={() => act(() => post("watermark", { position: wm.position || "bottom-right", scale: Number(wm.scale || 1) }), "Re-rendering watermark")} data-testid="image-wm-apply">Apply to this image</Button>
            </div>
            <div className="border-t pt-3">
              <p className="mb-2 text-[13px] font-semibold">Version history</p>
              <ul className="space-y-1.5 text-[12.5px]" data-testid="image-versions">
                {[...(r.versions || [])].reverse().map((v) => (
                  <li key={v.n} className="flex flex-wrap items-center gap-2">
                    <img src={abs(v.derivatives?.["160_webp"])} alt="" className="h-9 w-9 rounded border" />
                    <span>v{v.n} · {v.kind} · {v.enhancement_mode} ({v.enhancement_version}) · {v.watermark_version ? `watermark v${v.watermark_version}` : "packshot"} · {new Date(v.created_at).toLocaleString()}</span>
                    <Pill>{r.published_version === v.n ? "published" : v.status}</Pill>
                    {r.published_version !== v.n && ["approved", "superseded", "ready"].includes(v.status) && (
                      <Button size="sm" variant="ghost" onClick={() => act(() => post("approve", { version: v.n }), `v${v.n} published`)} data-testid={`image-restore-version-${v.n}`}>Publish this version</Button>
                    )}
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
  const [status, setStatus] = useState("review,failed");
  const [open, setOpen] = useState(null);
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["studio", "images", status],
    queryFn: () => sapi.get(`/studio/images?status=${status}`).then((r) => r.data),
    refetchInterval: 6000,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["studio", "images"] });
  const s = data?.stats || {};
  return (
    <>
      <PageHeader overline="Catalogue" title="Product Images" desc="Every photo is enhanced, resized and watermarked centrally. Originals stay private and are never overwritten; nothing goes live until approved." />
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
                    {v?.derivatives?.["400_webp"] ? <img src={abs(v.derivatives["400_webp"])} alt="" className="aspect-square w-full object-cover" />
                      : <div className="flex aspect-square items-center justify-center bg-[#F4F6F4]">{["queued", "processing"].includes(r.status) ? <Loader2 className="h-5 w-5 animate-spin" /> : <AlertTriangle className="h-5 w-5 text-red-600" />}</div>}
                    <div className="p-2">
                      <p className="line-clamp-1 text-[12px] font-semibold">{r.product_names?.join(", ") || r.product_slugs?.join(", ")}</p>
                      <p className="text-[11px] text-[#6B7D72]">{r.status}{r.published_version ? ` · live v${r.published_version}` : ""}{r.flags?.length ? ` · ${r.flags.length} flag(s)` : ""}</p>
                    </div>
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
