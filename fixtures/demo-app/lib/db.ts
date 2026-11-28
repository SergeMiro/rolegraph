import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

let db: DatabaseSync | undefined;

export function getDb(): DatabaseSync {
  if (!db) {
    db = new DatabaseSync(process.env.DEMO_DB ?? join(process.cwd(), "data", "app.db"));
    db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  }
  return db;
}

export type Role = "admin" | "client" | "developer" | "technician";
export interface User { id: number; email: string; name: string; role: Role }
export interface Order { id: number; client_id: number; product: string; quantity: number; notes: string; total_cents: number }
export interface RepairRequest {
  id: number; client_id: number; title: string; description: string;
  status: "new" | "in_progress" | "closed"; technician_id: number | null;
}
