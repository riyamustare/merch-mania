# Architecture decisions & trade-offs

Running log. Each entry: decision, why, and what it costs.

## Phase 1: Foundation

### D1. Authorisation = JWT claim ∧ aal2 ∧ live staff row
`private.has_permission(p)` checks that the permission is in the JWT `permissions` claim (added by the
Custom Access Token hook), that the session is `aal2` (TOTP passed), **and** that the user still has an
active `staff_members` row.
- *Why:* claims alone would keep a deactivated employee's access until token expiry (up to 1h).
- *Cost:* one primary-key lookup per statement (InitPlan, not per row). Measured overhead below 0.5ms.
- *Effect:* MFA is enforced in the database, not only in the admin UI. A staff member who is aal1
  sees nothing staff-only.

### D2. Admin writes use the staff member's JWT, not the service role
Admin server actions call Supabase as the signed-in staff user, so RLS and permission checks apply and
audit triggers record the real actor. The service role is reserved for the Auth admin API (ban, force
logout, invites), background jobs and webhooks. Service-role callers pass `x-actor-id` so audit
entries still name the human. The header is ignored for every other role, so users can't forge an actor.

### D3. Internal customer data lives in `customer_internal`, not `profiles`
The spec lists `tags` and `notes` on `profiles`, but customers can read their own profile row, and
Postgres RLS is row-level, not column-level. Moving staff-only fields to `customer_internal`
(1:1, staff-only RLS) guarantees customers never see "fraud check" notes. Likewise,
`account_delivery_settings` is staff-read-only; customers get their *effective* delivery options
through an RPC in phase 4.

### D4. Customers can only edit `full_name` and `preferred_delivery_method_id` on their profile
Enforced by a `BEFORE UPDATE` trigger (`private.guard_profile_update`). Email and phone are mirrored
from `auth.users` and change only through Supabase Auth, so they are always verified.

### D5. Blocking a customer is enforced at token issuance
The Custom Access Token hook refuses tokens for `profiles.status = 'blocked'`, which blocks both login
and refresh (at most one access-token lifetime of residual access). Phase 5's "block" action will also
revoke sessions through the Auth admin API, so the cut-off is immediate.

### D6. Staff SSO can't become a shopper back door
Storefront and admin share one Supabase project, so enabling Google/Azure for staff would also let
anyone create an account through that provider. The Before User Created hook only allows SSO signups
from domains listed in `auth_settings.staff_sso_domains`.

### D7. Owner-only permissions
`staff.manage`, `settings.auth`, `settings.payments` and `customers.gdpr` are Owner-only. The Admin
role has every other permission. This is a judgement call; roles and permissions are data
(`role_permissions`), so you can change it without a migration.

### D8. Raw stock numbers are staff-only
Shoppers never read `inventory_levels`. Availability is exposed through a purpose-built RPC/endpoint
(phase 3/4), which also keeps it cache-friendly.

### D9. Money as integer cents; percentages as basis points
No floats anywhere in money paths. Order totals are snapshotted on the order, along with item titles,
prices, the delivery method and the address.

### D10. Deny-by-default grants on top of RLS
`anon` has no INSERT/UPDATE/DELETE grants on any table (guest flows go through security definer RPCs).
Nobody but the owner can TRUNCATE (TRUNCATE bypasses RLS). `audit_log` UPDATE/DELETE are revoked even
for `service_role`, and a trigger also blocks them.

### D11. Partitions in the `private` schema
Monthly partitions of `order_events` and `audit_log` live in `private`, so they're never exposed through
the Data API. Supabase advisors still list them as INFO `rls_enabled_no_policy`. That's intentional:
direct partition access is deny-all, and reads go through the parent table's RLS.

### D12. Inventory backstop constraint
Besides the conditional `UPDATE … WHERE on_hand - reserved >= qty` used by `place_order` (phase 4),
`inventory_levels` has `CHECK (reserved <= on_hand)`, so an oversell is impossible even if application
code has a bug. Trade-off: recording a stock loss below the reserved quantity requires releasing
reservations first.

### D13. TypeScript 6.0, not 7.0
TypeScript 7 (native) is out, but typescript-eslint supports `<6.1`. We'll move once typed linting
supports 7.

### Environment notes
- Local dev pulls Supabase images from Docker Hub when GHCR/ECR are unreachable
  (`SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io`).
- `config.jsonc` holds placeholder Twilio values so local phone OTP works with the `test_otp` numbers.
  Production SMS credentials are configured in the hosted project, never in the repo.
