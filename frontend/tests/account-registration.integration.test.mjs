import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";

const config = {
  supabaseUrl: process.env.SUPABASE_TEST_URL,
  publishableKey: process.env.SUPABASE_TEST_PUBLISHABLE_KEY,
  serviceRoleKey: process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,
  appUrl: process.env.WHISPERFLOW_TEST_APP_URL,
  backendUrl: process.env.WHISPERFLOW_TEST_BACKEND_URL,
};

function isLoopback(url) {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]", "::1"].includes(parsed.hostname)
    );
  } catch {
    return false;
  }
}

const ready =
  Boolean(
    config.supabaseUrl &&
      config.publishableKey &&
      config.serviceRoleKey &&
      config.appUrl,
  ) &&
  isLoopback(config.supabaseUrl) &&
  isLoopback(config.appUrl) &&
  (!config.backendUrl || isLoopback(config.backendUrl));

function makeClient(key) {
  return createClient(config.supabaseUrl, key, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
}

test(
  "isolated Supabase account registration lifecycle",
  {
    skip: ready
      ? false
      : "Requires isolated loopback Supabase credentials and WHISPERFLOW_TEST_APP_URL.",
  },
  async () => {
    const suffix = randomUUID();
    const email = `signup-${suffix}@example.test`;
    const password = `Local-signup-${suffix}!`;
    const service = makeClient(config.serviceRoleKey);
    const publicClient = makeClient(config.publishableKey);
    let userId = null;

    try {
      const weak = await publicClient.auth.signUp({
        email: `weak-${suffix}@example.test`,
        password: "123",
      });
      assert.ok(weak.error, "A weak password must be rejected.");

      const invalid = await publicClient.auth.signUp({
        email: "not-an-email",
        password,
      });
      assert.ok(invalid.error, "An invalid email must be rejected.");

      const signup = await publicClient.auth.signUp({
        email,
        password,
        options: {
          data: {
            full_name: "Local Signup Test",
            roles: ["Citizen"],
            capabilities: ["citizen"],
            reporting_privacy: "private",
            accepted_terms: true,
          },
        },
      });
      assert.ifError(signup.error);
      assert.ok(signup.data.user, "Supabase Auth must create the account.");
      userId = signup.data.user.id;

      const { data: profileRowsBeforeConfirmation, error: profileReadError } =
        await service
          .from("user_profiles")
          .select("user_id")
          .eq("user_id", userId);
      assert.ifError(profileReadError);
      assert.equal(profileRowsBeforeConfirmation.length, 1);

      const { error: confirmationError } =
        await service.auth.admin.updateUserById(userId, {
          email_confirm: true,
        });
      assert.ifError(confirmationError);

      const login = await publicClient.auth.signInWithPassword({
        email,
        password,
      });
      assert.ifError(login.error);
      assert.ok(login.data.session, "Login must establish a session.");

      const token = login.data.session.access_token;
      const registrationResponse = await fetch(
        new URL("/api/auth/register", config.appUrl),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            fullName: "Local Signup Test",
            roles: ["Citizen"],
            capabilities: ["citizen"],
            reportingPrivacy: "private",
            acceptedTerms: true,
          }),
        },
      );
      assert.equal(registrationResponse.status, 200);

      const firstProfile = await service
        .from("user_profiles")
        .select("user_id")
        .eq("user_id", userId);
      assert.ifError(firstProfile.error);
      assert.equal(firstProfile.data.length, 1);

      const repeatedRegistration = await fetch(
        new URL("/api/auth/register", config.appUrl),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            fullName: "Local Signup Test",
            roles: ["Citizen"],
            capabilities: ["citizen"],
            reportingPrivacy: "private",
            acceptedTerms: true,
          }),
        },
      );
      assert.equal(repeatedRegistration.status, 200);

      const secondProfile = await service
        .from("user_profiles")
        .select("user_id")
        .eq("user_id", userId);
      assert.ifError(secondProfile.error);
      assert.equal(secondProfile.data.length, 1);

      const { data: sessionBeforeReload, error: sessionReadError } =
        await publicClient.auth.getSession();
      assert.ifError(sessionReadError);
      assert.ok(sessionBeforeReload.session);

      const wrongLogin = await publicClient.auth.signInWithPassword({
        email,
        password: `Wrong-${randomUUID()}!`,
      });
      assert.ok(wrongLogin.error, "An incorrect password must be rejected.");

      const duplicate = await publicClient.auth.signUp({
        email,
        password,
      });
      assert.ok(
        duplicate.error ||
          duplicate.data.user?.email?.toLowerCase() === email.toLowerCase(),
        "Duplicate signup must not create a second account.",
      );

      const { data: duplicateRows, error: duplicateReadError } = await service
        .from("users")
        .select("id")
        .eq("email", email);
      assert.ifError(duplicateReadError);
      assert.equal(duplicateRows.length, 1);

      const logout = await publicClient.auth.signOut();
      assert.ifError(logout.error);
      const { data: sessionAfterLogout } = await publicClient.auth.getSession();
      assert.equal(sessionAfterLogout.session, null);
    } finally {
      if (userId) {
        await service.auth.admin.deleteUser(userId);
      }
    }
  },
);
