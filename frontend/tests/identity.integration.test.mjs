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

function requestUrl(path) {
  const baseUrl = config.backendUrl || config.appUrl;
  const apiPath = config.backendUrl
    ? path.replace(/^\/api(?=\/|$)/, "/v1")
    : path;
  return new URL(apiPath, baseUrl);
}

function makeClient(key, bearerToken) {
  const options = {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  };
  if (bearerToken) {
    options.global = {
      headers: { Authorization: `Bearer ${bearerToken}` },
    };
  }
  return createClient(config.supabaseUrl, key, options);
}

async function api(path, token, body) {
  return fetch(requestUrl(path), {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test(
  "multi-stakeholder identity enforces organization and capability boundaries",
  {
    skip: ready
      ? false
      : "Requires isolated loopback Supabase credentials and WHISPERFLOW_TEST_APP_URL.",
  },
  async () => {
    assert.ok(isLoopback(config.supabaseUrl));
    assert.ok(isLoopback(config.appUrl));

    const service = makeClient(config.serviceRoleKey);
    const anonymous = makeClient(config.publishableKey);
    const createdUserIds = [];
    const organizationIds = [];
    const suffix = randomUUID();

    async function createRegisteredUser(label) {
      const email = `identity-${label}-${suffix}@example.test`;
      const password = `Local-identity-${randomUUID()}!`;
      const { data, error } = await service.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: `Identity ${label}` },
      });
      assert.ifError(error);
      assert.ok(data.user);
      createdUserIds.push(data.user.id);

      const client = makeClient(config.publishableKey);
      const { data: sessionData, error: loginError } =
        await client.auth.signInWithPassword({ email, password });
      assert.ifError(loginError);
      assert.ok(sessionData.session);

      const registrationResponse = await api(
        "/api/auth/register",
        sessionData.session.access_token,
        {
          fullName: `Identity ${label}`,
          roles: ["Citizen"],
          capabilities: ["citizen"],
          reportingPrivacy: "private",
          acceptedTerms: true,
        },
      );
      assert.equal(registrationResponse.status, 200);
      return {
        client,
        token: sessionData.session.access_token,
        userId: data.user.id,
      };
    }

    async function createOrganization(user, type, name) {
      const response = await api("/api/organizations", user.token, {
        name: `${name} ${suffix.slice(0, 8)}`,
        organizationType: type,
        description: "Local-only organization profile for access control testing.",
        website: "https://example.test",
        region: "Local integration region",
      });
      assert.equal(response.status, 201);
      const body = await response.json();
      organizationIds.push(body.organizationId);
      return body.organizationId;
    }

    try {
      const userA = await createRegisteredUser("owner");
      const userB = await createRegisteredUser("other");

      const capabilityUpdate = await fetch(
        requestUrl("/api/profile"),
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userA.token}`,
          },
          body: JSON.stringify({
            fullName: "Identity owner",
            bio: "Local identity integration.",
            preferredLanguage: "en",
            reportingPrivacy: "private",
            profilePicturePath: null,
            roles: ["Citizen"],
            capabilities: ["citizen", "researcher", "individual_solver"],
          }),
        },
      );
      assert.equal(capabilityUpdate.status, 200);

      const { data: ownCapabilities, error: ownCapabilitiesError } =
        await userA.client
          .from("user_capabilities")
          .select("capability")
          .eq("user_id", userA.userId);
      assert.ifError(ownCapabilitiesError);
      assert.deepEqual(
        ownCapabilities.map(({ capability }) => capability).sort(),
        ["citizen", "individual_solver", "researcher"],
      );

      const escalatedCapabilities = await userA.client.rpc(
        "set_my_capabilities",
        { p_capabilities: ["Administrator"] },
      );
      assert.ok(escalatedCapabilities.error);

      const organizationA = await createOrganization(
        userA,
        "ngo",
        "Local NGO",
      );
      const pendingResponse = await fetch(
        requestUrl(`/api/organizations/${organizationA}/verification`),
        {
          method: "POST",
          headers: { Authorization: `Bearer ${userA.token}` },
        },
      );
      assert.equal(pendingResponse.status, 200);

      const userBOrganizations = await api("/api/organizations", userB.token);
      assert.equal(userBOrganizations.status, 200);
      assert.deepEqual((await userBOrganizations.json()).organizations, []);
      const { data: foreignOrganization, error: foreignOrganizationError } =
        await userB.client
          .from("organizations")
          .select("id")
          .eq("id", organizationA);
      assert.ifError(foreignOrganizationError);
      assert.deepEqual(foreignOrganization, []);
      const { data: foreignCapabilities, error: foreignCapabilitiesError } =
        await userB.client
          .from("user_capabilities")
          .select("capability")
          .eq("user_id", userA.userId);
      assert.ifError(foreignCapabilitiesError);
      assert.deepEqual(foreignCapabilities, []);

      const anonymousOrganizationRead = await anonymous
        .from("organizations")
        .select("id");
      assert.ok(anonymousOrganizationRead.error);
      const anonymousAdminQueue = await api("/api/admin/organizations", null);
      assert.equal(anonymousAdminQueue.status, 401);
      const nonAdminReview = await fetch(
        requestUrl(`/api/admin/organizations/${organizationA}/verification`),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userB.token}`,
          },
          body: JSON.stringify({
            decision: "verified",
            note: "Must be rejected for non-administrator.",
          }),
        },
      );
      assert.equal(nonAdminReview.status, 403);

      const organizationB = await createOrganization(
        userB,
        "government",
        "Local government office",
      );
      const submissionB = await fetch(
        requestUrl(`/api/organizations/${organizationB}/verification`),
        {
          method: "POST",
          headers: { Authorization: `Bearer ${userB.token}` },
        },
      );
      assert.equal(submissionB.status, 200);

      const { error: grantAdminError } = await service
        .from("user_roles")
        .insert({ user_id: userA.userId, role: "Administrator" });
      assert.ifError(grantAdminError);

      const queueResponse = await api(
        "/api/admin/organizations",
        userA.token,
      );
      assert.equal(queueResponse.status, 200);
      const queue = await queueResponse.json();
      assert.ok(queue.organizations.some(({ id }) => id === organizationB));

      const selfReview = await fetch(
        requestUrl(`/api/admin/organizations/${organizationA}/verification`),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userA.token}`,
          },
          body: JSON.stringify({
            decision: "verified",
            note: "An organization member cannot self-review.",
          }),
        },
      );
      assert.equal(selfReview.status, 403);

      const reviewResponse = await fetch(
        requestUrl(`/api/admin/organizations/${organizationB}/verification`),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userA.token}`,
          },
          body: JSON.stringify({
            decision: "verified",
            note: "Manual local integration review.",
          }),
        },
      );
      assert.equal(reviewResponse.status, 200);

      const userBOrganizationResponse = await api(
        "/api/organizations",
        userB.token,
      );
      assert.equal(userBOrganizationResponse.status, 200);
      const userBOrganizationBody = await userBOrganizationResponse.json();
      assert.equal(
        userBOrganizationBody.organizations.find(
          ({ id }) => id === organizationB,
        ).verification_status,
        "verified",
      );

      const { error: suspendError } = await service
        .from("users")
        .update({ account_status: "suspended" })
        .eq("id", userB.userId);
      assert.ifError(suspendError);
      const suspendedOrganizationRead = await userB.client
        .from("organizations")
        .select("id")
        .eq("id", organizationB);
      assert.ifError(suspendedOrganizationRead.error);
      assert.deepEqual(suspendedOrganizationRead.data, []);
      const suspendedOrganizationList = await api(
        "/api/organizations",
        userB.token,
      );
      assert.equal(suspendedOrganizationList.status, 403);
      const { error: restoreError } = await service
        .from("users")
        .update({ account_status: "active" })
        .eq("id", userB.userId);
      assert.ifError(restoreError);

      const { data: auditRows, error: auditError } = await userA.client
        .from("identity_audit_log")
        .select("event_type")
        .eq("entity_id", organizationB);
      assert.ifError(auditError);
      assert.ok(
        auditRows.some(
          ({ event_type }) => event_type === "organization.verification_changed",
        ),
      );
      const { data: privateAuditRows, error: privateAuditError } =
        await userB.client
          .from("identity_audit_log")
          .select("id")
          .eq("entity_id", organizationB);
      assert.ifError(privateAuditError);
      assert.deepEqual(privateAuditRows, []);

      const publicDiscovery = await api("/api/clusters", null);
      assert.equal(publicDiscovery.status, 200);
    } finally {
      if (organizationIds.length > 0) {
        const { error } = await service
          .from("organizations")
          .delete()
          .in("id", organizationIds);
        assert.ifError(error);
      }
      const auditedIds = [...organizationIds, ...createdUserIds];
      if (auditedIds.length > 0) {
        const { error } = await service
          .from("identity_audit_log")
          .delete()
          .in("entity_id", auditedIds);
        assert.ifError(error);
      }
      if (createdUserIds.length > 0) {
        const { error } = await service
          .from("identity_audit_log")
          .delete()
          .in("actor_user_id", createdUserIds);
        assert.ifError(error);
        for (const userId of createdUserIds) {
          const { error: deleteError } =
            await service.auth.admin.deleteUser(userId);
          assert.ifError(deleteError);
        }
      }
    }
  },
);
