import { mediaWebpVariants } from "@/lib/media";

/* One place that renders a product photo. Uses the approved, watermarked
   pipeline derivatives (AVIF -> WebP srcset) when a product has them, otherwise
   serves responsive 400w/800w WebP variants generated from /api/media/ originals.
   Square derivatives are padded, so nothing is cropped. */
export function ProductImg({ p, src, index = 0, sizes = "(max-width: 768px) 50vw, 25vw", className = "", alt, decoding = "async", ...rest }) {
  const set = p?.image_set?.[index];
  const url = src || (index === 0 ? p?.image : p?.images?.[index]) || p?.image;
  if (!set || (src && src !== set["800_webp"] && src !== set["1200_webp"])) {
    const webp = mediaWebpVariants(url);
    if (!webp) {
      return <img src={url} alt={alt ?? p?.name ?? ""} className={className} decoding={decoding} {...rest} />;
    }
    return (
      <picture className="contents">
        <source type="image/webp" srcSet={webp.srcSet} sizes={sizes} />
        <img src={url} alt={alt ?? p?.name ?? ""} className={className} decoding={decoding} {...rest} />
      </picture>
    );
  }
  const webp = [["160_webp", 160], ["400_webp", 400], ["800_webp", 800], ["1200_webp", 1200]].filter(([k]) => set[k]).map(([k, w]) => `${set[k]} ${w}w`).join(", ");
  const avif = [["400_avif", 400], ["800_avif", 800]].filter(([k]) => set[k]).map(([k, w]) => `${set[k]} ${w}w`).join(", ");
  return (
    <picture className="contents">
      {avif && <source type="image/avif" srcSet={avif} sizes={sizes} />}
      <source type="image/webp" srcSet={webp} sizes={sizes} />
      <img src={set["800_webp"] || url} alt={alt ?? p?.name ?? ""} className={className} decoding={decoding} {...rest} />
    </picture>
  );
}
