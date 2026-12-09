// Creates (or resets) data/app.db with the demo schema and seed data.
// Runs against the live file, so a running app sees the reset immediately.
import { DatabaseSync } from "node:sqlite";
import { scryptSync } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = process.env.DEMO_DB ?? join(root, "data", "app.db");
if (process.argv.includes("--if-missing") && existsSync(file)) process.exit(0);
mkdirSync(dirname(file), { recursive: true });

const db = new DatabaseSync(file);
db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
const hash = (password, salt) => `${salt}:${scryptSync(password, salt, 32).toString("hex")}`;

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','client','developer','technician')),
  password_hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, product TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0), notes TEXT NOT NULL DEFAULT '',
  total_cents INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('new','in_progress','closed')), technician_id INTEGER, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS billing (
  user_id INTEGER PRIMARY KEY, customer_type TEXT NOT NULL, company_name TEXT, inn TEXT, email_invoices INTEGER NOT NULL DEFAULT 0);
`);

const users = [
  [1, "admin@demo.test", "Alice Admin", "admin"],
  [2, "admin2@demo.test", "Adam Admin", "admin"],
  [3, "client@demo.test", "Carla Client", "client"],
  [4, "client2@demo.test", "Chris Client", "client"],
  [5, "tech@demo.test", "Tina Technician", "technician"],
  [6, "tech2@demo.test", "Tom Technician", "technician"],
  [7, "dev@demo.test", "Dana Developer", "developer"],
  [8, "dev2@demo.test", "Dan Developer", "developer"],
];
const t = "2026-11-01T10:00:00.000Z";
db.exec("BEGIN");
db.exec("DELETE FROM users; DELETE FROM orders; DELETE FROM requests; DELETE FROM billing;");
const insUser = db.prepare("INSERT INTO users (id, email, name, role, password_hash) VALUES (?, ?, ?, ?, ?)");
for (const [id, email, name, role] of users) insUser.run(id, email, name, role, hash("demo1234", `salt${id}`));
const insOrder = db.prepare("INSERT INTO orders (id, client_id, product, quantity, notes, total_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
insOrder.run(1, 3, "Boiler service", 1, "Basement boiler", 12000, t);
insOrder.run(2, 3, "Window repair", 2, "", 18000, t);
insOrder.run(3, 4, "Plumbing check", 1, "Private: second client", 9000, t);
const insReq = db.prepare("INSERT INTO requests (id, client_id, title, description, status, technician_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
insReq.run(1, 3, "Leaking tap", "Kitchen tap drips", "new", null, t);
insReq.run(2, 4, "Broken heater", "No heat in bedroom", "in_progress", 5, t);
insReq.run(3, 3, "Door lock", "Fixed last week", "closed", 5, t);
db.exec("COMMIT");
db.close();
console.error(`seeded ${file}`);
