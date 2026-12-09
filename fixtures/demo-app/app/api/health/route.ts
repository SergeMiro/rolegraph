import { NextResponse } from "next/server";
import { guardRole } from "@/lib/auth";
import { getDb } from "@/lib/db";

export async function GET() {
  const user = await guardRole("developer", "admin");
  if (user instanceof NextResponse) return user;
  const count = (t: string) => (getDb().prepare(`SELECT count(*) AS c FROM ${t}`).get() as { c: number }).c;
  return NextResponse.json({ ok: true, users: count("users"), orders: count("orders"), requests: count("requests") });
}
