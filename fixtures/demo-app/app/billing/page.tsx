import { BillingForm } from "@/components/BillingForm";
import { requireRole } from "@/lib/auth";
import { getDb } from "@/lib/db";

interface Billing { customer_type: string; company_name: string | null; inn: string | null }

export default async function BillingPage() {
  const user = await requireRole("client");
  const row = getDb().prepare("SELECT * FROM billing WHERE user_id = ?").get(user.id) as Billing | undefined;
  return (
    <>
      <h1>Billing profile</h1>
      {row && (
        <p data-testid="billing-summary">
          Current profile: {row.customer_type}
          {row.company_name ? `, ${row.company_name}, INN ${row.inn}` : ""}
        </p>
      )}
      <BillingForm />
    </>
  );
}
