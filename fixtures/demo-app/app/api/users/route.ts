import { NextResponse } from "next/server";
import { guardRole } from "@/lib/auth";
import { getDb } from "@/lib/db";

export async function GET() {
  const user = await guardRole("admin");
  if (user instanceof NextResponse) return user;
  return NextResponse.json(getDb().prepare("SELECT id, email, name, role FROM users ORDER BY id").all());
}
