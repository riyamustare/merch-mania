"use client";

import type { CatalogImage } from "@ecom/validation";
import Image from "next/image";
import { useState } from "react";

export function Gallery({ images, title }: { images: CatalogImage[]; title: string }) {
  const [index, setIndex] = useState(0);
  const main = images[index] ?? images[0];
  if (!main) return <div className="aspect-square rounded-md bg-muted" />;

  return (
    <div className="space-y-3">
      <div className="relative aspect-square overflow-hidden rounded-md bg-muted">
        <Image src={main.path} alt={main.alt || title} fill preload sizes="(min-width: 768px) 50vw, 100vw" className="object-cover" />
      </div>
      {images.length > 1 && (
        <ul className="flex gap-2" aria-label="Product images">
          {images.map((img, i) => (
            <li key={`${img.path}-${String(i)}`}>
              <button
                type="button"
                onClick={() => { setIndex(i); }}
                aria-label={`Show image ${String(i + 1)}`}
                aria-current={i === index ? "true" : undefined}
                className={`relative block size-16 overflow-hidden rounded-md border-2 ${i === index ? "border-primary" : "border-transparent"}`}
              >
                <Image src={img.path} alt="" fill sizes="64px" className="object-cover" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
