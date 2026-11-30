"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useIdentity } from "@/lib/auth-client";
import { createSupabaseBrowserClient } from "@/lib/supabase-browser";

export default function DashboardPage() {
  const router = useRouter();
  const { identity, loading } = useIdentity();
  const [logoutError, setLogoutError] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    if (!loading && !identity && !loggingOut) {
      router.replace("/login");
    }
  }, [identity, loading, loggingOut, router]);

  async function logout() {
    setLogoutError("");
    setLoggingOut(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) {
        throw error;
      }
      router.replace("/login");
    } catch (error) {
      console.error("Logout failed.", error);
      setLogoutError("We could not log you out. Please try again.");
      setLoggingOut(false);
    }
  }

  if (loading) {
    return <main className="page-shell"><p className="center-note">Loading your dashboard...</p></main>;
  }
  if (!identity) {
    return null;
  }

  return (
    <main className="page-shell dashboard-shell">
      <section className="dashboard-header">
        <div className="avatar">
          {identity.profile.profilePicture ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={identity.profile.profilePicture} alt="" />
          ) : (
            <span>{identity.user.fullName.slice(0, 1).toUpperCase()}</span>
          )}
        </div>
        <div>
          <p className="eyebrow">User dashboard</p>
          <h1 className="card-title">Welcome, {identity.user.fullName}</h1>
        </div>
        <button className="secondary-button" type="button" onClick={logout} disabled={loggingOut}>
          {loggingOut ? "Logging out..." : "Log out"}
        </button>
      </section>
      {logoutError && <p className="error-message" role="alert">{logoutError}</p>}

      <section className="dashboard-grid">
        <article className="content-card dashboard-card">
          <h2>Account</h2>
          <dl>
            <div><dt>Email</dt><dd>{identity.user.email}</dd></div>
            <div><dt>Status</dt><dd className="status-active">{identity.user.accountStatus}</dd></div>
            <div><dt>Member since</dt><dd>{new Date(identity.user.createdAt).toLocaleDateString()}</dd></div>
            <div><dt>Roles</dt><dd>{identity.roles.join(", ") || "No roles"}</dd></div>
            <div><dt>Capabilities</dt><dd>{identity.capabilities.map((capability) => capability.replaceAll("_", " ")).join(", ") || "None selected"}</dd></div>
          </dl>
          <Link className="secondary-button" href="/profile/setup">Edit profile</Link>
        </article>
        <article className="content-card dashboard-card">
          <h2>Explore the network</h2>
          <nav className="dashboard-nav" aria-label="Platform navigation">
            <Link href="/speak?scope=personal">Report a SELF problem</Link>
            <Link href="/speak?scope=public">Report a PUBLIC problem</Link>
            <Link href="/speak?scope=business">Report a BUSINESS problem</Link>
            <Link href="/capture">Record original audio</Link>
            <Link href="/discover">Discover public challenges</Link>
            <Link href="/discover">Find a challenge to solve</Link>
            <Link href="/reports">My reports and public reports</Link>
            <Link href="/profile/setup">My Profile</Link>
            <Link href="/organizations">Organization profiles and verification</Link>
            {identity.isAdministrator && <Link href="/admin">Admin Dashboard</Link>}
            {identity.isAdministrator && <Link href="/admin/organizations">Organization verification queue</Link>}
          </nav>
        </article>
      </section>
      <section className="dashboard-grid capability-dashboard" aria-label="Capability dashboards">
        {identity.capabilities.map((capability) => (
          <article className="content-card dashboard-card" key={capability}>
            <p className="eyebrow">{capability.replaceAll("_", " ")}</p>
            <h2>{capability === "citizen" ? "Community participant" : capability === "individual_solver" ? "Individual solver" : capability[0].toUpperCase() + capability.slice(1)}</h2>
            <p>
              {capability === "citizen"
                ? "Submit and follow community challenges."
                : capability === "individual_solver"
                  ? "Explore public challenges and submit solution proposals."
                  : `Use your ${capability.replaceAll("_", " ")} profile to connect with relevant challenges.`}
            </p>
            <Link className="secondary-button" href={capability === "individual_solver" ? "/discover" : "/profile/setup"}>
              {capability === "individual_solver" ? "Find challenges" : "Manage capability"}
            </Link>
          </article>
        ))}
      </section>
    </main>
  );
}
