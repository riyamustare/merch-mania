import { formatMoney } from "@ecom/core";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Gallery } from "@/components/product/gallery";
import { PurchasePanel } from "@/components/product/purchase-panel";
import { getProduct, getStoreInfo } from "@/lib/catalog";
import supabaseImageLoader from "@/lib/image-loader";
import { jsonLd, PLACEHOLDER_SLUG, SITE_URL } from "@/lib/site-url";

/*
 * Product page: static, generated on first visit, refreshed when its
 * `product:<id>` tag is revalidated. Price and stock shown to the shopper come
 * from the live availability endpoint (PurchasePanel), so a cached page never
 * sells at a stale price or shows stale stock.
 */
export function generateStaticParams() {
  return [{ slug: PLACEHOLDER_SLUG }];
}

export async function generateMetadata({ params }: PageProps<"/p/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const product = slug === PLACEHOLDER_SLUG ? null : await getProduct(slug);
  if (!product) return { title: "Not found" };
  const description = product.seo_description ?? product.description.slice(0, 160);
  const image = product.images[0];
  return {
    title: product.seo_title ?? product.title,
    description,
    alternates: { canonical: `/p/${product.slug}` },
    openGraph: {
      type: "website",
      title: product.title,
      description,
      url: `/p/${product.slug}`,
      ...(image ? { images: [{ url: supabaseImageLoader({ src: image.path, width: 1200 }), alt: image.alt }] } : {}),
    },
  };
}

export default async function ProductPage({ params }: PageProps<"/p/[slug]">) {
  const { slug } = await params;
  if (slug === PLACEHOLDER_SLUG) notFound();
  const [product, store] = await Promise.all([getProduct(slug), getStoreInfo()]);
  if (!product) notFound();

  const url = `${SITE_URL}/p/${product.slug}`;
  const structured = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Product",
        "@id": `${url}#product`,
        name: product.title,
        description: product.description,
        url,
        sku: product.variants[0]?.sku,
        image: product.images.map((i) => supabaseImageLoader({ src: i.path, width: 1200 })),
        ...(product.brand ? { brand: { "@type": "Brand", name: product.brand } } : {}),
        offers: {
          "@type": "AggregateOffer",
          priceCurrency: store.currency,
          lowPrice: product.price_min_cents === null ? undefined : (product.price_min_cents / 100).toFixed(2),
          highPrice: product.price_max_cents === null ? undefined : (product.price_max_cents / 100).toFixed(2),
          offerCount: product.variants.length,
          availability: product.in_stock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
        },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: product.breadcrumbs.map((b, i) => ({
          "@type": "ListItem",
          position: i + 1,
          name: b.name,
          item: `${SITE_URL}/c/${b.slug}`,
        })),
      },
    ],
  };

  return (
    <main className="mx-auto max-w-6xl px-4 py-8" data-product-id={product.id}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(structured) }} />
      <nav aria-label="Breadcrumb" className="mb-6 text-sm text-muted-foreground">
        <ol className="flex flex-wrap gap-2">
          <li><Link href="/" className="hover:underline">Home</Link></li>
          {product.breadcrumbs.map((b) => (
            <li key={b.slug} className="before:mr-2 before:content-['/']">
              <Link href={`/c/${b.slug}`} className="hover:underline">{b.name}</Link>
            </li>
          ))}
        </ol>
      </nav>
      <div className="grid gap-10 md:grid-cols-2">
        <Gallery images={product.images} title={product.title} />
        <div className="space-y-6">
          <div>
            {product.brand && <p className="text-sm text-muted-foreground">{product.brand}</p>}
            <h1 className="text-3xl font-semibold">{product.title}</h1>
          </div>
          {product.variants.length > 0 ? (
            <PurchasePanel productId={product.id} variants={product.variants} currency={store.currency} />
          ) : (
            <p>Currently unavailable.</p>
          )}
          <section aria-labelledby="description">
            <h2 id="description" className="mb-2 font-medium">Description</h2>
            <p className="whitespace-pre-line text-muted-foreground">{product.description}</p>
          </section>
          {product.price_min_cents !== null && (
            <noscript>
              <p>From {formatMoney(product.price_min_cents, store.currency)}</p>
            </noscript>
          )}
        </div>
      </div>
    </main>
  );
}
