import { redirect } from "next/navigation";
import Link from "next/link";
import { getCurrentProfile, roleHomePath } from "@/lib/auth/session";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  if (!isSupabaseConfigured()) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white p-6">
          <h1 className="text-xl font-semibold text-slate-900">SejukOps</h1>
          <p className="mt-2 text-sm text-slate-600">
            The application is built, but no Supabase environment is configured in this runtime.
            This is a setup state, not a live demo.
          </p>
          <ol className="mt-4 list-decimal space-y-1 pl-5 text-sm text-slate-700">
            <li>Copy <code>.env.example</code> to <code>.env.local</code>.</li>
            <li>Set the isolated Supabase URL and anon key.</li>
            <li>Apply reviewed migrations from <code>supabase/migrations</code>.</li>
            <li>Provision synthetic users with <code>npm run db:seed</code>.</li>
          </ol>
          <p className="mt-4 text-sm">
            <Link href="/login" className="font-medium text-blue-700 underline">
              Go to sign in
            </Link>
          </p>
        </div>
      </main>
    );
  }

  const profile = await getCurrentProfile();
  if (!profile) redirect("/login");
  redirect(roleHomePath(profile.role));
}