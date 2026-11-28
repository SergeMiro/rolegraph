import Link from "next/link";
import type { ReactNode } from "react";
import { LogoutButton } from "@/components/LogoutButton";
import { currentUser } from "@/lib/session";
import "./globals.css";

export const metadata = { title: "FixIt Portal" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await currentUser();
  const role = user?.role;
  return (
    <html lang="en">
      <body>
        <nav aria-label="Main">
          <Link href="/">Home</Link>
          {user && <Link href="/dashboard">Dashboard</Link>}
          {(role === "client" || role === "admin") && <Link href="/orders">Orders</Link>}
          {(role === "client" || role === "technician" || role === "admin") && <Link href="/requests">Requests</Link>}
          {role === "client" && <Link href="/billing">Billing</Link>}
          {role === "admin" && <Link href="/admin/users">Users</Link>}
          {(role === "developer" || role === "admin") && <Link href="/dev/health">Health</Link>}
          <span className="spacer" />
          {user ? <LogoutButton /> : <Link href="/login">Sign in</Link>}
        </nav>
        <main>{children}</main>
      </body>
    </html>
  );
}
