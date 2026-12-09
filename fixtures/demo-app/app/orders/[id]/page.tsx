import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { getDb, type Order } from "@/lib/db";

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  await requireRole("client", "admin");
  const { id } = await params;
  // DEFECT: no owner check, a client can open another client's order.
  const order = getDb().prepare("SELECT * FROM orders WHERE id = ?").get(Number(id)) as Order | undefined;
  if (!order) notFound();
  return (
    <>
      <h1>Order #{order.id}</h1>
      <dl>
        <dt>Product</dt><dd>{order.product}</dd>
        <dt>Quantity</dt><dd>{order.quantity}</dd>
        <dt>Notes</dt><dd>{order.notes || "—"}</dd>
        <dt>Total</dt><dd>€{(order.total_cents / 100).toFixed(2)}</dd>
      </dl>
    </>
  );
}
