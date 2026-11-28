import { NextResponse } from "next/server";
import { guardRole } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { isValidInn } from "@/lib/inn";

export async function GET() {
  const user = await guardRole("client");
  if (user instanceof NextResponse) return user;
  const row = getDb().prepare("SELECT * FROM billing WHERE user_id = ?").get(user.id);
  return NextResponse.json(row ?? null);
}

export async function PUT(request: Request) {
  const user = await guardRole("client");
  if (user instanceof NextResponse) return user;
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const type = body.customerType;
  if (type !== "individual" && type !== "company") {
    return NextResponse.json({ error: "Choose a customer type", field: "customerType" }, { status: 400 });
  }
  let companyName: string | null = null;
  let inn: string | null = null;
  if (type === "company") {
    if (typeof body.companyName !== "string" || !body.companyName.trim()) {
      return NextResponse.json({ error: "Company name is required", field: "companyName" }, { status: 400 });
    }
    if (typeof body.inn !== "string" || !isValidInn(body.inn)) {
      return NextResponse.json({ error: "INN is not valid: 10 digits with a correct check digit", field: "inn" }, { status: 400 });
    }
    companyName = body.companyName.trim();
    inn = body.inn;
  }
  getDb()
    .prepare(
      "INSERT INTO billing (user_id, customer_type, company_name, inn, email_invoices) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(user_id) DO UPDATE SET customer_type = excluded.customer_type, company_name = excluded.company_name, inn = excluded.inn, email_invoices = excluded.email_invoices",
    )
    .run(user.id, type, companyName, inn, body.emailInvoices ? 1 : 0);
  return NextResponse.json({ ok: true });
}
