"use client";

import { Alert, Button, Field, Input } from "@ecom/ui";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { createProduct, updateProduct } from "@/app/actions/catalog";
import { formText } from "@/lib/form-data";

export interface ProductFields {
  id?: string;
  title: string;
  slug: string;
  description: string;
  brand: string | null;
  seo_title: string | null;
  seo_description: string | null;
  category_ids: string[];
}

const slugify = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120);

/** Product details, SEO fields and categories. Used for create and edit. */
export function ProductForm({ product, categories, readOnly }: { product?: ProductFields; categories: { id: string; name: string; parent_id: string | null }[]; readOnly?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string; fields?: Record<string, string[] | undefined> } | null>(null);
  const [slug, setSlug] = useState(product?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(Boolean(product));
  const [seoTitle, setSeoTitle] = useState(product?.seo_title ?? "");
  const [seoDescription, setSeoDescription] = useState(product?.seo_description ?? "");
  const fe = result?.fields;

  return (
    <form
      aria-label="Product details"
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const input = {
          ...(product?.id ? { id: product.id } : {}),
          title: formText(fd, "title"),
          slug,
          description: formText(fd, "description"),
          brand: formText(fd, "brand"),
          seo_title: seoTitle,
          seo_description: seoDescription,
          category_ids: fd.getAll("category_ids").map(String),
        };
        start(async () => {
          if (product?.id) {
            const r = await updateProduct(input);
            setResult(r.ok ? { ok: true, text: r.message ?? "Saved." } : { ok: false, text: r.error, fields: r.fieldErrors });
            if (r.ok) router.refresh();
          } else {
            const r = await createProduct(input);
            if (r.ok) router.push(`/catalog/${r.data.id}`);
            else setResult({ ok: false, text: r.error, fields: r.fieldErrors });
          }
        });
      }}
    >
      <fieldset disabled={readOnly || pending} className="space-y-4">
        <Field id="title" label="Title" errors={fe?.title}>
          <Input
            id="title"
            name="title"
            required
            maxLength={200}
            defaultValue={product?.title}
            onChange={(e) => {
              if (!slugTouched) setSlug(slugify(e.target.value));
            }}
          />
        </Field>
        <Field id="slug" label="URL handle" errors={fe?.slug} hint="Lowercase letters, digits and dashes. Changing it changes the product's URL.">
          <Input
            id="slug"
            name="slug"
            required
            value={slug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value);
            }}
          />
        </Field>
        <Field id="brand" label="Brand" errors={fe?.brand}>
          <Input id="brand" name="brand" maxLength={100} defaultValue={product?.brand ?? ""} />
        </Field>
        <Field id="description" label="Description" errors={fe?.description}>
          <textarea id="description" name="description" rows={6} maxLength={20000} defaultValue={product?.description} className="w-full rounded-md border border-border bg-background p-2 text-sm" />
        </Field>
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">Categories</legend>
          <div className="grid max-h-48 grid-cols-2 gap-1 overflow-y-auto rounded-md border border-border p-2 text-sm sm:grid-cols-3">
            {categories.map((c) => (
              <label key={c.id} className="flex items-center gap-2">
                <input type="checkbox" name="category_ids" value={c.id} defaultChecked={product?.category_ids.includes(c.id)} />
                {c.parent_id ? <span className="text-muted-foreground">↳</span> : null}
                {c.name}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-3 rounded-md border border-border p-3">
          <legend className="px-1 text-sm font-medium">Search engines</legend>
          <Field id="seo_title" label={`SEO title (${seoTitle.length}/70)`} errors={fe?.seo_title} hint="Defaults to the product title.">
            <Input id="seo_title" maxLength={70} value={seoTitle} onChange={(e) => { setSeoTitle(e.target.value); }} />
          </Field>
          <Field id="seo_description" label={`SEO description (${seoDescription.length}/320)`} errors={fe?.seo_description}>
            <textarea id="seo_description" rows={3} maxLength={320} value={seoDescription} onChange={(e) => { setSeoDescription(e.target.value); }} className="w-full rounded-md border border-border bg-background p-2 text-sm" />
          </Field>
          <div className="rounded bg-muted p-2 text-sm" aria-label="Search result preview">
            <p className="truncate text-blue-700">{seoTitle || "Product title"}</p>
            <p className="truncate text-xs text-green-800">/products/{slug}</p>
            <p className="line-clamp-2 text-xs text-muted-foreground">{seoDescription || "Search engines show the start of the description."}</p>
          </div>
        </fieldset>
        {!readOnly && <Button type="submit">{pending ? "Saving…" : product?.id ? "Save product" : "Create draft"}</Button>}
      </fieldset>
      {result && <Alert tone={result.ok ? "success" : "error"}>{result.text}</Alert>}
    </form>
  );
}
