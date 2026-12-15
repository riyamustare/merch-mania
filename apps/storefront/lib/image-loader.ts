import type { ImageLoaderProps } from "next/image";

const BUCKET = "product-images";

/**
 * next/image loader for Supabase Storage. `src` is a storage path inside the
 * product-images bucket (or an absolute URL, passed through).
 *
 * With NEXT_PUBLIC_SUPABASE_IMAGE_TRANSFORMS=true (hosted Pro projects), images
 * are resized and converted (WebP for browsers that accept it) by Supabase and
 * cached by its CDN. Without it (local dev), the original file is served.
 */
export default function supabaseImageLoader({ src, width, quality }: ImageLoaderProps): string {
  if (/^https?:\/\//.test(src)) return src;
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  const path = src.split("/").map(encodeURIComponent).join("/");
  if (process.env.NEXT_PUBLIC_SUPABASE_IMAGE_TRANSFORMS === "true") {
    return `${base}/storage/v1/render/image/public/${BUCKET}/${path}?width=${String(width)}&quality=${String(quality ?? 75)}&resize=contain`;
  }
  // `w` keeps each srcset entry distinct; storage ignores it.
  return `${base}/storage/v1/object/public/${BUCKET}/${path}?w=${String(width)}`;
}
