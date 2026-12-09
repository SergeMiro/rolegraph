import { NextResponse } from "next/server";
import { guardRole } from "@/lib/auth";
import { getDb } from "@/lib/db";

const PRICES: Record<string, number> = { "Boiler service": 12000, "Window repair": 9000, "Plumbing check": 9000 };

export async function GET() {
  const user = await guardRole("client", "admin");
  if (user instanceof NextResponse) return user;
  const db = getDb();
  const rows =
    user.role === "admin"
      ? db.prepare("SELECT * FROM orders ORDER BY id").all()
      : db.prepare("SELECT * FROM orders WHERE client_id = ? ORDER BY id").all(user.id);
  return NextResponse.json(rows);
}

export async function POST(request: Request) {
  const user = await guardRole("client");
  if (user instanceof NextResponse) return user;
  const body = (await request.json().catch(() => ({}))) as { product?: unknown; quantity?: unknown; notes?: unknown };
  const price = typeof body.product === "string" ? PRICES[body.product] : undefined;
  const quantity = Number(body.quantity);
  if (price === undefined) return NextResponse.json({ error: "Unknown product", field: "product" }, { status: 400 });
  // DEFECT: should be `quantity < 1`; quantity 0 reaches the DB CHECK constraint and throws (500).
  if (!Number.isInteger(quantity) || quantity < 0) {
    return NextResponse.json({ error: "Quantity must be a positive whole number", field: "quantity" }, { status: 400 });
  }
  const notes = typeof body.notes === "string" ? body.notes.slice(0, 200) : "";
  const result = getDb()
    .prepare("INSERT INTO orders (client_id, product, quantity, notes, total_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(user.id, body.product as string, quantity, notes, price * quantity, new Date().toISOString());
  return NextResponse.json({ id: Number(result.lastInsertRowid) }, { status: 201 });
}
