import { useEffect, useMemo, useState } from "react";
import { PRODUCT_GRID } from "@/components/product/ProductCard";
import { useParams } from "react-router-dom";
import { Lock, Clock, Users, ChefHat, Bookmark, Leaf, Search, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import api, { apiError } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useAuth } from "@/context/AuthContext";
import { Container, Section, SectionHeading, GridSkeleton, PageLoader, useSEO, GreenBtn, OutlineBtn } from "@/components/common";
import { siteOrigin } from "@/lib/siteOrigin";
import { RecipeCard, ProductCard } from "@/components/cards";
import { AuthForm } from "@/components/AuthForm";
import { LangLink, useLangNavigate } from "@/components/LangLink";

const MEAL_GROUPS = [
  ["Breakfast", "Sunrise", "Pitha, chuda and ghuguni — how Odisha actually starts the day."],
  ["Lunch", "Madhyahna", "Pakhala, dalma and the greens that make up the everyday Odia plate."],
  ["Dinner", "Ratri", "Light, low-oil evening cooking — santula, besara and temple-style khechedi."],
  ["Snacks", "Jalakhia", "Pitha and prasad sweets made for festivals and long afternoons."],
];

/* Odia festivals that have real pithas, prasad or seasonal preparations in our collection.
   The `match` function returns true when a recipe's festive/tags/notes genuinely reference the
   festival — we never label a recipe with a festival it does not belong to. */
const FESTIVAL_COLLECTIONS = [
  { key: "raja", name: "Raja Parba", odia: "Raja", season: "June",
    note: "The three-day monsoon celebration — podo pitha, chhena poda and the sweets girls carry on the swings.",
    match: (r) => /raja/i.test(r.festive || "") || (r.tags || []).some((t) => /raja/i.test(t)) },
  { key: "pana-sankranti", name: "Pana Sankranti", odia: "Maha Bisuba", season: "April",
    note: "Odia new year — chatua pana, bela pana and the first cooling drinks of summer.",
    match: (r) => /pana sankranti|maha bisuba/i.test(r.festive || "")
      || ((r.tags || []).some((t) => /sankranti/i.test(t)) && (r.tags || []).some((t) => /pana|sattu/i.test(t))) },
  { key: "makar-sankranti", name: "Makar Sankranti", odia: "Makara", season: "January",
    note: "Harvest festival — til nadia ladoo and freshly pressed oils, offered on the chaula raja.",
    match: (r) => /makar/i.test(r.festive || "") || (r.tags || []).some((t) => /makar/i.test(t)) },
  { key: "lakshmi-puja", name: "Lakshmi Puja", odia: "Lakshmi Mangalbara", season: "October–November",
    note: "Thursday prasad for the household goddess — nadia ladoo, kheer and simple sweets.",
    match: (r) => /lakshmi/i.test(r.festive || "") || (r.tags || []).some((t) => /lakshmi|kartika/i.test(t)) },
  { key: "prathamastami", name: "Prathamastami", odia: "Prathamastami", season: "November",
    note: "The festival that marks the eldest child — enduri pitha steamed in a turmeric leaf.",
    match: (r) => /prathamastami/i.test(r.festive || "") || (r.tags || []).some((t) => /prathamastami/i.test(t)) },
];

/* Tiny helper: does the recipe mention this ingredient keyword anywhere in its ingredient list,
   tags, title or summary? Case-insensitive. Used by the "search recipes by ingredient" box. */
function recipeMatchesTerm(r, q) {
  if (!q) return true;
  const n = q.trim().toLowerCase();
  if (!n) return true;
  const haystack = [
    r.title, r.summary, ...(r.tags || []), ...(r.ingredients || []),
  ].filter(Boolean).join(" | ").toLowerCase();
  return haystack.includes(n);
}

const INGREDIENT_CHIPS = [
  "ragi", "moong dal", "mustard oil", "jaggery", "coconut", "sesame", "urad dal",
  "turmeric", "amla", "millet", "sattu", "poha", "panch phutana",
];

export function Recipes() {
  const { t } = useI18n();
  const { ready, isAuthed, refresh } = useAuth();
  const [recipes, setRecipes] = useState(null);
  const [preview, setPreview] = useState(0);
  const [meal, setMeal] = useState("All");
  const [healthyOnly, setHealthyOnly] = useState(false);
  const [query, setQuery] = useState("");
  const [festival, setFestival] = useState(null);
  useSEO({
    title: "Authentic Odia Recipes · AaharNest",
    description: "Traditional recipes from Odisha — chakuli pitha, ghuguni, dahi pakhala, dalma, santula, besara, khechedi, chhena poda — grouped by breakfast, lunch, dinner and snacks.",
  });

  useEffect(() => {
    if (!ready) return;
    if (isAuthed) api.get("/recipes").then((r) => setRecipes(r.data.recipes)).catch(() => setRecipes([]));
    else api.get("/recipes-count").then((r) => setPreview(r.data.count)).catch(() => {});
  }, [ready, isAuthed]);

  // Live festival-collection counts, computed from the actual loaded recipe set so an empty
  // festival never shows up as a card the user can tap and get nothing from.
  const festivalCounts = useMemo(() => {
    const all = recipes || [];
    return FESTIVAL_COLLECTIONS.map((f) => ({ ...f, count: all.filter(f.match).length }))
      .filter((f) => f.count > 0);
  }, [recipes]);

  if (!ready) return <PageLoader />;

  if (!isAuthed) return (
    <Section>
      <Container className="grid items-center gap-10 lg:grid-cols-2">
        <div>
          <Lock className="h-10 w-10 text-amber" />
          <h1 className="mt-4 font-serif text-3xl text-charcoal md:text-4xl">{t("recipes.gateTitle")}</h1>
          <p className="mt-4 max-w-lg text-charcoal/70">{t("recipes.gateBody")}</p>
          <p className="mt-3 text-sm font-600 text-forest">{preview > 0 ? `${preview} authentic Odia recipes waiting inside.` : ""}</p>
          <ul className="mt-5 space-y-2 text-sm text-charcoal/70">
            <li>• Traditional Odia cooking, grouped by breakfast, lunch, dinner and snacks</li>
            <li>• Festival collections — Raja, Pana Sankranti, Makar Sankranti, Lakshmi Puja</li>
            <li>• Search by ingredient to find a use for whatever is already in your pantry</li>
            <li>• Save your favourite recipes to your account</li>
          </ul>
        </div>
        <div className="flex justify-center"><AuthForm headingAs="h2" onSuccess={() => refresh()} /></div>
      </Container>
    </Section>
  );

  const all = recipes || [];
  const activeFestival = festival ? FESTIVAL_COLLECTIONS.find((f) => f.key === festival) : null;
  const shown = all.filter((r) =>
    (meal === "All" || r.category === meal)
    && (!healthyOnly || r.healthy)
    && (!activeFestival || activeFestival.match(r))
    && recipeMatchesTerm(r, query)
  );
  const groups = meal === "All" ? MEAL_GROUPS : MEAL_GROUPS.filter(([k]) => k === meal);
  const countFor = (k) => all.filter((r) =>
    r.category === k
    && (!healthyOnly || r.healthy)
    && (!activeFestival || activeFestival.match(r))
    && recipeMatchesTerm(r, query)
  ).length;

  return (
    <Section>
      <Container>
        <SectionHeading as="h1" eyebrow="Odia Kitchen"
          title="Authentic Recipes from Odisha"
          sub="Only Odia cooking — the pitha, dalma, pakhala and besara that belong to this state, grouped by the meal they are actually eaten at." />

        {/* FESTIVAL COLLECTIONS — only festivals with at least one real recipe appear here */}
        {festivalCounts.length > 0 && (
          <div className="mb-8" data-testid="festival-collections">
            <div className="mb-3 flex items-end justify-between gap-3">
              <div>
                <p className="inline-flex items-center gap-1.5 text-xs font-700 uppercase tracking-widest text-amber">
                  <Sparkles className="h-3.5 w-3.5" />Festival Collections
                </p>
                <h2 className="mt-1 font-serif text-xl text-charcoal">Cook with the Odia calendar</h2>
              </div>
              {activeFestival && (
                <button onClick={() => setFestival(null)} data-testid="festival-clear"
                  className="inline-flex items-center gap-1 rounded-full border border-sage/50 bg-white px-3 py-1 text-xs font-600 text-charcoal hover:bg-cream">
                  <X className="h-3 w-3" />Clear festival
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
              {festivalCounts.map((f) => {
                const on = festival === f.key;
                return (
                  <button key={f.key} onClick={() => setFestival(on ? null : f.key)}
                    data-testid={`festival-chip-${f.key}`} aria-pressed={on}
                    className={`group rounded-2xl border p-4 text-left transition-all duration-200 ${
                      on ? "border-forest bg-forest text-cream shadow-[0_8px_22px_rgba(23,74,53,0.2)]"
                         : "border-sage/40 bg-white hover:border-forest hover:-translate-y-0.5 hover:shadow-md"}`}>
                    <p className={`text-[10px] font-700 uppercase tracking-widest ${on ? "text-amber" : "text-amber"}`}>{f.season}</p>
                    <p className={`mt-1 font-serif text-lg leading-tight ${on ? "text-cream" : "text-charcoal"}`}>{f.name}</p>
                    <p className={`text-xs italic ${on ? "text-cream/70" : "text-forest/70"}`}>Odia: {f.odia}</p>
                    <p className={`mt-2 line-clamp-2 text-[11px] leading-relaxed ${on ? "text-cream/80" : "text-charcoal/60"}`}>{f.note}</p>
                    <p className={`mt-2 text-[11px] font-700 ${on ? "text-amber" : "text-forest"}`}>{f.count} {f.count === 1 ? "recipe" : "recipes"} →</p>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* SEARCH BY INGREDIENT */}
        <div className="mb-5 rounded-3xl border border-sage/30 bg-white p-4 shadow-sm" data-testid="recipe-search-panel">
          <label htmlFor="recipe-ingredient-search" className="flex items-center gap-2 text-xs font-700 uppercase tracking-widest text-forest">
            <Search className="h-3.5 w-3.5" />Find a recipe for what you already have
          </label>
          <div className="relative mt-2">
            <input id="recipe-ingredient-search" type="search"
              value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Try an ingredient — ragi, moong dal, mustard oil, jaggery…"
              data-testid="recipe-ingredient-input"
              className="w-full rounded-full border border-sage/50 bg-cream/40 px-5 py-2.5 pr-10 text-sm outline-none transition-colors focus:border-forest focus:bg-white" />
            {query && (
              <button onClick={() => setQuery("")} aria-label="Clear search" data-testid="recipe-search-clear"
                className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-charcoal/50 hover:bg-cream hover:text-forest">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5" data-testid="recipe-ingredient-chips">
            {INGREDIENT_CHIPS.map((c) => {
              const on = query.toLowerCase() === c;
              return (
                <button key={c} onClick={() => setQuery(on ? "" : c)} data-testid={`recipe-chip-${c.replace(/\s+/g, "-")}`}
                  className={`rounded-full px-3 py-1 text-xs font-600 transition-colors ${
                    on ? "bg-forest text-cream" : "bg-cream text-charcoal/70 ring-1 ring-sage/30 hover:bg-amber/20 hover:text-charcoal"}`}>
                  {c}
                </button>
              );
            })}
          </div>
        </div>

        {/* meal filter + healthy toggle */}
        <div className="mb-8 flex flex-wrap items-center gap-2" data-testid="recipe-filters">
          {["All", ...MEAL_GROUPS.map(([k]) => k)].map((k) => (
            <button key={k} onClick={() => setMeal(k)} data-testid={`recipe-meal-${k.toLowerCase()}`}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-600 transition-colors duration-200 ${
                meal === k ? "bg-forest text-cream" : "bg-white text-charcoal ring-1 ring-sage/40 hover:bg-cream"}`}>
              {k === "All" ? "All meals" : k}
              <span className={`text-[11px] ${meal === k ? "text-cream/70" : "text-charcoal/45"}`}>
                {k === "All" ? all.filter((r) => (!healthyOnly || r.healthy) && (!activeFestival || activeFestival.match(r)) && recipeMatchesTerm(r, query)).length : countFor(k)}
              </span>
            </button>
          ))}
          <button onClick={() => setHealthyOnly((v) => !v)} data-testid="recipe-healthy-toggle"
            className={`ml-auto inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-600 transition-colors duration-200 ${
              healthyOnly ? "bg-amber text-charcoal" : "bg-white text-charcoal ring-1 ring-sage/40 hover:bg-cream"}`}>
            <Leaf className="h-4 w-4" />Healthy only
          </button>
        </div>

        {activeFestival && (
          <p className="mb-4 inline-flex items-center gap-2 rounded-full bg-amber/15 px-4 py-1.5 text-xs font-600 text-charcoal" data-testid="festival-active-pill">
            <Sparkles className="h-3.5 w-3.5 text-amber" />Showing {shown.length} {activeFestival.name} recipe{shown.length === 1 ? "" : "s"}
          </p>
        )}
        {query && !activeFestival && (
          <p className="mb-4 text-xs text-charcoal/55" data-testid="recipe-search-count">{shown.length} recipe{shown.length === 1 ? "" : "s"} match “{query}”</p>
        )}

        {!recipes ? <GridSkeleton /> : shown.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-sage/50 bg-white/50 py-14 text-center text-sm text-charcoal/55"
            data-testid="recipes-empty">
            {query ? `No recipes mention “${query}” yet. Try a shorter word or a different ingredient.` : "No recipes match this filter yet. Try a different meal or turn off the healthy-only filter."}
          </p>
        ) : (
          <div className="space-y-14">
            {groups.map(([key, odia, blurb]) => {
              const items = shown.filter((r) => r.category === key);
              if (!items.length) return null;
              return (
                <div key={key} data-testid={`recipe-group-${key.toLowerCase()}`}>
                  <div className="mb-5 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-sage/30 pb-3">
                    <h2 className="font-serif text-2xl text-charcoal md:text-3xl">{key}</h2>
                    <span className="text-xs font-700 uppercase tracking-[0.2em] text-amber">{odia}</span>
                    <span className="text-xs text-charcoal/45">{items.length} {items.length === 1 ? "recipe" : "recipes"}</span>
                    <p className="w-full text-sm text-charcoal/60 md:w-auto md:flex-1 md:text-right">{blurb}</p>
                  </div>
                  <div className="grid grid-cols-2 gap-4 md:grid-cols-4 2xl:grid-cols-5">
                    {items.map((r) => <RecipeCard key={r.slug} r={r} />)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Container>
    </Section>
  );
}

export function RecipeDetail() {
  const { slug } = useParams();
  const [d, setD] = useState(null);
  const [saved, setSaved] = useState(false);
  const navigate = useLangNavigate();

  useEffect(() => { api.get(`/recipes/${slug}`).then((r) => setD(r.data)).catch(() => setD(false)); }, [slug]);
  useEffect(() => { api.get("/me/saved-recipes").then((r) => setSaved(r.data.saved.some((x) => x.slug === slug))).catch(() => {}); }, [slug]);
  useSEO(d && d.recipe ? {
    title: `${d.recipe.title} · AaharNest`, description: d.recipe.summary,
    jsonLd: { "@context": "https://schema.org", "@type": "Recipe", name: d.recipe.title, image: siteOrigin() + d.recipe.image, description: d.recipe.summary, recipeIngredient: d.recipe.ingredients, totalTime: d.recipe.total },
  } : {});

  if (d === null) return <PageLoader />;
  if (d === false) return <Section><Container><p>Recipe not found.</p></Container></Section>;
  const r = d.recipe;

  const toggleSave = async () => {
    try {
      if (saved) { await api.delete(`/me/saved-recipes/${slug}`); setSaved(false); toast("Removed from saved"); }
      else { await api.post("/me/saved-recipes", { recipe_slug: slug }); setSaved(true); toast.success("Saved"); }
    } catch (e) { toast.error(apiError(e)); }
  };

  return (
    <Section data-testid="recipe-detail"><Container className="max-w-4xl">
      <p className="text-xs font-700 uppercase tracking-widest text-amber">{r.category}</p>
      <h1 className="mt-2 font-serif text-4xl text-charcoal">{r.title}</h1>
      <p className="mt-3 text-charcoal/70">{r.summary}</p>
      <div className="mt-4 flex flex-wrap items-center gap-4 text-sm text-charcoal/65">
        {r.total && <span className="inline-flex items-center gap-1"><Clock className="h-4 w-4" />{r.total}</span>}
        {r.servings && <span className="inline-flex items-center gap-1"><Users className="h-4 w-4" />{r.servings} servings</span>}
        {r.difficulty && <span className="inline-flex items-center gap-1"><ChefHat className="h-4 w-4" />{r.difficulty}</span>}
        <button onClick={toggleSave} data-testid="recipe-save-btn" className={`ml-auto inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 font-600 ${saved ? "bg-forest text-cream" : "border border-forest text-forest"}`}>
          <Bookmark className={`h-4 w-4 ${saved ? "fill-current" : ""}`} />{saved ? "Saved" : "Save"}
        </button>
      </div>
      <img src={r.image} alt={r.title} className="mt-6 aspect-[16/9] w-full rounded-3xl object-cover" />

      <p className="mt-4 text-xs text-charcoal/50">Recipe by {r.author}</p>

      <div className="mt-8 grid gap-10 md:grid-cols-[1fr_1.4fr]">
        {r.ingredients && (
          <div>
            <h2 className="font-serif text-2xl text-forest">Ingredients</h2>
            <ul className="mt-4 space-y-2">{r.ingredients.map((i, idx) => <li key={idx} className="flex gap-2 text-charcoal/80"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-amber" />{i}</li>)}</ul>
          </div>
        )}
        {r.steps && (
          <div>
            <h2 className="font-serif text-2xl text-forest">Method</h2>
            <ol className="mt-4 space-y-4">{r.steps.map((s, idx) => <li key={idx} className="flex gap-3"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-forest font-700 text-cream">{idx + 1}</span><p className="text-charcoal/80">{s}</p></li>)}</ol>
          </div>
        )}
      </div>

      {r.nutrition && (
        <div className="mt-10">
          <h2 className="font-serif text-2xl text-forest">Nutrition</h2>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">{r.nutrition.map((n) => <div key={n.label} className="rounded-xl border border-sage/30 bg-white p-4 text-center"><p className="text-xs text-charcoal/55">{n.label}</p><p className="font-700 text-forest">{n.value}</p></div>)}</div>
        </div>
      )}
      {r.notes && <p className="mt-6 rounded-2xl bg-cream p-4 text-sm text-charcoal/70"><strong>Notes:</strong> {r.notes}</p>}

      {d.products?.length > 0 && (
        <div className="mt-12" data-testid="recipe-shop-ingredients">
          <h2 className="font-serif text-2xl text-charcoal">Shop ingredients</h2>
          <p className="mt-1 text-sm text-charcoal/60">Pantry staples from our catalogue that match this recipe.</p>
          <div className={`mt-5 ${PRODUCT_GRID}`}>{d.products.map((p) => <ProductCard key={p.slug} p={p} />)}</div>
        </div>
      )}
      {d.related?.length > 0 && (
        <div className="mt-12">
          <h2 className="font-serif text-2xl text-charcoal">More recipes</h2>
          <div className="mt-5 grid grid-cols-2 gap-4 md:grid-cols-3">{d.related.map((rr) => <RecipeCard key={rr.slug} r={rr} />)}</div>
        </div>
      )}
    </Container></Section>
  );
}
