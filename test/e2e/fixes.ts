import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DemoCopy } from "./copy.ts";

/** Prepared fixes for the planted defects, keyed by a regex on the finding id. */
export const FIXES: { name: string; match: RegExp; apply(c: DemoCopy): void }[] = [
  {
    name: "role check on DELETE /api/users/[id]",
    match: /^api_leak:[a-z]+:DELETE:\/api\/users\/:id$/,
    apply(c) {
      c.patch("app/api/users/[id]/route.ts", 'import { getDb } from "@/lib/db";', 'import { getDb } from "@/lib/db";\nimport { guardRole } from "@/lib/auth";');
      c.patch("app/api/users/[id]/route.ts", "  const { id } = await params;", '  const user = await guardRole("admin");\n  if (user instanceof NextResponse) return user;\n  const { id } = await params;');
    },
  },
  {
    name: "owner check on orders (API)",
    match: /^api_leak:client:GET:\/api\/orders\/:id$/,
    apply(c) {
      c.patch(
        "app/api/orders/[id]/route.ts",
        "  const order = getDb().prepare(\"SELECT * FROM orders WHERE id = ?\").get(Number(id));\n  if (!order)",
        "  const order = getDb().prepare(\"SELECT * FROM orders WHERE id = ?\").get(Number(id)) as { client_id: number } | undefined;\n  if (!order || (user.role === \"client\" && order.client_id !== user.id))",
      );
    },
  },
  {
    name: "owner check on orders (page)",
    match: /^api_leak:client:GET:\/orders\/:id$/,
    apply(c) {
      c.patch("app/orders/[id]/page.tsx", 'import { notFound } from "next/navigation";', 'import { notFound, redirect } from "next/navigation";');
      c.patch("app/orders/[id]/page.tsx", '  await requireRole("client", "admin");', '  const user = await requireRole("client", "admin");');
      c.patch("app/orders/[id]/page.tsx", "  if (!order) notFound();", '  if (!order) notFound();\n  if (user.role === "client" && order.client_id !== user.id) redirect("/forbidden");');
    },
  },
  {
    name: "export button for admins only",
    match: /^unexpected:ui:technician:button:Export$/,
    apply(c) {
      c.patch("app/requests/page.tsx", '{(user.role === "admin" || user.role === "technician") && <ExportButton />}', '{user.role === "admin" && <ExportButton />}');
    },
  },
  {
    name: "quantity must be at least 1",
    match: /quantity=min\(0\)/,
    apply(c) {
      c.patch("app/api/orders/route.ts", "quantity < 0)", "quantity < 1)");
      c.patch("components/OrderForm.tsx", "min={0}", "min={1}");
    },
  },
  {
    name: "implement /admin/reports",
    match: /^missing:route:\/admin\/reports$/,
    apply(c) {
      mkdirSync(join(c.dir, "app/admin/reports"), { recursive: true });
      writeFileSync(
        join(c.dir, "app/admin/reports/page.tsx"),
        `import { requireRole } from "@/lib/auth";
import { getDb } from "@/lib/db";

export default async function Reports() {
  await requireRole("admin");
  const rows = getDb().prepare("SELECT product, SUM(total_cents) AS cents FROM orders GROUP BY product ORDER BY product").all() as { product: string; cents: number }[];
  return (
    <>
      <h1>Monthly reports</h1>
      <table>
        <tbody>
          {rows.map((r) => (
            <tr key={r.product}><td>{r.product}</td><td>€{(r.cents / 100).toFixed(2)}</td></tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
`,
      );
    },
  },
];

export function fixFor(id: string) {
  return FIXES.find((f) => f.match.test(id));
}
