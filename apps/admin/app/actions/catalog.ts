"use server";

import {
  categoryInput,
  imageAlt,
  imageAttach,
  imageReorder,
  imageUploadRequest,
  productCreate,
  productPublish,
  productUpdate,
  variantCreate,
  variantUpdate,
} from "@ecom/validation";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { adminErrorMessage, type ActionResult } from "@/lib/admin-errors";
import { guardAction, rpcFailure } from "@/lib/rpc";
import { createClient } from "@/lib/supabase";

/*
 * Catalog writes go straight to the tables with the staff member's JWT: RLS
 * (catalog.write / catalog.publish, plus the publish guard trigger) is the
 * authority, the audit trigger records before/after, and the revalidation
 * triggers queue the storefront cache tags. No service role here.
 */

const BUCKET = "product-images";
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" };

async function syncCategories(supabase: Awaited<ReturnType<typeof createClient>>, productId: string, categoryIds: string[]) {
  const del = supabase.from("product_categories").delete().eq("product_id", productId);
  const { error } = categoryIds.length ? await del.not("category_id", "in", `(${categoryIds.join(",")})`) : await del;
  if (error) return error;
  if (categoryIds.length === 0) return null;
  const { error: upsertError } = await supabase
    .from("product_categories")
    .upsert(categoryIds.map((category_id) => ({ product_id: productId, category_id })), { onConflict: "product_id,category_id", ignoreDuplicates: true });
  return upsertError;
}

export async function createProduct(input: unknown): Promise<ActionResult<{ id: string }>> {
  const g = await guardAction("catalog.write", productCreate, input);
  if (!g.ok) return g;
  const { category_ids, ...fields } = g.data;
  const supabase = await createClient();
  // New products always start as drafts; publishing is a separate permission.
  const { data, error } = await supabase.from("products").insert({ ...fields, status: "draft" }).select("id").single();
  if (error) return rpcFailure(error);
  const catError = await syncCategories(supabase, data.id, category_ids);
  if (catError) return rpcFailure(catError);
  return { ok: true, data: { id: data.id } };
}

export async function updateProduct(input: unknown): Promise<ActionResult> {
  const g = await guardAction("catalog.write", productUpdate, input);
  if (!g.ok) return g;
  const { id, category_ids, ...fields } = g.data;
  const supabase = await createClient();
  const { data, error } = await supabase.from("products").update(fields).eq("id", id).select("id");
  if (error) return rpcFailure(error);
  if (data.length === 0) return { ok: false, error: adminErrorMessage("not_found"), code: "not_found" };
  const catError = await syncCategories(supabase, id, category_ids);
  if (catError) return rpcFailure(catError);
  revalidatePath(`/catalog/${id}`);
  return { ok: true, data: undefined, message: "Product saved." };
}

/** Status and scheduled publish: catalog.publish (checked here, by RLS on insert and by the guard trigger on update). */
export async function publishProduct(input: unknown): Promise<ActionResult> {
  const g = await guardAction("catalog.publish", productPublish, input);
  if (!g.ok) return g;
  const { id, status, publish_at } = g.data;
  if (publish_at && status !== "draft") {
    return { ok: false, error: "Scheduled publishing only applies to drafts.", code: "invalid_request" };
  }
  const supabase = await createClient();
  const { error } = await supabase.from("products").update({ status, publish_at }).eq("id", id);
  if (error) return rpcFailure(error);
  revalidatePath(`/catalog/${id}`);
  const message = publish_at ? "Publishing is scheduled." : status === "active" ? "Product is live." : status === "archived" ? "Product archived." : "Product is a draft.";
  return { ok: true, data: undefined, message };
}

export async function saveVariant(input: unknown): Promise<ActionResult<{ id: string }>> {
  const isNew = typeof input === "object" && input !== null && !("id" in input && (input as { id?: unknown }).id);
  if (isNew) {
    const g = await guardAction("catalog.write", variantCreate, input);
    if (!g.ok) return g;
    const supabase = await createClient();
    const { data, error } = await supabase.from("product_variants").insert(g.data).select("id").single();
    if (error) return rpcFailure(error);
    revalidatePath(`/catalog/${g.data.product_id}`);
    return { ok: true, data: { id: data.id }, message: "Variant added." };
  }
  const g = await guardAction("catalog.write", variantUpdate, input);
  if (!g.ok) return g;
  const { id, ...fields } = g.data;
  const supabase = await createClient();
  const { data, error } = await supabase.from("product_variants").update(fields).eq("id", id).select("id, product_id").single();
  if (error) return rpcFailure(error);
  revalidatePath(`/catalog/${data.product_id}`);
  return { ok: true, data: { id }, message: "Variant saved." };
}

/** Step 1 of an image upload: a short-lived signed URL the browser PUTs the file to (the bytes never pass through this server). */
export async function requestImageUpload(input: unknown): Promise<ActionResult<{ path: string; signedUrl: string }>> {
  const g = await guardAction("catalog.write", imageUploadRequest, input);
  if (!g.ok) return g;
  const path = `${g.data.productId}/${randomUUID()}.${EXT[g.data.contentType] ?? "bin"}`;
  const supabase = await createClient();
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(path);
  if (error) {
    console.error("signed upload url failed", error);
    return { ok: false, error: "Couldn't start the upload. Try again.", code: "storage_error" };
  }
  return { ok: true, data: { path: data.path, signedUrl: data.signedUrl } };
}

/** Step 2: after the upload, record the image (last in order). */
export async function attachImage(input: unknown): Promise<ActionResult<{ id: string; storage_path: string; alt: string; sort_order: number }>> {
  const g = await guardAction("catalog.write", imageAttach, input);
  if (!g.ok) return g;
  if (!g.data.path.startsWith(`${g.data.productId}/`)) return { ok: false, error: "Invalid image path.", code: "invalid_request" };
  const supabase = await createClient();
  const [dir, file] = g.data.path.split("/") as [string, string];
  const { data: found } = await supabase.storage.from(BUCKET).list(dir, { search: file, limit: 1 });
  if (!found?.some((o) => o.name === file)) return { ok: false, error: "The image upload didn't finish. Try again.", code: "invalid_image" };
  const { data: last } = await supabase
    .from("product_images")
    .select("sort_order")
    .eq("product_id", g.data.productId)
    .order("sort_order", { ascending: false })
    .limit(1)
    .maybeSingle();
  const { data, error } = await supabase
    .from("product_images")
    .insert({
      product_id: g.data.productId,
      storage_path: g.data.path,
      alt: g.data.alt,
      width: g.data.width,
      height: g.data.height,
      sort_order: (last?.sort_order ?? -1) + 1,
    })
    .select("id, storage_path, alt, sort_order")
    .single();
  if (error) return rpcFailure(error);
  revalidatePath(`/catalog/${g.data.productId}`);
  return { ok: true, data };
}

export async function reorderImages(input: unknown): Promise<ActionResult> {
  const g = await guardAction("catalog.write", imageReorder, input);
  if (!g.ok) return g;
  const supabase = await createClient();
  const results = await Promise.all(
    g.data.imageIds.map((id, i) => supabase.from("product_images").update({ sort_order: i }).eq("id", id).eq("product_id", g.data.productId)),
  );
  const failed = results.find((r) => r.error);
  if (failed?.error) return rpcFailure(failed.error);
  revalidatePath(`/catalog/${g.data.productId}`);
  return { ok: true, data: undefined };
}

export async function updateImageAlt(input: unknown): Promise<ActionResult> {
  const g = await guardAction("catalog.write", imageAlt, input);
  if (!g.ok) return g;
  const supabase = await createClient();
  const { error } = await supabase.from("product_images").update({ alt: g.data.alt }).eq("id", g.data.id);
  if (error) return rpcFailure(error);
  return { ok: true, data: undefined, message: "Alt text saved." };
}

export async function deleteImage(input: unknown): Promise<ActionResult> {
  const g = await guardAction("catalog.write", z.object({ id: z.uuid() }), input);
  if (!g.ok) return g;
  const supabase = await createClient();
  const { data, error } = await supabase.from("product_images").delete().eq("id", g.data.id).select("storage_path, product_id").maybeSingle();
  if (error) return rpcFailure(error);
  if (data) {
    // Best effort: an orphaned file is harmless (and not referenced anywhere).
    const { error: rmError } = await supabase.storage.from(BUCKET).remove([data.storage_path]);
    if (rmError) console.warn("image file not removed", data.storage_path, rmError.message);
    revalidatePath(`/catalog/${data.product_id}`);
  }
  return { ok: true, data: undefined, message: "Image removed." };
}

export async function saveCategory(input: unknown): Promise<ActionResult<{ id: string }>> {
  const g = await guardAction("catalog.write", categoryInput, input);
  if (!g.ok) return g;
  const { id, ...fields } = g.data;
  if (id && fields.parent_id === id) return { ok: false, error: "A category can't be its own parent.", code: "invalid_request" };
  const supabase = await createClient();
  const q = id
    ? supabase.from("categories").update({ ...fields, parent_id: fields.parent_id ?? null }).eq("id", id).select("id").single()
    : supabase.from("categories").insert({ ...fields, parent_id: fields.parent_id ?? null }).select("id").single();
  const { data, error } = await q;
  if (error) return rpcFailure(error);
  revalidatePath("/catalog/categories");
  return { ok: true, data: { id: data.id }, message: id ? "Category saved." : "Category added." };
}

export async function deleteCategory(input: unknown): Promise<ActionResult> {
  const g = await guardAction("catalog.write", z.object({ id: z.uuid() }), input);
  if (!g.ok) return g;
  const supabase = await createClient();
  // Product links cascade; child categories move up to the top level (on delete set null).
  const { error } = await supabase.from("categories").delete().eq("id", g.data.id);
  if (error) return rpcFailure(error);
  revalidatePath("/catalog/categories");
  return { ok: true, data: undefined, message: "Category deleted." };
}
