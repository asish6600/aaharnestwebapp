import { useState, useEffect } from "react";
import { track, itemOf } from "@/lib/analytics";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Search as SearchIcon, X } from "lucide-react";
import api, { inr } from "@/lib/api";
import { useLangNavigate } from "@/components/LangLink";
import { ProductImg } from "@/components/ProductImg";

const EMPTY = { products: [], recipes: [], articles: [], did_you_mean: null };
const MATCH_LABEL = { alias: "Also known as", local: "Local name", category: "From category" };

export function SearchDialog({ open, onOpenChange, initialQuery = "" }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState(EMPTY);
  const [loading, setLoading] = useState(false);
  const navigate = useLangNavigate();
  const term = q.trim();

  useEffect(() => { if (open && initialQuery) setQ(initialQuery); }, [open, initialQuery]);

  useEffect(() => {
    if (term.length < 2) { setRes(EMPTY); setLoading(false); return; }
    setLoading(true);
    const id = setTimeout(async () => {
      try { const { data } = await api.get(`/search?q=${encodeURIComponent(term)}`); setRes({ ...EMPTY, ...data }); track("search", { search_term: term }); }
      catch { setRes(EMPTY); } finally { setLoading(false); }
    }, 250);
    return () => clearTimeout(id);
  }, [term]);

  const go = (to) => { onOpenChange(false); setQ(""); navigate(to); };
  const nameHits = res.products.filter((p) => p.match_type !== "category");
  const catHits = res.products.filter((p) => p.match_type === "category");
  const none = term.length >= 2 && !loading && res.products.length === 0 && res.recipes.length === 0 && res.articles.length === 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[8%] w-[calc(100%-1.5rem)] max-w-xl translate-y-0 gap-0 overflow-hidden rounded-2xl bg-[#F8F6EF] p-0" data-testid="search-dialog">
        <DialogTitle className="sr-only">Search AaharNest</DialogTitle>
        <div className="flex items-center gap-3 border-b border-[#E5E1D4] px-4 py-3">
          <SearchIcon className="h-5 w-5 shrink-0 text-[#174B36]" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} data-testid="search-input" enterKeyHint="search"
            onKeyDown={(e) => { if (e.key === "Enter" && term.length >= 2) go(`/shop?q=${encodeURIComponent(term)}`); }}
            placeholder="Search millets, rice, spices..." className="w-full bg-transparent text-[16px] text-[#203B2C] outline-none placeholder:text-[#637465]/70" />
          {q && <button onClick={() => setQ("")} aria-label="Clear search" data-testid="search-clear" className="mr-6 text-[#637465]"><X className="h-4 w-4" /></button>}
        </div>
        <div className="max-h-[60vh] overflow-y-auto p-2">
          {term.length < 2 && (
            <p className="px-3 py-6 text-center text-sm text-[#637465]" data-testid="search-hint">Type a product name — for example Ragi, Mustard Oil or Moong Dal.</p>
          )}
          {none && (
            <div className="px-4 py-8 text-center" data-testid="search-empty">
              <p className="font-serif text-lg text-[#203B2C]">No matching products found.</p>
              <p className="mt-1 text-sm text-[#637465]">Try another product name or browse our categories.</p>
              {res.did_you_mean && (
                <button onClick={() => setQ(res.did_you_mean)} data-testid="search-did-you-mean" className="mt-3 text-sm font-700 text-[#174B36] underline">Did you mean “{res.did_you_mean}”?</button>
              )}
              <div className="mt-4"><button onClick={() => go("/categories")} data-testid="search-empty-categories" className="rounded-full bg-[#174B36] px-4 py-2 text-sm font-700 text-white">Browse categories</button></div>
            </div>
          )}
          {nameHits.length > 0 && <Group label="Products">
            {nameHits.map((p) => (
              <Row key={p.slug} onClick={() => go(`/product/${p.slug}`)} testid={`search-product-${p.slug}`} p={p} img={p.image} title={p.name}
                sub={[MATCH_LABEL[p.match_type], (p.pack_sizes || []).join(" · ")].filter(Boolean).join(" — ")} meta={inr(p.price)} />
            ))}
          </Group>}
          {catHits.length > 0 && <Group label="Related by category">
            {catHits.map((p) => (
              <Row key={p.slug} onClick={() => go(`/product/${p.slug}`)} testid={`search-product-${p.slug}`} p={p} img={p.image} title={p.name} sub={(p.pack_sizes || []).join(" · ")} meta={inr(p.price)} />
            ))}
          </Group>}
          {res.products.length > 0 && (
            <button onClick={() => go(`/shop?q=${encodeURIComponent(term)}`)} data-testid="search-see-all"
              className="mb-2 mt-1 w-full rounded-xl bg-[#174B36] px-4 py-2.5 text-sm font-700 text-white">See all {res.products.length} results for “{term}”</button>
          )}
          {res.recipes.length > 0 && <Group label="Recipes">
            {res.recipes.map((r) => <Row key={r.slug} onClick={() => go(`/recipes/${r.slug}`)} testid={`search-recipe-${r.slug}`} img={r.image} title={r.title} meta={`${r.minutes} min`} />)}
          </Group>}
          {res.articles.length > 0 && <Group label="Articles">
            {res.articles.map((a) => <Row key={a.slug} onClick={() => go(`/articles/${a.slug}`)} testid={`search-article-${a.slug}`} img={a.image} title={a.title} meta={a.category} />)}
          </Group>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Group({ label, children }) {
  return (
    <div className="mb-2">
      <p className="px-3 py-1 text-[11px] font-700 uppercase tracking-[0.14em] text-[#637465]">{label}</p>
      {children}
    </div>
  );
}
function Row({ onClick, img, p, title, sub, meta, testid }) {
  return (
    <button onClick={onClick} data-testid={testid} className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors duration-150 hover:bg-white active:bg-white">
      {p ? (
        <ProductImg p={p} sizes="48px" alt="" loading="lazy" className="h-11 w-11 shrink-0 rounded-lg object-cover" />
      ) : (
        <img src={img} alt="" loading="lazy" decoding="async" className="h-11 w-11 shrink-0 rounded-lg object-cover" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-600 text-[#203B2C]">{title}</span>
        {sub && <span className="block truncate text-[12px] text-[#637465]">{sub}</span>}
      </span>
      <span className="shrink-0 text-sm font-600 text-[#174B36]">{meta}</span>
    </button>
  );
}
