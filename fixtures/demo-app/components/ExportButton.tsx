"use client";
import { useState } from "react";

export function ExportButton() {
  const [msg, setMsg] = useState("");
  return (
    <>
      <button
        type="button"
        onClick={async () => {
          const res = await fetch("/api/requests/export");
          setMsg(res.ok ? `Exported ${(await res.text()).split("\n").length - 1} requests` : "Export failed");
        }}
      >
        Export
      </button>
      {msg && <span role="status">{msg}</span>}
    </>
  );
}
