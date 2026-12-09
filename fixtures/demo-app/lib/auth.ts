import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import type { Role, User } from "./db";
import { currentUser } from "./session";

/** Pages: redirect to /login when signed out, to /forbidden when the role is wrong. */
export async function requireUser(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/login");
  return user;
}

export async function requireRole(...roles: Role[]): Promise<User> {
  const user = await requireUser();
  if (!roles.includes(user.role)) redirect("/forbidden");
  return user;
}

/** Route handlers: return the user, or a 401/403 response to send back. */
export async function guardUser(): Promise<User | NextResponse> {
  const user = await currentUser();
  return user ?? NextResponse.json({ error: "Sign in required" }, { status: 401 });
}

export async function guardRole(...roles: Role[]): Promise<User | NextResponse> {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  if (!roles.includes(user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  return user;
}
