import { DeleteUserButton } from "@/components/DeleteUserButton";
import { requireRole } from "@/lib/auth";
import { getDb, type User } from "@/lib/db";

export default async function UsersPage() {
  await requireRole("admin");
  const users = getDb().prepare("SELECT id, email, name, role FROM users ORDER BY id").all() as unknown as User[];
  return (
    <>
      <h1>Users</h1>
      <table>
        <thead>
          <tr><th>Name</th><th>Email</th><th>Role</th><th /></tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>{u.name}</td>
              <td>{u.email}</td>
              <td>{u.role}</td>
              <td><DeleteUserButton id={u.id} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
