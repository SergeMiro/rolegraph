"use client";
import { useRouter } from "next/navigation";
import { FieldError } from "./FieldError";
import { fieldProps, useSubmit } from "./useSubmit";

export function RequestForm() {
  const router = useRouter();
  const { errors, general, busy, send } = useSubmit();
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const d = new FormData(e.currentTarget);
        const res = await send("/api/requests", "POST", { title: d.get("title"), description: d.get("description") });
        if (res) router.push(`/requests/${res.id}`);
      }}
    >
      <label>
        Title
        <input name="title" required minLength={3} maxLength={80} {...fieldProps("title", errors)} />
      </label>
      <FieldError name="title" errors={errors} />
      <label>
        Description
        <textarea name="description" maxLength={500} />
      </label>
      {general && <p role="alert">{general}</p>}
      <button type="submit" disabled={busy}>
        Submit request
      </button>
    </form>
  );
}
