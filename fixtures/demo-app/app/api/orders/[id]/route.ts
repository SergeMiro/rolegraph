import { NextResponse } from "next/server";
import { guardRole } from "@/lib/auth";
import { getDb } from "@/lib/db";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await guardRole("client", "admin");
  if (user instanceof NextResponse) return user;
  const { id } = await params;
  // DEFECT: no owner check — any client can read any order by id.
  const order = getDb().prepare("SELECT * FROM orders WHERE id = ?").get(Number(id));
  if (!order) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(order);
}
