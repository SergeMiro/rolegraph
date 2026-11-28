import { NextResponse } from "next/server";
import { guardRole } from "@/lib/auth";
import { getDb, type RepairRequest } from "@/lib/db";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await guardRole("technician");
  if (user instanceof NextResponse) return user;
  const { id } = await params;
  const db = getDb();
  const row = db.prepare("SELECT * FROM requests WHERE id = ?").get(Number(id)) as RepairRequest | undefined;
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (row.status !== "new") return NextResponse.json({ error: "Only new requests can be taken" }, { status: 409 });
  db.prepare("UPDATE requests SET status = 'in_progress', technician_id = ? WHERE id = ?").run(user.id, row.id);
  return NextResponse.json({ ok: true });
}
