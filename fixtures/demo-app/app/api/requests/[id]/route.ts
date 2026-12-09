import { NextResponse } from "next/server";
import { guardRole } from "@/lib/auth";
import { getDb, type RepairRequest } from "@/lib/db";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await guardRole("client", "technician", "admin");
  if (user instanceof NextResponse) return user;
  const { id } = await params;
  const row = getDb().prepare("SELECT * FROM requests WHERE id = ?").get(Number(id)) as RepairRequest | undefined;
  if (!row || (user.role === "client" && row.client_id !== user.id)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  return NextResponse.json(row);
}
