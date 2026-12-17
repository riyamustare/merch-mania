"use client";

import { Alert, Button, Input } from "@ecom/ui";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteCategory, saveCategory } from "@/app/actions/catalog";
import { formText } from "@/lib/form-data";

interface Category {
  id: string;
  name: string;
  slug: string;
  parent_id: string | null;
  description: string;
  sort_order: number;
  is_active: boolean;
  products: number;
}

function CategoryForm({ category, categories, onDone }: { category?: Category; categories: Category[]; onDone: (msg: string) => void }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      aria-label={category ? `Edit ${category.name}` : "New category"}
      className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_5rem_auto_auto] sm:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        start(async () => {
          const r = await saveCategory({
            ...(category ? { id: category.id } : {}),
            name: formText(fd, "name"),
            slug: formText(fd, "slug"),
            parent_id: formText(fd, "parent_id"),
            description: category?.description ?? "",
            sort_order: Number(fd.get("sort_order") || 0),
            is_active: fd.get("is_active") === "on",
          });
          if (r.ok) onDone(r.message ?? "Saved.");
          else setErr(r.error);
        });
      }}
    >
      <label className="flex flex-col gap-1 text-xs font-medium">Name<Input name="name" required maxLength={120} defaultValue={category?.name} className="h-9" /></label>
      <label className="flex flex-col gap-1 text-xs font-medium">URL handle<Input name="slug" required defaultValue={category?.slug} className="h-9" /></label>
      <label className="flex flex-col gap-1 text-xs font-medium">
        Parent
        <select name="parent_id" defaultValue={category?.parent_id ?? ""} className="h-9 rounded-md border border-border bg-background px-2 text-sm">
          <option value="">— Top level —</option>
          {categories.filter((c) => c.id !== category?.id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium">Order<Input name="sort_order" type="number" min={0} defaultValue={category?.sort_order ?? 0} className="h-9" /></label>
      <label className="flex items-center gap-1 pb-2 text-xs font-medium"><input type="checkbox" name="is_active" defaultChecked={category?.is_active ?? true} />Visible</label>
      <Button size="sm" type="submit" disabled={pending}>{pending ? "Saving…" : category ? "Save" : "Add"}</Button>
      {err && <div className="sm:col-span-6"><Alert tone="error">{err}</Alert></div>}
    </form>
  );
}

export function CategoriesManager({ categories, canWrite }: { categories: Category[]; canWrite: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const byParent = new Map<string | null, Category[]>();
  for (const c of categories) byParent.set(c.parent_id, [...(byParent.get(c.parent_id) ?? []), c]);
  const done = (text: string) => {
    setMsg({ ok: true, text });
    setEditing(null);
    router.refresh();
  };

  const renderLevel = (parent: string | null, depth: number): React.ReactNode =>
    (byParent.get(parent) ?? []).map((c) => (
      <li key={c.id} className="border-b border-border py-2 last:border-0">
        {editing === c.id ? (
          <CategoryForm category={c} categories={categories} onDone={done} />
        ) : (
          <div className="flex items-center gap-2 text-sm" style={{ paddingLeft: `${String(depth * 1.25)}rem` }}>
            <span className="font-medium">{c.name}</span>
            <span className="text-xs text-muted-foreground">/{c.slug} · {c.products} products{c.is_active ? "" : " · hidden"}</span>
            {canWrite && (
              <span className="ml-auto flex gap-1">
                <Button size="sm" variant="ghost" onClick={() => { setEditing(c.id); }}>Edit</Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  onClick={() => {
                    if (!confirm(`Delete "${c.name}"? Products stay; they're just removed from this category. Sub-categories move to the top level.`)) return;
                    void deleteCategory({ id: c.id }).then((r) => {
                      if (r.ok) done(r.message ?? "Deleted.");
                      else setMsg({ ok: false, text: r.error });
                    });
                  }}
                >
                  Delete
                </Button>
              </span>
            )}
          </div>
        )}
        {byParent.has(c.id) && <ul>{renderLevel(c.id, depth + 1)}</ul>}
      </li>
    ));

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Categories</h1>
      {msg && <Alert tone={msg.ok ? "success" : "error"}>{msg.text}</Alert>}
      {canWrite && (
        <section className="rounded-md border border-border p-3">
          <h2 className="mb-2 text-sm font-medium">Add a category</h2>
          <CategoryForm categories={categories} onDone={done} />
        </section>
      )}
      <ul className="rounded-md border border-border px-3" data-testid="categories">{renderLevel(null, 0)}</ul>
    </div>
  );
}
