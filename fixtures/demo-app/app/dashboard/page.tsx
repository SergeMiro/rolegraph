import { requireUser } from "@/lib/auth";

export default async function Dashboard() {
  const user = await requireUser();
  return (
    <>
      <h1>Dashboard</h1>
      <p>
        Welcome, {user.name} ({user.role}).
      </p>
    </>
  );
}
