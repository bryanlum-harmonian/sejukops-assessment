"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAction } from "@/lib/actions/auth";
import type { UserRole } from "@/lib/domain/types";

interface NavItem {
  href: string;
  label: string;
  icon: string;
}

const NAV_BY_ROLE: Record<UserRole, NavItem[]> = {
  admin: [
    { href: "/admin/orders", label: "Orders", icon: "📋" },
    { href: "/admin/whatsapp-test", label: "WhatsApp Test", icon: "💬" },
  ],
  technician: [{ href: "/technician/jobs", label: "My Jobs", icon: "🛠️" }],
  manager: [
    { href: "/manager/review", label: "Review", icon: "✅" },
    { href: "/manager/dashboard", label: "KPI Dashboard", icon: "📊" },
    { href: "/manager/assistant", label: "AI Query", icon: "💬" },
    { href: "/manager/documents", label: "Documents", icon: "📄" },
  ],
};

export function AppShell({
  role,
  displayName,
  branchLabel,
  hiddenHrefs = [],
  children,
}: {
  role: UserRole;
  displayName: string;
  branchLabel: string;
  /** Pages for features switched off in this environment. */
  hiddenHrefs?: string[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const items = NAV_BY_ROLE[role].filter((item) => !hiddenHrefs.includes(item.href));
  const mobileBottom = role === "technician";

  return (
    <div className="min-h-screen bg-slate-50">
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>

      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-slate-200 bg-white md:flex">
        <div className="flex h-16 items-center border-b border-slate-200 px-5">
          <span className="text-lg font-semibold tracking-tight text-slate-900">SejukOps</span>
        </div>
        <nav aria-label="Primary" className="flex-1 space-y-1 p-3">
          {items.map((item) => (
            <NavLink key={item.href} item={item} active={pathname.startsWith(item.href)} />
          ))}
        </nav>
        <div className="border-t border-slate-200 p-4 text-sm">
          <p className="font-medium text-slate-900">{displayName}</p>
          <p className="text-xs capitalize text-slate-500">
            {role} · {branchLabel}
          </p>
          <form action={logoutAction} className="mt-3">
            <button
              type="submit"
              className="min-h-11 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
            >
              Sign out
            </button>
          </form>
        </div>
      </aside>

      {/* Mobile header */}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-slate-200 bg-white px-4 md:hidden">
        <span className="font-semibold text-slate-900">SejukOps</span>
        <div className="flex items-center gap-2">
          <span className="max-w-32 truncate text-xs text-slate-500">{displayName}</span>
          <form action={logoutAction}>
            <button
              type="submit"
              className="min-h-11 rounded-md border border-slate-300 px-3 text-xs text-slate-700"
              aria-label="Sign out"
            >
              Sign out
            </button>
          </form>
        </div>
      </header>

      <div className="md:pl-60">
        {/* Mobile navigation for manager/admin (technician uses bottom nav) */}
        {!mobileBottom ? (
          <nav
            aria-label="Mobile primary"
            className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-white px-3 py-2 md:hidden"
          >
            {items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={pathname.startsWith(item.href) ? "page" : undefined}
                className={`flex min-h-11 shrink-0 items-center gap-2 rounded-md px-3 text-sm ${
                  pathname.startsWith(item.href)
                    ? "bg-blue-50 font-medium text-blue-800"
                    : "text-slate-700"
                }`}
              >
                <span aria-hidden>{item.icon}</span>
                {item.label}
              </Link>
            ))}
          </nav>
        ) : null}
        <main id="main-content" className={`mx-auto max-w-6xl p-4 sm:p-6 ${mobileBottom ? "pb-24" : "pb-10"}`}>
          {children}
        </main>
      </div>

      {/* Technician mobile bottom navigation */}
      {mobileBottom ? (
        <nav
          aria-label="Technician navigation"
          className="fixed inset-x-0 bottom-0 z-30 flex border-t border-slate-200 bg-white md:hidden"
        >
          {items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={pathname.startsWith(item.href) ? "page" : undefined}
              className={`flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs ${
                pathname.startsWith(item.href)
                  ? "font-semibold text-blue-700"
                  : "text-slate-600"
              }`}
            >
              <span aria-hidden>{item.icon}</span>
              {item.label}
            </Link>
          ))}
        </nav>
      ) : null}
    </div>
  );
}

function NavLink({ item, active }: { item: NavItem; active: boolean }) {
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={`flex min-h-11 items-center gap-3 rounded-md px-3 py-2 text-sm ${
        active ? "bg-blue-50 font-medium text-blue-800" : "text-slate-700 hover:bg-slate-50"
      }`}
    >
      <span aria-hidden>{item.icon}</span>
      {item.label}
    </Link>
  );
}

export function ManagerNav({
  displayName,
  branchLabel,
}: {
  displayName: string;
  branchLabel: string;
}) {
  return <AppShell role="manager" displayName={displayName} branchLabel={branchLabel}>{null}</AppShell>;
}