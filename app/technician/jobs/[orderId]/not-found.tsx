import Link from "next/link";

export default function JobNotFound() {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 text-center">
      <h1 className="text-lg font-semibold text-slate-900">Job not found</h1>
      <p className="mt-2 text-sm text-slate-600">
        This job may not exist or is not assigned to you.
      </p>
      <Link href="/technician/jobs" className="mt-4 inline-block text-sm font-medium text-blue-700 underline">
        Back to My Jobs
      </Link>
    </div>
  );
}