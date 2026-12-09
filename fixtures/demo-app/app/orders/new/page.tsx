import { OrderForm } from "@/components/OrderForm";
import { requireRole } from "@/lib/auth";

export default async function NewOrder() {
  await requireRole("client");
  return (
    <>
      <h1>New order</h1>
      <OrderForm />
    </>
  );
}
