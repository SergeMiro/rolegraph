"use client";
import { useRouter } from "next/navigation";

export function DeleteUserButton({ id }: { id: number }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={async () => {
        await fetch(`/api/users/${id}`, { method: "DELETE" });
        router.refresh();
      }}
    >
      Delete
    </button>
  );
}
