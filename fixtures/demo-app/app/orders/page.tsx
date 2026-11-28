import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { getDb, type Order } from "@/lib/db";

export default async function Orders() {
  const user = await requireRole("client", "admin");
  const db = getDb();
  const orders = (
    user.role === "admin"
      ? db.prepare("SELECT * FROM orders ORDER BY id").all()
      : db.prepare("SELECT * FROM orders WHERE client_id = ? ORDER BY id").all(user.id)
  ) as unknown as Order[];
  return (
    <>
      <h1>Orders</h1>
      {user.role === "client" && <Link href="/orders/new">New order</Link>}
      <table>
        <thead>
          <tr><th>Order</th><th>Product</th><th>Quantity</th></tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.id}>
              <td><Link href={`/orders/${o.id}`}>Order #{o.id}</Link></td>
              <td>{o.product}</td>
              <td>{o.quantity}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
