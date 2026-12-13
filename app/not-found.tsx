import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <div className="max-w-md rounded-lg border border-slate-200 bg-white p-6 text-center">
        <h1 className="text-lg font-semibold text-slate-900">Page not found</h1>
        <p className="mt-2 text-sm text-slate-600">
          The page may not exist, or you may not have access to it.
        </p>
        <Link href="/" className="mt-4 inline-block text-sm font-medium text-blue-700 underline">
          Go to home
        </Link>
      </div>
    </main>
  );
}