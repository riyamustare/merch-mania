import "server-only";
import { createPublicClient } from "@ecom/db/server";
import { cached, CACHE_KEYS } from "@ecom/server";
import { DEFAULT_IDLE_MINUTES } from "./constants";

export interface StoreSettingsLite {
  storeName: string;
  adminIdleTimeoutMinutes: number;
  currency: string;
  timezone: string;
  orderNumberPrefix: string;
  lowStockThreshold: number;
}

const DEFAULTS: StoreSettingsLite = {
  storeName: "Admin",
  adminIdleTimeoutMinutes: DEFAULT_IDLE_MINUTES,
  currency: "USD",
  timezone: "UTC",
  orderNumberPrefix: "",
  lowStockThreshold: 5,
};

/** Redis-cached (60s, invalidated on save). Falls back to defaults if everything is down. */
export async function getStoreSettings(): Promise<StoreSettingsLite> {
  try {
    return await cached(CACHE_KEYS.storeSettings, 60, async () => {
      const { data, error } = await createPublicClient()
        .from("store_settings")
        .select("store_name, admin_idle_timeout_minutes, currency, timezone, order_number_prefix, low_stock_threshold")
        .single();
      if (error) throw new Error(error.message);
      return {
        storeName: data.store_name,
        adminIdleTimeoutMinutes: data.admin_idle_timeout_minutes,
        currency: data.currency,
        timezone: data.timezone,
        orderNumberPrefix: data.order_number_prefix,
        lowStockThreshold: data.low_stock_threshold,
      };
    });
  } catch (err) {
    console.error("store settings unavailable, using defaults", err);
    return DEFAULTS;
  }
}
