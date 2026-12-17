import Link from "next/link";
import { notFound } from "next/navigation";
import { Forbidden } from "@/components/forbidden";
import { badgeClass, formatDateTime, humanize } from "@/lib/format";
import { can, requireStaff } from "@/lib/staff";
import { getStoreSettings } from "@/lib/store-settings";
import { createClient } from "@/lib/supabase";
import { ProductForm } from "../product-form";
import { ImagesManager } from "./images-manager";
import { PublishForm } from "./publish-form";
import { VariantsEditor } from "./variants-editor";

export default async function ProductPage({ params }: PageProps<"/catalog/[id]">) {
  const { id } = await params;
  const staff = await requireStaff();
  if (!can(staff, "catalog.read")) return <Forbidden permission="catalog.read" />;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const canSeeStock = can(staff, "inventory.read");
  const [{ data: product }, { data: categories }, settings] = await Promise.all([
    supabase
      .from("products")
      .select(
        "id, title, slug, description, brand, status, publish_at, seo_title, seo_description, updated_at, product_categories(category_id), product_variants(id, sku, title, price_cents, compare_at_cents, weight_g, is_active, sort_order, inventory_levels(on_hand, reserved)), product_images(id, storage_path, alt, sort_order)",
      )
      .eq("id", id)
      .maybeSingle(),
    supabase.from("categories").select("id, name, parent_id").order("sort_order").order("name"),
    getStoreSettings(),
  ]);
  if (!product) notFound();

  const variants = [...product.product_variants]
    .sort((a, b) => a.sort_order - b.sort_order || a.sku.localeCompare(b.sku))
    .map((v) => ({
      id: v.id,
      sku: v.sku,
      title: v.title,
      price_cents: v.price_cents,
      compare_at_cents: v.compare_at_cents,
      weight_g: v.weight_g,
      is_active: v.is_active,
      // inventory_levels is staff-only (inventory.read); without it the list is empty.
      available: v.inventory_levels.reduce((n, l) => n + l.on_hand - l.reserved, 0),
    }));
  const images = [...product.product_images].sort((a, b) => a.sort_order - b.sort_order);
  const canWrite = can(staff, "catalog.write");
  const storefront = process.env.STOREFRONT_URL?.replace(/\/$/, "");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm"><Link href="/catalog" className="text-muted-foreground hover:underline">← Products</Link></p>
          <h1 className="text-2xl font-semibold">{product.title}</h1>
          <p className="flex items-center gap-2 text-sm">
            <span className={badgeClass(product.status)} data-testid="product-status">{humanize(product.status)}</span>
            {product.status === "draft" && product.publish_at && <span className="text-muted-foreground">Publishes {formatDateTime(product.publish_at, settings.timezone)}</span>}
            {product.status === "active" && storefront && (
              <a className="text-muted-foreground hover:underline" href={`${storefront}/products/${product.slug}`} target="_blank" rel="noreferrer">View in store ↗</a>
            )}
          </p>
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-6">
          <section className="space-y-2 rounded-md border border-border p-4">
            <h2 className="text-sm font-medium">Variants</h2>
            <VariantsEditor productId={product.id} variants={variants} canWrite={canWrite} canSeeStock={canSeeStock} />
          </section>
          <section className="space-y-2 rounded-md border border-border p-4">
            <h2 className="text-sm font-medium">Images</h2>
            <ImagesManager productId={product.id} images={images} canWrite={canWrite} />
          </section>
          <section className="space-y-2 rounded-md border border-border p-4">
            <h2 className="text-sm font-medium">Details</h2>
            <ProductForm
              readOnly={!canWrite}
              categories={categories ?? []}
              product={{
                id: product.id,
                title: product.title,
                slug: product.slug,
                description: product.description,
                brand: product.brand,
                seo_title: product.seo_title,
                seo_description: product.seo_description,
                category_ids: product.product_categories.map((c) => c.category_id),
              }}
            />
          </section>
        </div>
        <aside className="space-y-6">
          <section className="space-y-2 rounded-md border border-border p-4">
            <h2 className="text-sm font-medium">Status</h2>
            <PublishForm id={product.id} status={product.status} publishAt={product.publish_at} canPublish={can(staff, "catalog.publish")} hasVariants={variants.some((v) => v.is_active)} />
          </section>
          {can(staff, "audit.read") && (
            <p className="text-sm"><Link className="hover:underline" href={`/audit?entity_type=products&entity_id=${product.id}`}>Change history →</Link></p>
          )}
        </aside>
      </div>
    </div>
  );
}
