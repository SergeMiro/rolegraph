import { NextResponse } from "next/server";
import { guardRole } from "@/lib/auth";
import { getDb } from "@/lib/db";

export async function GET() {
  const user = await guardRole("client", "technician", "admin");
  if (user instanceof NextResponse) return user;
  const db = getDb();
  const rows =
    user.role === "admin"
      ? db.prepare("SELECT * FROM requests ORDER BY id").all()
      : user.role === "technician"
        ? db.prepare("SELECT * FROM requests WHERE status = 'new' OR technician_id = ? ORDER BY id").all(user.id)
        : db.prepare("SELECT * FROM requests WHERE client_id = ? ORDER BY id").all(user.id);
  return NextResponse.json(rows);
}

export async function POST(request: Request) {
  const user = await guardRole("client");
  if (user instanceof NextResponse) return user;
  const body = (await request.json().catch(() => ({}))) as { title?: unknown; description?: unknown };
  if (typeof body.title !== "string" || body.title.trim().length < 3) {
    return NextResponse.json({ error: "Title must have at least 3 characters", field: "title" }, { status: 400 });
  }
  const description = typeof body.description === "string" ? body.description : "";
  const result = getDb()
    .prepare("INSERT INTO requests (client_id, title, description, status, created_at) VALUES (?, ?, ?, 'new', ?)")
    .run(user.id, body.title.trim(), description, new Date().toISOString());
  return NextResponse.json({ id: Number(result.lastInsertRowid) }, { status: 201 });
}
