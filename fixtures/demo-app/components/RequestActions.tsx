"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export function RequestActions({ id, canTake, canClose }: { id: number; canTake: boolean; canClose: boolean }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const post = async (action: string) => {
    const res = await fetch(`/api/requests/${id}/${action}`, { method: "POST" });
    if (!res.ok) setError("Action failed");
    router.refresh();
  };
  return (
    <div>
      {canTake && (
        <button type="button" onClick={() => post("take")}>
          Take in work
        </button>
      )}
      {canClose && (
        <button type="button" onClick={() => post("close")}>
          Close request
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
