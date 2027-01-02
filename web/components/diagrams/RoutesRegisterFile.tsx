import Link from "next/link";
import { ROUTE_REGISTERS } from "@/lib/content/landing-content";

/**
 * Where to go from the home page. Hrefs come from ROUTE_REGISTERS, derived
 * from NAV_ROUTES, so they never drift.
 */
export function RoutesRegisterFile() {
  return (
    <section aria-labelledby="routes-heading" className="mx-auto w-full max-w-5xl px-6 py-8">
      <h2 id="routes-heading" className="mb-4 font-book text-section">
        Where to go
      </h2>
      <ul className="sheet divide-y divide-line overflow-hidden">
        {ROUTE_REGISTERS.map((route) => (
          <li key={route.href}>
            <Link
              href={route.href}
              // Plain false, not the nav's hover wrapper: that wrapper needs
              // state and this file is a server component on purpose. The nav
              // carries the hover path for pointer users.
              prefetch={false}
              className="flex min-h-[56px] items-center px-5 text-said font-semibold underline-offset-4 hover:bg-hover hover:underline focus-visible:-outline-offset-2"
            >
              {route.label}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
