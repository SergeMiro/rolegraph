"use client";
import { useRouter } from "next/navigation";
import { FieldError } from "./FieldError";
import { fieldProps, useSubmit } from "./useSubmit";

export function OrderForm() {
  const router = useRouter();
  const { errors, general, busy, send } = useSubmit();
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const d = new FormData(e.currentTarget);
        const res = await send("/api/orders", "POST", {
          product: d.get("product"),
          quantity: Number(d.get("quantity")),
          notes: d.get("notes"),
        });
        if (res) router.push(`/orders/${res.id}`);
      }}
    >
      <label>
        Product
        <select name="product" required defaultValue="" {...fieldProps("product", errors)}>
          <option value="" disabled>Choose…</option>
          <option>Boiler service</option>
          <option>Window repair</option>
          <option>Plumbing check</option>
        </select>
      </label>
      <FieldError name="product" errors={errors} />
      <label>
        Quantity
        {/* DEFECT: min should be 1 */}
        <input name="quantity" type="number" min={0} max={20} required {...fieldProps("quantity", errors)} />
      </label>
      <FieldError name="quantity" errors={errors} />
      <label>
        Notes
        <textarea name="notes" maxLength={200} />
      </label>
      {general && <p role="alert">{general}</p>}
      <button type="submit" disabled={busy}>
        Place order
      </button>
    </form>
  );
}
