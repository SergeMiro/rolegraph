import { NextResponse } from "next/server";
import { guardRole } from "@/lib/auth";
import { getDb, type RepairRequest } from "@/lib/db";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await guardRole("admin");
  if (user instanceof NextResponse) return user;
  const { id } = await params;
  const db = getDb();
  const row = db.prepare("SELECT * FROM requests WHERE id = ?").get(Number(id)) as RepairRequest | undefined;
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (row.status !== "in_progress") return NextResponse.json({ error: "Only requests in progress can be closed" }, { status: 409 });
  db.prepare("UPDATE requests SET status = 'closed' WHERE id = ?").run(row.id);
  return NextResponse.json({ ok: true });
}
