"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getAccessToken, useIdentity } from "@/lib/auth-client";
import { USER_ROLES } from "@/lib/identity";
import Link from "next/link";

type AdminUser = {
  id: string;
  email: string;
  full_name: string;
  account_status: "active" | "suspended" | "disabled";
  created_at: string;
  roles: string[];
};

export default function AdminPage() {
  const router = useRouter();
  const { identity, loading } = useIdentity();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");

  useEffect(() => {
    if (loading) return;
    if (!identity) {
      router.replace("/login");
      return;
    }
    if (!identity.isAdministrator) {
      router.replace("/dashboard");
      return;
    }
    void loadUsers();
  }, [identity, loading, router]);

  async function loadUsers() {
    const token = await getAccessToken();
    if (!token) return;
    const response = await fetch("/api/admin/users", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (!response.ok) {
      setError("Admin user data could not be loaded.");
      return;
    }
    const body = await response.json();
    setUsers(body.users);
  }

  async function updateStatus(userId: string, accountStatus: "active" | "suspended" | "disabled") {
    setBusyId(userId);
    setError("");
    const token = await getAccessToken();
    const response = await fetch("/api/admin/users", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ userId, accountStatus }),
    });
    if (!response.ok) {
      setError("Account status could not be changed.");
    } else {
      await loadUsers();
    }
    setBusyId("");
  }

  async function updateRoles(userId: string, role: string) {
    setBusyId(userId);
    setError("");
    const token = await getAccessToken();
    const response = await fetch("/api/admin/users", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ userId, roles: [role] }),
    });
    if (!response.ok) {
      setError("User roles could not be changed.");
    } else {
      await loadUsers();
    }
    setBusyId("");
  }

  if (loading || !identity) {
    return <main className="page-shell"><p className="center-note">Loading admin dashboard...</p></main>;
  }

  return (
    <main className="page-shell admin-shell">
      <section className="dashboard-header">
        <div>
          <p className="eyebrow">Administration</p>
          <h1 className="card-title">User management</h1>
        </div>
        <div className="admin-total"><strong>{users.length}</strong><span>Total users</span></div>
      </section>
      {error && <p className="error-message" role="alert">{error}</p>}
      <p><Link className="secondary-button" href="/admin/organizations">Review organization verification</Link></p>
      <section className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr><th>User</th><th>Roles</th><th>Status</th><th>Joined</th><th>Action</th></tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id}>
                <td><strong>{user.full_name}</strong><span>{user.email}</span></td>
                <td>
                  <span>{user.roles.join(", ") || "None"}</span>
                  <select
                    className="select-input status-select"
                    value=""
                    disabled={busyId === user.id}
                    onChange={(event) => event.target.value && void updateRoles(user.id, event.target.value)}
                    aria-label={`Change roles for ${user.full_name}`}
                  >
                    <option value="">Set role...</option>
                    {[...USER_ROLES, "Administrator"].map((role) => (
                      <option value={role} key={role}>{role}</option>
                    ))}
                  </select>
                </td>
                <td><span className={`status-pill ${user.account_status}`}>{user.account_status}</span></td>
                <td>{new Date(user.created_at).toLocaleDateString()}</td>
                <td>
                  <select
                    className="select-input status-select"
                    value={user.account_status}
                    disabled={busyId === user.id}
                    onChange={(event) => void updateStatus(user.id, event.target.value as "active" | "suspended" | "disabled")}
                  >
                    <option value="active">Active</option>
                    <option value="suspended">Suspended</option>
                    <option value="disabled">Disabled</option>
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
