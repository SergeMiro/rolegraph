"use client";
import { useState } from "react";

export function HealthPanel() {
  const [data, setData] = useState("");
  return (
    <>
      <button type="button" onClick={async () => setData(await (await fetch("/api/health")).text())}>
        Check health
      </button>
      {data && <pre data-testid="health-output">{data}</pre>}
    </>
  );
}
