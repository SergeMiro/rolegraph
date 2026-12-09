import { NextResponse } from "next/server";
import { guardRole } from "@/lib/auth";
import { getDb, type RepairRequest } from "@/lib/db";

export async function GET() {
  const user = await guardRole("admin");
  if (user instanceof NextResponse) return user;
  const rows = getDb().prepare("SELECT * FROM requests ORDER BY id").all() as unknown as RepairRequest[];
  const csv = ["id,title,status", ...rows.map((r) => `${r.id},"${r.title.replace(/"/g, '""')}",${r.status}`)].join("\n");
  return new NextResponse(csv, { headers: { "content-type": "text/csv" } });
}
