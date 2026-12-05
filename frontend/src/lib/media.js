const MEDIA_HASH_RE = /^((?:https?:\/\/[^/]+)?\/api\/media\/)([0-9a-f]{64})\.(?:jpe?g|png|webp)$/i;

/**
 * Derive responsive 400w and 800w WebP sources for hashed /api/media/ assets.
 * Retains the original URL in the database while serving lightweight WebP variants.
 */
export function mediaWebpVariants(url) {
  if (!url || typeof url !== "string") return null;
  const m = url.match(MEDIA_HASH_RE);
  if (!m) return null;
  const [, prefix, hash] = m;
  return {
    w400: `${prefix}${hash}-400.webp`,
    w800: `${prefix}${hash}-800.webp`,
    srcSet: `${prefix}${hash}-400.webp 400w, ${prefix}${hash}-800.webp 800w`,
  };
}

/**
 * Responsive image helper that wraps hashed /api/media/ URLs in a <picture>
 * with 400w/800w WebP srcset + sizes and falls back transparently otherwise.
 */
export function MediaImg({
  src,
  sizes = "(max-width: 768px) 50vw, 25vw",
  alt = "",
  className = "",
  decoding = "async",
  ...rest
}) {
  const variants = mediaWebpVariants(src);
  if (!variants) {
    return <img src={src} alt={alt} className={className} decoding={decoding} {...rest} />;
  }
  return (
    <picture className="contents">
      <source type="image/webp" srcSet={variants.srcSet} sizes={sizes} />
      <img src={src} alt={alt} className={className} decoding={decoding} {...rest} />
    </picture>
  );
}
