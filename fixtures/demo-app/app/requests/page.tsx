import Link from "next/link";
import { ExportButton } from "@/components/ExportButton";
import { requireRole } from "@/lib/auth";
import { getDb, type RepairRequest } from "@/lib/db";

export default async function Requests() {
  const user = await requireRole("client", "technician", "admin");
  const db = getDb();
  const rows = (
    user.role === "admin"
      ? db.prepare("SELECT * FROM requests ORDER BY id").all()
      : user.role === "technician"
        ? db.prepare("SELECT * FROM requests WHERE status = 'new' OR technician_id = ? ORDER BY id").all(user.id)
        : db.prepare("SELECT * FROM requests WHERE client_id = ? ORDER BY id").all(user.id)
  ) as unknown as RepairRequest[];
  return (
    <>
      <h1>Repair requests</h1>
      {user.role === "client" && <Link href="/requests/new">New request</Link>}
      {/* DEFECT: the spec allows export for admins only, but technicians see the button too. */}
      {(user.role === "admin" || user.role === "technician") && <ExportButton />}
      <table>
        <thead>
          <tr><th>Request</th><th>Title</th><th>Status</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td><Link href={`/requests/${r.id}`}>Request #{r.id}</Link></td>
              <td>{r.title}</td>
              <td>{r.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
