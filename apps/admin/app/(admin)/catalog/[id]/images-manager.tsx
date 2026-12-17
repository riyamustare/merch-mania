"use client";

import { IMAGE_TYPES, MAX_IMAGE_BYTES } from "@ecom/validation";
import { Alert, Button, Input } from "@ecom/ui";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { attachImage, deleteImage, reorderImages, requestImageUpload, updateImageAlt } from "@/app/actions/catalog";
import { productImageUrl } from "@/lib/format";
import { formText } from "@/lib/form-data";

export interface ImageRow {
  id: string;
  storage_path: string;
  alt: string;
  sort_order: number;
}

function readSize(file: File): Promise<{ width: number | null; height: number | null }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth || null, height: img.naturalHeight || null });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      resolve({ width: null, height: null });
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

/**
 * Upload (signed URL straight to Storage), drag-to-reorder (plus keyboard
 * move buttons), alt text and delete. Order changes are optimistic and roll
 * back if the save fails.
 */
export function ImagesManager({ productId, images, canWrite }: { productId: string; images: ImageRow[]; canWrite: boolean }) {
  const router = useRouter();
  const [order, setOrder] = useState(images);
  const [synced, setSynced] = useState(images);
  if (images !== synced) {
    setSynced(images);
    setOrder(images);
  }
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string[]>([]);
  const dragId = useRef<string | null>(null);

  const reorder = useMutation({
    mutationFn: async (next: ImageRow[]) => {
      const r = await reorderImages({ productId, imageIds: next.map((i) => i.id) });
      if (!r.ok) throw new Error(r.error);
    },
    onMutate: (next) => {
      const previous = order;
      setOrder(next);
      return { previous };
    },
    onError: (e, _next, ctx) => {
      if (ctx) setOrder(ctx.previous);
      setError(e.message);
    },
    onSuccess: () => { setError(null); },
  });

  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length || from === to) return;
    const next = [...order];
    const [item] = next.splice(from, 1);
    if (item) next.splice(to, 0, item);
    reorder.mutate(next);
  };

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    for (const file of Array.from(files)) {
      if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) {
        setError(`${file.name}: use a JPEG, PNG, WebP or AVIF image.`);
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        setError(`${file.name}: images can be at most 10 MB.`);
        continue;
      }
      setUploading((u) => [...u, file.name]);
      try {
        const signed = await requestImageUpload({ productId, fileName: file.name, contentType: file.type, size: file.size });
        if (!signed.ok) throw new Error(signed.error);
        const put = await fetch(signed.data.signedUrl, { method: "PUT", body: file, headers: { "content-type": file.type, "x-upsert": "false" } });
        if (!put.ok) throw new Error(`${file.name}: the upload failed (${String(put.status)}).`);
        const size = await readSize(file);
        const attached = await attachImage({ productId, path: signed.data.path, alt: "", ...size });
        if (!attached.ok) throw new Error(attached.error);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Upload failed.");
      } finally {
        setUploading((u) => u.filter((n) => n !== file.name));
      }
    }
    router.refresh();
  }

  return (
    <div className="space-y-3" data-testid="images">
      {order.length === 0 && <p className="text-sm text-muted-foreground">No images yet. The first image is the product&apos;s main image.</p>}
      <ol className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Product images, in display order">
        {order.map((img, i) => (
          <li
            key={img.id}
            draggable={canWrite}
            onDragStart={() => {
              dragId.current = img.id;
            }}
            onDragOver={(e) => { e.preventDefault(); }}
            onDrop={(e) => {
              e.preventDefault();
              const from = order.findIndex((x) => x.id === dragId.current);
              dragId.current = null;
              if (from >= 0) move(from, i);
            }}
            className={`space-y-1 rounded-md border border-border p-2 ${canWrite ? "cursor-grab" : ""}`}
            data-testid="image-item"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- admin preview of an uploaded file */}
            <img src={productImageUrl(img.storage_path) ?? ""} alt={img.alt} className="aspect-square w-full rounded object-cover" draggable={false} />
            <p className="text-xs text-muted-foreground">{i === 0 ? "Main image" : `#${String(i + 1)}`}</p>
            {canWrite && (
              <>
                <form
                  className="flex gap-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const alt = formText(new FormData(e.currentTarget), "alt");
                    void updateImageAlt({ id: img.id, alt }).then((r) => { setError(r.ok ? null : r.error); });
                  }}
                >
                  <Input name="alt" defaultValue={img.alt} placeholder="Alt text" aria-label={`Alt text for image ${String(i + 1)}`} className="h-8 text-xs" />
                  <Button size="sm" variant="ghost" type="submit">Save</Button>
                </form>
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" aria-label="Move earlier" disabled={i === 0 || reorder.isPending} onClick={() => { move(i, i - 1); }}>←</Button>
                  <Button size="sm" variant="ghost" aria-label="Move later" disabled={i === order.length - 1 || reorder.isPending} onClick={() => { move(i, i + 1); }}>→</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto text-destructive"
                    onClick={() => {
                      if (!confirm("Remove this image?")) return;
                      setOrder((o) => o.filter((x) => x.id !== img.id));
                      void deleteImage({ id: img.id }).then((r) => {
                        if (!r.ok) setError(r.error);
                        router.refresh();
                      });
                    }}
                  >
                    Remove
                  </Button>
                </div>
              </>
            )}
          </li>
        ))}
      </ol>
      {canWrite && (
        <label className="flex cursor-pointer flex-col items-center gap-1 rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground hover:bg-muted">
          <span>{uploading.length ? `Uploading ${uploading.join(", ")}…` : "Add images (JPEG, PNG, WebP, AVIF · max 10 MB)"}</span>
          <input type="file" accept={IMAGE_TYPES.join(",")} multiple className="sr-only" data-testid="image-input" onChange={(e) => void upload(e.target.files)} />
        </label>
      )}
      {error && <Alert tone="error">{error}</Alert>}
    </div>
  );
}
