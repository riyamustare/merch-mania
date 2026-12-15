import "server-only";
import { createPublicClient } from "@ecom/db/server";
import { cached, CACHE_KEYS } from "@ecom/server";
import { DEFAULT_IDLE_MINUTES } from "./constants";

export interface StoreSettingsLite {
  storeName: string;
  adminIdleTimeoutMinutes: number;
}

/** Redis-cached (60s, invalidated on save). Falls back to defaults if everything is down. */
export async function getStoreSettings(): Promise<StoreSettingsLite> {
  try {
    return await cached(CACHE_KEYS.storeSettings, 60, async () => {
      const { data, error } = await createPublicClient()
        .from("store_settings")
        .select("store_name, admin_idle_timeout_minutes")
        .single();
      if (error) throw new Error(error.message);
      return { storeName: data.store_name, adminIdleTimeoutMinutes: data.admin_idle_timeout_minutes };
    });
  } catch (err) {
    console.error("store settings unavailable, using defaults", err);
    return { storeName: "Admin", adminIdleTimeoutMinutes: DEFAULT_IDLE_MINUTES };
  }
}
