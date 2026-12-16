"use server";

import { addressInput, uuid } from "@ecom/validation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fail, type FormState } from "@/lib/form-state";
import { createClient } from "@/lib/supabase";

/*
 * Saved addresses and the preferred delivery method. Writes go through the
 * shopper's own client: RLS limits them to their rows, and the profile guard
 * trigger lets customers change only full_name and preferred_delivery_method_id.
 */

async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  return data?.claims ? { supabase, userId: data.claims.sub } : null;
}

const formText = (v: FormDataEntryValue | null) => (typeof v === "string" ? v : "");
const blankToUndefined = (v: FormDataEntryValue | null) => (typeof v === "string" && v.trim() ? v : undefined);

export async function addAddress(_prev: FormState, fd: FormData): Promise<FormState> {
  const auth = await requireUser();
  if (!auth) return fail("Please sign in again.");
  const parsed = addressInput.safeParse({
    label: fd.get("label") ?? "",
    fullName: fd.get("fullName"),
    phone: blankToUndefined(fd.get("phone")),
    line1: fd.get("line1"),
    line2: blankToUndefined(fd.get("line2")),
    city: fd.get("city"),
    region: blankToUndefined(fd.get("region")),
    postalCode: blankToUndefined(fd.get("postalCode")),
    country: formText(fd.get("country")).trim().toUpperCase(),
    isDefault: fd.get("isDefault") === "on",
  });
  if (!parsed.success) return fail("Please check the highlighted fields.", { fieldErrors: z.flattenError(parsed.error).fieldErrors });
  const a = parsed.data;
  const { supabase, userId } = auth;
  const { count } = await supabase.from("addresses").select("id", { count: "exact", head: true }).eq("profile_id", userId);
  if ((count ?? 0) >= 20) return fail("You can save up to 20 addresses.");
  const makeDefault = a.isDefault || count === 0;
  if (makeDefault) await supabase.from("addresses").update({ is_default: false }).eq("profile_id", userId).eq("is_default", true);
  const { error } = await supabase.from("addresses").insert({
    profile_id: userId, label: a.label, full_name: a.fullName, phone: a.phone ?? null, line1: a.line1, line2: a.line2 ?? null,
    city: a.city, region: a.region ?? null, postal_code: a.postalCode ?? null, country: a.country, is_default: makeDefault,
  });
  if (error) {
    console.error("add address failed", error.message);
    return fail("We couldn't save that address. Please try again.");
  }
  revalidatePath("/account/addresses");
  return { status: "success", message: "Address saved." };
}

export async function deleteAddress(fd: FormData): Promise<void> {
  const auth = await requireUser();
  const id = uuid.safeParse(fd.get("id"));
  if (!auth || !id.success) return;
  await auth.supabase.from("addresses").delete().eq("id", id.data).eq("profile_id", auth.userId);
  revalidatePath("/account/addresses");
}

export async function makeDefaultAddress(fd: FormData): Promise<void> {
  const auth = await requireUser();
  const id = uuid.safeParse(fd.get("id"));
  if (!auth || !id.success) return;
  // One default per profile (unique partial index): clear, then set.
  await auth.supabase.from("addresses").update({ is_default: false }).eq("profile_id", auth.userId).eq("is_default", true);
  await auth.supabase.from("addresses").update({ is_default: true }).eq("id", id.data).eq("profile_id", auth.userId);
  revalidatePath("/account/addresses");
}

export async function setPreferredDelivery(fd: FormData): Promise<void> {
  const auth = await requireUser();
  if (!auth) return;
  const raw = fd.get("methodId");
  const id = raw ? uuid.safeParse(raw) : { success: true as const, data: null };
  if (!id.success) return;
  await auth.supabase.from("profiles").update({ preferred_delivery_method_id: id.data }).eq("id", auth.userId);
  revalidatePath("/account/addresses");
}
