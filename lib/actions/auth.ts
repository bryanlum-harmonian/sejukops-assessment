"use server";

import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "../supabase/server";
import { roleHomePath } from "../auth/session";
import type { UserRole } from "../domain/types";
import { selectOne } from "../supabase/typed-select";

export interface LoginResult {
  ok: boolean;
  error?: string;
}

export async function loginAction(formData: FormData): Promise<LoginResult> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!email || !password) {
    return { ok: false, error: "Email and password are required." };
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    return { ok: false, error: "Invalid email or password." };
  }

  const profile = await selectOne<{ role: UserRole; active: boolean }>(
    supabase.from("profiles").select("role, active").eq("id", data.user.id).maybeSingle()
  );
  if (!profile || !profile.active) {
    await supabase.auth.signOut();
    return { ok: false, error: "This account is not active." };
  }

  redirect(safeNextPath(String(formData.get("next") ?? ""), roleHomePath(profile.role as UserRole)));
}

/**
 * Return to the page that asked for sign-in, but only inside the signed-in role's own area and only
 * as a same-site path. Anything else goes to the role's home page, and so does the bare area path
 * ("/manager"), which has no page of its own.
 */
function safeNextPath(next: string, home: string): string {
  const area = `/${home.split("/")[1]}`;
  if (!/^\/[A-Za-z0-9/_-]*$/.test(next)) return home;
  return /^\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]/.test(next) && next.startsWith(`${area}/`) ? next : home;
}

export async function logoutAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect("/login");
}