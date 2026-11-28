import { createHmac, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { getDb, type User } from "./db";

// Stateless signed cookie, so a DB reset does not log anybody out.
const SECRET = process.env.DEMO_SECRET ?? "demo-secret-change-me";
export const COOKIE = "sid";

const sign = (id: number) => createHmac("sha256", SECRET).update(String(id)).digest("hex");
export const makeSession = (id: number) => `${id}.${sign(id)}`;

export async function currentUser(): Promise<User | null> {
  const raw = (await cookies()).get(COOKIE)?.value;
  if (!raw) return null;
  const [id, sig] = raw.split(".");
  const expected = sign(Number(id));
  if (!sig || sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  const user = getDb().prepare("SELECT id, email, name, role FROM users WHERE id = ?").get(Number(id));
  return (user as User | undefined) ?? null;
}

export function checkPassword(password: string, stored: string): boolean {
  const [salt, hex] = stored.split(":");
  if (!salt || !hex) return false;
  const got = scryptSync(password, salt, 32);
  return timingSafeEqual(got, Buffer.from(hex, "hex"));
}
