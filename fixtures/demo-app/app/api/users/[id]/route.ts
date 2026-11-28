import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";

// DEFECT: no role check at all — anybody can delete any user.
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = getDb().prepare("DELETE FROM users WHERE id = ?").run(Number(id));
  if (!result.changes) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
