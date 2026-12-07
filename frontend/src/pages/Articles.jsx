import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import api from "@/lib/api";
import { MediaImg } from "@/lib/media";
import { Container, Section, SectionHeading, GridSkeleton, PageLoader, useSEO, SEO_LANGS } from "@/components/common";
import { useSiteOrigin } from "@/lib/siteOrigin";
import { ArticleCard } from "@/components/cards";
import { ProductCard } from "@/components/product/ProductCard";

export function Articles() {
  const [articles, setArticles] = useState(null);
  const [cat, setCat] = useState("");
  useSEO({ title: "Articles · AaharNest", description: "Nutrition, wellness and Indian food guides from AaharNest." });
  useEffect(() => { api.get("/articles").then((r) => setArticles(r.data.articles)).catch(() => setArticles([])); }, []);
  const cats = articles ? [...new Set(articles.map((a) => a.category))] : [];
  const shown = articles ? (cat ? articles.filter((a) => a.category === cat) : articles) : null;

  return (
    <Section><Container>
      <SectionHeading as="h1" eyebrow="Learn" title="Articles & Guides" sub="Nutrition, wellness and healthy eating — written by the AaharNest Editorial Team." />
      {cats.length > 0 && (
        <div className="mb-8 flex flex-wrap gap-2">
          <button onClick={() => setCat("")} className={`rounded-full px-4 py-2 text-sm font-600 ${!cat ? "bg-forest text-cream" : "bg-white ring-1 ring-sage/40"}`}>All</button>
          {cats.map((c) => <button key={c} onClick={() => setCat(c)} data-testid={`article-filter-${c}`} className={`rounded-full px-4 py-2 text-sm font-600 ${cat === c ? "bg-forest text-cream" : "bg-white ring-1 ring-sage/40"}`}>{c}</button>)}
        </div>
      )}
      {!shown ? <GridSkeleton /> : (
        <div className="grid gap-5 md:grid-cols-3">{shown.map((a) => <ArticleCard key={a.slug} a={a} />)}</div>
      )}
    </Container></Section>
  );
}

export function ArticleDetail() {
  const { slug, lang: paramLang } = useParams();
  const origin = useSiteOrigin();
  const lang = SEO_LANGS.includes(paramLang) ? paramLang : "en";
  const [d, setD] = useState(null);
  useEffect(() => { api.get(`/articles/${slug}`).then((r) => setD(r.data)).catch(() => setD(false)); }, [slug]);
  const articleLangs = Array.isArray(d?.langs) && d.langs.length ? d.langs : ["en"];
  const canonLang = articleLangs.includes(lang) ? lang : "en";
  const rawImg = d?.article?.image === "/images/hero-idli.webp" ? "/images/dish-idli.webp" : d?.article?.image;
  const articleImg = rawImg ? (/^https?:\/\//i.test(rawImg) ? rawImg : `${origin}${rawImg}`) : undefined;
  useSEO(
    d === false
      ? { title: "Article not found · AaharNest", noindex: true }
      : d && d.article
        ? {
            title: d.article.seo_title || `${d.article.title} · AaharNest`,
            description: d.article.seo_description || d.article.summary,
            image: rawImg,
            type: "article",
            langs: articleLangs,
            jsonLd: { "@context": "https://schema.org", "@type": "Article", headline: d.article.seo_title || d.article.title, description: d.article.seo_description || d.article.summary, image: articleImg,
              author: { "@type": "Organization", name: d.article.author || "AaharNest Editorial Team" }, publisher: { "@type": "Organization", name: "AaharNest", logo: { "@type": "ImageObject", url: `${origin}/icon-512.png` } },
              datePublished: d.article.created_at, dateModified: d.article.updated_at || d.article.created_at, mainEntityOfPage: `${origin}/${canonLang}/articles/${encodeURIComponent(d.article.slug)}` },
            breadcrumbs: [{ name: "Home", path: "" }, { name: "Articles", path: "/articles" }, { name: d.article.title, path: `/articles/${d.article.slug}` }],
          }
        : {}
  );

  if (d === null) return <PageLoader />;
  if (d === false) return <Section><Container><p>Article not found.</p></Container></Section>;
  const a = d.article;

  return (
    <Section data-testid="article-detail"><Container className="max-w-3xl">
      <p className="text-xs font-700 uppercase tracking-widest text-amber">{a.category}</p>
      <h1 className="mt-2 font-serif text-4xl text-charcoal">{a.title}</h1>
      <p className="mt-2 text-sm text-charcoal/55">{a.author} · {a.date} · {a.minutes} min read</p>
      <MediaImg src={a.image} alt={a.title} width="800" height="450" sizes="(max-width: 768px) 100vw, 768px" className="mt-6 aspect-[16/9] w-full rounded-3xl object-cover" />
      <div className="prose mt-8 max-w-none">
        {(a.sections || []).map((b, i) => {
          if (b.type === "h") return <h2 key={i} className="mt-8 font-serif text-2xl text-forest">{b.text}</h2>;
          if (b.type === "ul") return <ul key={i} className="mt-4 space-y-2">{b.items.map((it, j) => <li key={j} className="flex gap-2 text-charcoal/80"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-amber" />{it}</li>)}</ul>;
          return <p key={i} className="mt-4 leading-relaxed text-charcoal/80">{b.text}</p>;
        })}
      </div>
      {d.products?.length > 0 && (
        <div className="mt-12" data-testid="article-products">
          <h2 className="font-serif text-2xl text-charcoal">Products in this guide</h2>
          <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3">{d.products.map((p) => <ProductCard key={p.slug} p={p} />)}</div>
        </div>
      )}
      {d.related?.length > 0 && (
        <div className="mt-12">
          <h2 className="font-serif text-2xl text-charcoal">Related reading</h2>
          <div className="mt-5 grid gap-5 sm:grid-cols-3">{d.related.map((r) => <ArticleCard key={r.slug} a={r} />)}</div>
        </div>
      )}
    </Container></Section>
  );
}
