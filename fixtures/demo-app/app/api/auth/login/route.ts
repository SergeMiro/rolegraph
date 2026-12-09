import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { COOKIE, checkPassword, makeSession } from "@/lib/session";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { email?: unknown; password?: unknown };
  if (typeof body.email !== "string" || typeof body.password !== "string") {
    return NextResponse.json({ error: "Email and password are required" }, { status: 400 });
  }
  const row = getDb().prepare("SELECT id, password_hash FROM users WHERE email = ?").get(body.email) as
    | { id: number; password_hash: string }
    | undefined;
  if (!row || !checkPassword(body.password, row.password_hash)) {
    return NextResponse.json({ error: "Invalid email or password" }, { status: 400 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE, makeSession(row.id), { httpOnly: true, sameSite: "lax", path: "/" });
  return res;
}
