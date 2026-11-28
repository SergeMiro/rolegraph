import { notFound, redirect } from "next/navigation";
import { RequestActions } from "@/components/RequestActions";
import { requireRole } from "@/lib/auth";
import { getDb, type RepairRequest } from "@/lib/db";

export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireRole("client", "technician", "admin");
  const { id } = await params;
  const row = getDb().prepare("SELECT * FROM requests WHERE id = ?").get(Number(id)) as RepairRequest | undefined;
  if (!row) notFound();
  if (user.role === "client" && row.client_id !== user.id) redirect("/forbidden");
  return (
    <>
      <h1>Request #{row.id}: {row.title}</h1>
      <p>{row.description || "—"}</p>
      <p>
        Status: <strong data-testid="request-status">{row.status}</strong>
      </p>
      <RequestActions id={row.id} canTake={user.role === "technician" && row.status === "new"} canClose={user.role === "admin" && row.status === "in_progress"} />
    </>
  );
}
