// Admin order list (spec §10): 30 concurrent staff filtering and paging the
// order list on 50,000 orders; p95 < 400 ms.
//
//   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/load/fixtures/admin.sql
//   k6 run -e ADMIN_URL=https://admin.staging.example.com -e SUPABASE_URL=https://<ref>.supabase.co \
//          -e SUPABASE_ANON_KEY=... tests/load/admin-orders.js
//
// setup() signs in each fixture staff account through Supabase Auth, enrols a
// TOTP factor and verifies it (admin sessions must be aal2), then hands each
// virtual user the same session cookie the admin app sets. Every iteration is
// one list request the way the orders screen makes it: a filter mix that
// matches how staff work (status queues, payment problems, date ranges,
// lookups by order number, email, phone or name), and 40% of the time the
// next page via the keyset cursor. Think time is 0.5–2 s per staff member.
import { check, sleep } from "k6";
import crypto from "k6/crypto";
import encoding from "k6/encoding";
import http from "k6/http";

const ADMIN = (__ENV.ADMIN_URL || "http://127.0.0.1:3001").replace(/\/$/, "");
const SUPABASE_URL = (__ENV.SUPABASE_URL || "http://127.0.0.1:54321").replace(/\/$/, "");
const ANON = __ENV.SUPABASE_ANON_KEY || "sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH";
const PASSWORD = __ENV.STAFF_PASSWORD || "Password123!";
const STAFF = Number(__ENV.STAFF || 30);
const DURATION = __ENV.DURATION || "3m";
// THINK=0 removes think time (stress: every staff member clicks continuously).
const THINK = Number(__ENV.THINK ?? 1);
const COOKIE = "sb-admin-auth-token";
const ORDER_PREFIX = __ENV.ORDER_PREFIX || "ORD-";
// Seed order numbers (supabase/seed.sql): 100001..150000.
const FIRST_ORDER = Number(__ENV.FIRST_ORDER || 100001);
const LAST_ORDER = Number(__ENV.LAST_ORDER || 150000);

export const options = {
  setupTimeout: "5m",
  scenarios: {
    staff: { executor: "constant-vus", vus: STAFF, duration: DURATION },
  },
  thresholds: {
    "http_req_duration{name:orders_list}": ["p(95)<400"],
    "http_req_duration{name:orders_next_page}": ["p(95)<400"],
    http_req_failed: ["rate<0.001"],
    checks: ["rate>0.999"],
  },
};

// ------------------------------------------------------------------ TOTP (RFC 6238)
function base32ToBytes(s) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of s.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out).buffer;
}

function totp(secret) {
  const counter = Math.floor(Date.now() / 1000 / 30);
  const msg = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) {
    msg[i] = c & 0xff;
    c = Math.floor(c / 256);
  }
  const hex = crypto.hmac("sha1", base32ToBytes(secret), msg.buffer, "hex");
  const bytes = hex.match(/../g).map((h) => parseInt(h, 16));
  const offset = bytes[19] & 0xf;
  const code = ((bytes[offset] & 0x7f) << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
  return String(code % 1_000_000).padStart(6, "0");
}

// ------------------------------------------------------------------ staff sessions
function auth(path, body, token) {
  const headers = { apikey: ANON, "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = http.post(`${SUPABASE_URL}/auth/v1${path}`, JSON.stringify(body), { headers, tags: { name: "setup_auth" } });
  if (res.status !== 200) throw new Error(`auth ${path} failed: ${res.status} ${res.body}`);
  return res.json();
}

/** Password → enrol TOTP → challenge → verify: an aal2 session, as the admin login does. */
function staffSession(email) {
  const aal1 = auth("/token?grant_type=password", { email, password: PASSWORD });
  const factor = auth("/factors", { factor_type: "totp", friendly_name: `k6-${Date.now()}` }, aal1.access_token);
  const challenge = auth(`/factors/${factor.id}/challenge`, {}, aal1.access_token);
  const session = auth(`/factors/${factor.id}/verify`, { challenge_id: challenge.id, code: totp(factor.totp.secret) }, aal1.access_token);
  if (!session.expires_at) session.expires_at = Math.floor(Date.now() / 1000) + session.expires_in;
  return session;
}

/** The cookie(s) @supabase/ssr writes for a session: "base64-" + base64url(JSON), in chunks of 3180 chars. */
function sessionCookies(session) {
  const value = `base64-${encoding.b64encode(JSON.stringify(session), "rawurl")}`;
  if (value.length <= 3180) return [[COOKIE, value]];
  const chunks = [];
  for (let i = 0; i * 3180 < value.length; i++) chunks.push([`${COOKIE}.${i}`, value.slice(i * 3180, (i + 1) * 3180)]);
  return chunks;
}

export function setup() {
  const staff = [];
  for (let i = 1; i <= STAFF; i++) {
    const email = `loadstaff${String(i).padStart(2, "0")}@example.com`;
    staff.push(sessionCookies(staffSession(email)));
  }
  // Real lookup values for the search mix (first page, unfiltered).
  const jar = http.cookieJar();
  for (const [name, value] of staff[0]) jar.set(ADMIN, name, value);
  const res = http.get(`${ADMIN}/api/orders?limit=200`, { tags: { name: "setup_sample" } });
  if (res.status !== 200) throw new Error(`admin list failed in setup: ${res.status} (is the fixture loaded and the session valid?)`);
  const rows = res.json("rows");
  return {
    staff,
    emails: rows.map((r) => r.contact_email || r.email).filter(Boolean).slice(0, 100),
    names: ["Patel", "Garcia", "Anderson", "Priya", "Chen", "Smith", "Okafor", "Tanaka"],
  };
}

// ------------------------------------------------------------------ the workload
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const isoDay = (daysAgo) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);

function filters(data) {
  const r = Math.random();
  if (r < 0.25) return {};
  if (r < 0.45) return { status: pick(["pending", "confirmed", "processing", "completed", "cancelled"]) };
  if (r < 0.55) return { payment_status: pick(["pending", "authorized", "failed", "partially_refunded"]), payment_provider: pick(["stripe", "cod"]) };
  if (r < 0.65) return { fulfillment_status: pick(["unfulfilled", "packed", "ready_for_pickup"]), status: "processing" };
  if (r < 0.75) {
    const from = 1 + Math.floor(Math.random() * 90);
    return { from: isoDay(from), to: isoDay(Math.max(0, from - 7)), status: pick(["completed", "processing"]) };
  }
  if (r < 0.87) return { q: `${ORDER_PREFIX}${FIRST_ORDER + Math.floor(Math.random() * (LAST_ORDER - FIRST_ORDER + 1))}` };
  if (r < 0.95 && data.emails.length) return { q: pick(data.emails) };
  return { q: pick(data.names) };
}

const qs = (o) => Object.entries(o).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");

// The admin app (NODE_ENV=production) re-sends the session cookie with Secure.
// Browsers treat http://127.0.0.1 as secure, k6's jar doesn't, so local runs
// would drop the session after one request: send it explicitly each time.
function params(data, name) {
  const cookies = {};
  for (const [k, v] of data.staff[(__VU - 1) % data.staff.length]) cookies[k] = { value: v, replace: true };
  return { cookies, tags: { name } };
}

export default function (data) {
  const f = filters(data);
  const res = http.get(`${ADMIN}/api/orders?${qs({ ...f, limit: 50 })}`, params(data, "orders_list"));
  if (res.status !== 200 && __ENV.DEBUG) console.warn(`${res.status} ${res.url} ${String(res.body).slice(0, 200)}`);
  const ok = check(res, {
    "list 200": (r) => r.status === 200,
    "list has rows array": (r) => Array.isArray(r.json("rows")),
  });
  if (ok && Math.random() < 0.4) {
    const cursor = res.json("nextCursor");
    if (cursor) {
      const next = http.get(`${ADMIN}/api/orders?${qs({ ...f, limit: 50, cursor })}`, params(data, "orders_next_page"));
      check(next, { "next page 200": (r) => r.status === 200 });
    }
  }
  if (THINK > 0) sleep(THINK * (0.5 + Math.random() * 1.5));
}
