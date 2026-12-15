#!/usr/bin/env node
/**
 * Uploads the 24 placeholder product images referenced by supabase/seed.sql
 * (product-images/placeholders/<n>.webp). Local / staging seeding only.
 *
 *   SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_SERVICE_ROLE_KEY=... pnpm db:seed-images
 *
 * Defaults to the local stack and reads the key from `supabase status`.
 */
import { execFileSync } from "node:child_process";
import sharp from "sharp";

const url = (process.env.SUPABASE_URL ?? "http://127.0.0.1:54321").replace(/\/$/, "");
let key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!key) {
  const status = JSON.parse(execFileSync("supabase", ["status", "-o", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  key = status.SERVICE_ROLE_KEY;
}
if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY not set and `supabase status` didn't provide it");

const PALETTE = ["#1f2937", "#7c3aed", "#0891b2", "#059669", "#d97706", "#dc2626", "#2563eb", "#db2777"];
const SHAPES = [
  (c) => `<circle cx="600" cy="560" r="300" fill="${c}"/>`,
  (c) => `<rect x="310" y="270" width="580" height="580" rx="48" fill="${c}"/>`,
  (c) => `<polygon points="600,230 920,850 280,850" fill="${c}"/>`,
];

async function render(n) {
  const color = PALETTE[n % PALETTE.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200">
    <rect width="1200" height="1200" fill="#f4f4f5"/>
    ${SHAPES[n % SHAPES.length](color)}
    <text x="600" y="1060" font-family="sans-serif" font-size="64" text-anchor="middle" fill="#71717a">Product image ${n}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).webp({ quality: 70 }).toBuffer();
}

let uploaded = 0;
for (let n = 1; n <= 24; n++) {
  const body = await render(n);
  const res = await fetch(`${url}/storage/v1/object/product-images/placeholders/${n}.webp`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, apikey: key, "content-type": "image/webp", "x-upsert": "true", "cache-control": "max-age=31536000" },
    body,
  });
  if (!res.ok) throw new Error(`upload ${n} failed: ${res.status} ${await res.text()}`);
  uploaded++;
}
console.log(`uploaded ${uploaded} placeholder images to ${url}`);
