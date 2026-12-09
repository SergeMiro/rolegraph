import { HealthPanel } from "@/components/HealthPanel";
import { requireRole } from "@/lib/auth";

export default async function HealthPage() {
  await requireRole("developer", "admin");
  return (
    <>
      <h1>System health</h1>
      <HealthPanel />
    </>
  );
}
