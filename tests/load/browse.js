// Browse scenario (spec §10): home, category, product, search.
// Target: 1,000 concurrent VUs ramping to 3,000; p95 < 300ms; errors < 0.1%.
//
//   k6 run -e BASE_URL=https://staging.example.com tests/load/browse.js
//   k6 run -e PROFILE=smoke tests/load/browse.js        # 50 VUs, 1 min
//
// Each VU is a shopper session: home → category (some filtered) → product
// (+ the live availability call the page makes) → sometimes search with
// type-ahead suggestions, with realistic think time between pages.
// Static assets (JS/CSS/images) are CDN-served in production and not fetched.
//
// The generator's IP must be in RATE_LIMIT_ALLOWLIST on the target, or search
// is (correctly) rate limited.
import { check, group, sleep } from "k6";
import http from "k6/http";

const BASE = (__ENV.BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const PROFILE = __ENV.PROFILE || "full";

const PROFILES = {
  smoke: [
    { duration: "15s", target: 50 },
    { duration: "45s", target: 50 },
  ],
  // The 1,000-VU stage on its own.
  baseline: [
    { duration: "1m", target: 1000 },
    { duration: "2m", target: 1000 },
    { duration: "15s", target: 0 },
  ],
  // Spec: 1,000 concurrent, ramp to 3,000 for headroom.
  full: [
    { duration: "1m", target: 1000 },
    { duration: "2m", target: 1000 },
    { duration: "1m", target: 3000 },
    { duration: "2m", target: 3000 },
    { duration: "30s", target: 0 },
  ],
};

export const options = {
  scenarios: {
    browse: { executor: "ramping-vus", startVUs: 0, stages: PROFILES[PROFILE], gracefulRampDown: "30s" },
  },
  thresholds: {
    http_req_failed: ["rate<0.001"],
    http_req_duration: ["p(95)<300"],
    "http_req_duration{page:home}": ["p(95)<300"],
    "http_req_duration{page:category}": ["p(95)<300"],
    "http_req_duration{page:category_filtered}": ["p(95)<300"],
    "http_req_duration{page:product}": ["p(95)<300"],
    "http_req_duration{page:availability}": ["p(95)<300"],
    "http_req_duration{page:search}": ["p(95)<300"],
    "http_req_duration{page:suggest}": ["p(95)<300"],
    checks: ["rate>0.999"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
  discardResponseBodies: false,
};

const SEARCH_TERMS = ["mug", "jacket", "lamp", "headphones", "hedphones", "backpak", "steel", "leather chair", "wool scarf", "desk", "bottle", "kettle"];
const FILTERS = ["size=M", "size=L&sort=price_asc", "in_stock=1", "color=Black", "sort=price_desc", "page=2", "brand=Acme&brand=Globex"];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const think = (min, max) => sleep(min + Math.random() * (max - min));

// Product and category URLs from the sitemap (what a crawler would see).
export function setup() {
  const res = http.get(`${BASE}/sitemap.xml`);
  if (res.status !== 200) throw new Error(`sitemap: HTTP ${res.status}`);
  const locs = [...res.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(/^https?:\/\/[^/]+/, ""));
  const products = locs.filter((p) => p.startsWith("/p/"));
  const categories = locs.filter((p) => p.startsWith("/c/"));
  if (!products.length || !categories.length) throw new Error("sitemap has no products/categories");

  // Product IDs for the availability call (the page fetches it client-side).
  const ids = {};
  for (const path of products.slice(0, 300)) {
    const html = http.get(`${BASE}${path}`, { tags: { page: "warmup" } }).body || "";
    const m = html.match(/data-product-id="([0-9a-f-]{36})"/);
    if (m) ids[path] = m[1];
  }
  // Hot set (real traffic is skewed): 300 products get most views.
  return { products, hot: Object.keys(ids), ids, categories };
}

function get(path, page, expectText) {
  const res = http.get(`${BASE}${path}`, { tags: { page } });
  check(res, {
    [`${page}: status 200`]: (r) => r.status === 200,
    ...(expectText ? { [`${page}: has content`]: (r) => typeof r.body === "string" && r.body.includes(expectText) } : {}),
  });
  return res;
}

export default function (data) {
  group("home", () => {
    get("/", "home", 'data-testid="product-card"');
  });
  think(1, 3);

  const category = pick(data.categories);
  group("category", () => {
    if (Math.random() < 0.3) get(`${category}?${pick(FILTERS)}`, "category_filtered", 'data-testid="result-count"');
    else get(category, "category", 'data-testid="result-count"');
  });
  think(1, 3);

  // 80% of product views go to the hot set, the rest anywhere in the catalogue.
  const product = Math.random() < 0.8 && data.hot.length ? pick(data.hot) : pick(data.products);
  group("product", () => {
    get(product, "product", "application/ld+json");
    const id = data.ids[product];
    if (id) {
      const res = http.get(`${BASE}/api/products/${id}/availability`, { tags: { page: "availability" } });
      check(res, { "availability: status 200": (r) => r.status === 200 });
    }
  });
  think(2, 5);

  if (Math.random() < 0.4) {
    const term = pick(SEARCH_TERMS);
    group("search", () => {
      // Type-ahead: two keystroke pauses, then submit.
      for (const prefix of [term.slice(0, 3), term.slice(0, 5)]) {
        const res = http.get(`${BASE}/api/search/suggest?q=${encodeURIComponent(prefix)}`, { tags: { page: "suggest" } });
        check(res, { "suggest: status 200": (r) => r.status === 200 });
        sleep(0.3);
      }
      get(`/search?q=${encodeURIComponent(term)}`, "search", 'data-testid="result-count"');
    });
    think(1, 3);
  }
}
