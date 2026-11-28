import { RequestForm } from "@/components/RequestForm";
import { requireRole } from "@/lib/auth";

export default async function NewRequest() {
  await requireRole("client");
  return (
    <>
      <h1>New repair request</h1>
      <RequestForm />
    </>
  );
}
