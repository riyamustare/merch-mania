/** Admin session cookie name: never shared with the storefront session. */
export const ADMIN_AUTH_COOKIE = "sb-admin-auth-token";
/** Last-activity timestamp (ms) for the idle timeout. */
export const LAST_SEEN_COOKIE = "admin_last_seen";
export const DEFAULT_IDLE_MINUTES = 30;
/** Routes reachable without a full (aal2) staff session. */
export const PUBLIC_PATHS = ["/login", "/auth/callback", "/api/health"];
