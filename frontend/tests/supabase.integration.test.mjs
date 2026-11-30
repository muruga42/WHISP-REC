import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";

const config = {
  supabaseUrl: process.env.SUPABASE_TEST_URL,
  publishableKey: process.env.SUPABASE_TEST_PUBLISHABLE_KEY,
  serviceRoleKey: process.env.SUPABASE_TEST_SERVICE_ROLE_KEY,
  jwtSecret: process.env.SUPABASE_TEST_JWT_SECRET,
  appUrl: process.env.WHISPERFLOW_TEST_APP_URL,
};

function isLoopback(url) {
  try {
    const { hostname, protocol } = new URL(url);
    return (
      protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname)
    );
  } catch {
    return false;
  }
}

const ready =
  Object.values(config).every(Boolean) &&
  isLoopback(config.supabaseUrl) &&
  isLoopback(config.appUrl);

function makeClient(url, key) {
  return createClient(url, key, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
}

function makeExpiredToken(token) {
  const [header, encodedPayload] = token.split(".");
  assert.ok(header);
  assert.ok(encodedPayload);
  const claims = JSON.parse(
    Buffer.from(encodedPayload, "base64url").toString("utf8"),
  );
  claims.exp = Math.floor(Date.now() / 1000) - 60;
  const unsignedToken = `${header}.${Buffer.from(
    JSON.stringify(claims),
  ).toString("base64url")}`;
  const signature = createHmac("sha256", config.jwtSecret)
    .update(unsignedToken)
    .digest("base64url");
  return `${unsignedToken}.${signature}`;
}

async function callApi(path, token, body) {
  return fetch(new URL(path, config.appUrl), {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function callAudioUpload(path, token, audio, durationMs) {
  return fetch(new URL(path, config.appUrl), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "audio/wav",
      "X-Recording-Duration-Ms": String(durationMs),
    },
    body: audio,
  });
}

function makeWavAudio(durationMs) {
  const sampleRate = 8000;
  const dataSize = (sampleRate * durationMs / 1000) * 2;
  const audio = Buffer.alloc(44 + dataSize);
  audio.write("RIFF", 0);
  audio.writeUInt32LE(36 + dataSize, 4);
  audio.write("WAVE", 8);
  audio.write("fmt ", 12);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(sampleRate, 24);
  audio.writeUInt32LE(sampleRate * 2, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write("data", 36);
  audio.writeUInt32LE(dataSize, 40);
  return audio;
}

function distanceKm(first, second) {
  const radians = (degrees) => (degrees * Math.PI) / 180;
  const deltaLatitude = radians(second.lat - first.lat);
  const deltaLongitude = radians(second.lng - first.lng);
  const latitudeOne = radians(first.lat);
  const latitudeTwo = radians(second.lat);
  const haversine =
    Math.sin(deltaLatitude / 2) ** 2 +
    Math.cos(latitudeOne) *
      Math.cos(latitudeTwo) *
      Math.sin(deltaLongitude / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, haversine)));
}

test(
  "Supabase auth, ownership, reports, recordings, solutions and RLS",
  { skip: ready ? false : "Requires local Supabase keys, JWT secret, and app URL in SUPABASE_TEST_* variables." },
  async (t) => {
    assert.ok(isLoopback(config.supabaseUrl));
    assert.ok(isLoopback(config.appUrl));

    const admin = makeClient(config.supabaseUrl, config.serviceRoleKey);
    const accountClients = [];
    const createdUserIds = [];
    const createdReportIds = [];
    const createdSolutionIds = [];
    const createdOrganizationIds = [];
    const createdStoragePaths = [];
    const createdRecordingIds = [];
    const createdVoicePaths = [];
    const affectedClusterIds = new Set();
    const suffix = randomUUID();

    async function createAccount(label) {
      const email = `whisperflow-${label}-${suffix}@example.test`;
      const password = `Local-test-${randomUUID()}!`;
      const client = makeClient(config.supabaseUrl, config.publishableKey);
      const { data, error } = await client.auth.signUp({
        email,
        password,
        options: { data: { full_name: `Integration ${label}` } },
      });
      assert.ifError(error);
      assert.ok(data.user);
      createdUserIds.push(data.user.id);
      accountClients.push({ client, email, password });

      if (!data.session) {
        const { error: confirmError } = await admin.auth.admin.updateUserById(
          data.user.id,
          { email_confirm: true },
        );
        assert.ifError(confirmError);
        const { error: loginError } = await client.auth.signInWithPassword({
          email,
          password,
        });
        assert.ifError(loginError);
      }

      const { data: sessionData, error: sessionError } =
        await client.auth.getSession();
      assert.ifError(sessionError);
      assert.ok(sessionData.session);

      const registrationResponse = await fetch(
        new URL("/api/auth/register", config.appUrl),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${sessionData.session.access_token}`,
          },
          body: JSON.stringify({
            fullName: `Integration ${label}`,
            roles: ["Citizen"],
            reportingPrivacy: "private",
            acceptedTerms: true,
          }),
        },
      );
      assert.equal(registrationResponse.status, 200);
      const identityResponse = await callApi(
        "/api/identity",
        sessionData.session.access_token,
      );
      assert.equal(identityResponse.status, 200);
      const identity = await identityResponse.json();
      assert.equal(identity.user.id, data.user.id);
      assert.ok(identity.user.termsAcceptedAt);
      return {
        client,
        email,
        password,
        userId: data.user.id,
        token: sessionData.session.access_token,
      };
    }

    try {
      const userA = await createAccount("owner");
      const userB = await createAccount("other");

      await t.test("Auth identity trigger rolls back failed account creation", async () => {
        const email = `whisperflow-invalid-${suffix}@example.test`;
        const client = makeClient(config.supabaseUrl, config.publishableKey);
        const { data, error } = await client.auth.signUp({
          email,
          password: `Local-test-${randomUUID()}!`,
          options: { data: { full_name: "x" } },
        });
        if (data.user) {
          createdUserIds.push(data.user.id);
        }
        assert.ok(error);

        const { data: appUsers, error: appUsersError } = await admin
          .from("users")
          .select("id")
          .eq("email", email);
        assert.ifError(appUsersError);
        assert.deepEqual(appUsers, []);

        const { data: authUsers, error: authUsersError } =
          await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
        assert.ifError(authUsersError);
        const orphanedAuthUser = authUsers.users.find(
          (user) => user.email === email,
        );
        if (orphanedAuthUser) {
          createdUserIds.push(orphanedAuthUser.id);
        }
        assert.equal(orphanedAuthUser, undefined);
      });

      await t.test("profile changes use the authenticated user's identity", async () => {
        const response = await fetch(new URL("/api/profile", config.appUrl), {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userA.token}`,
          },
          body: JSON.stringify({
            fullName: "Integration owner updated",
            bio: "Changed through the authenticated profile API.",
            preferredLanguage: "hi",
            reportingPrivacy: "private",
            profilePicturePath: null,
            roles: ["Student"],
          }),
        });
        assert.equal(response.status, 200);

        const { data: userRow, error: userError } = await userA.client
          .from("users")
          .select("full_name")
          .eq("id", userA.userId)
          .single();
        assert.ifError(userError);
        assert.equal(userRow.full_name, "Integration owner updated");

        const { data: roleRows, error: roleError } = await userA.client
          .from("user_roles")
          .select("role")
          .eq("user_id", userA.userId);
        assert.ifError(roleError);
        assert.deepEqual(roleRows.map(({ role }) => role), ["Student"]);
      });

      await t.test("registration RPC retries preserve saved profile data", async () => {
        const { error: registrationError } = await userA.client.rpc(
          "complete_my_registration",
          {
            p_full_name: "Overwritten by a registration retry",
            p_roles: ["Citizen"],
            p_reporting_privacy: "anonymous",
            p_terms_accepted: true,
          },
        );
        assert.ifError(registrationError);

        const { data: userRow, error: userError } = await userA.client
          .from("users")
          .select("full_name,terms_accepted_at")
          .eq("id", userA.userId)
          .single();
        assert.ifError(userError);
        assert.equal(userRow.full_name, "Integration owner updated");
        assert.ok(userRow.terms_accepted_at);

        const { data: profileRow, error: profileError } = await userA.client
          .from("user_profiles")
          .select("bio,preferred_language,reporting_privacy")
          .eq("user_id", userA.userId)
          .single();
        assert.ifError(profileError);
        assert.equal(profileRow.bio, "Changed through the authenticated profile API.");
        assert.equal(profileRow.preferred_language, "hi");
        assert.equal(profileRow.reporting_privacy, "private");

        const { data: roleRows, error: roleError } = await userA.client
          .from("user_roles")
          .select("role")
          .eq("user_id", userA.userId);
        assert.ifError(roleError);
        assert.deepEqual(roleRows.map(({ role }) => role), ["Student"]);
      });

      await t.test("login and registration completion", async () => {
        const loginClient = makeClient(config.supabaseUrl, config.publishableKey);
        const { data, error } = await loginClient.auth.signInWithPassword({
          email: userA.email,
          password: userA.password,
        });
        assert.ifError(error);
        assert.equal(data.user?.id, userA.userId);
        assert.ok(data.session);
        const identityResponse = await callApi(
          "/api/identity",
          data.session.access_token,
        );
        assert.equal(identityResponse.status, 200);

        const { data: userRow, error: userError } = await userA.client
          .from("users")
          .select("id,terms_accepted_at")
          .eq("id", userA.userId)
          .single();
        assert.ifError(userError);
        assert.ok(userRow.terms_accepted_at);

        const { error: signOutError } = await loginClient.auth.signOut({
          scope: "local",
        });
        assert.ifError(signOutError);
        const { data: signedOutSession, error: sessionError } =
          await loginClient.auth.getSession();
        assert.ifError(sessionError);
        assert.equal(signedOutSession.session, null);
      });

      await t.test("capability declarations and organization records are isolated", async () => {
        const profileResponse = await fetch(
          new URL("/api/profile", config.appUrl),
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userA.token}`,
            },
            body: JSON.stringify({
              fullName: "Integration owner",
              bio: "Local identity test.",
              preferredLanguage: "en",
              reportingPrivacy: "private",
              profilePicturePath: null,
              roles: ["Citizen"],
              capabilities: ["citizen", "researcher"],
            }),
          },
        );
        assert.equal(profileResponse.status, 200);

        const { data: ownCapabilities, error: ownCapabilitiesError } =
          await userA.client
            .from("user_capabilities")
            .select("capability")
            .eq("user_id", userA.userId);
        assert.ifError(ownCapabilitiesError);
        assert.deepEqual(
          ownCapabilities.map(({ capability }) => capability).sort(),
          ["citizen", "researcher"],
        );
        const privilegeEscalation = await userA.client.rpc(
          "set_my_capabilities",
          { p_capabilities: ["Administrator"] },
        );
        assert.ok(privilegeEscalation.error);

        const createResponse = await fetch(
          new URL("/api/organizations", config.appUrl),
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userA.token}`,
            },
            body: JSON.stringify({
              name: `Local NGO ${suffix.slice(0, 8)}`,
              organizationType: "ngo",
              description: "Local-only organization profile for access testing.",
              website: "https://example.test",
              region: "Local test region",
            }),
          },
        );
        assert.equal(createResponse.status, 201);
        const { organizationId } = await createResponse.json();
        createdOrganizationIds.push(organizationId);

        const ownerOrganizations = await callApi(
          "/api/organizations",
          userA.token,
        );
        assert.equal(ownerOrganizations.status, 200);
        const ownerBody = await ownerOrganizations.json();
        assert.ok(
          ownerBody.organizations.some(({ id }) => id === organizationId),
        );
        assert.equal(
          ownerBody.organizations.find(({ id }) => id === organizationId)
            .verification_status,
          "unverified",
        );

        const foreignOrganizations = await callApi(
          "/api/organizations",
          userB.token,
        );
        assert.equal(foreignOrganizations.status, 200);
        assert.deepEqual((await foreignOrganizations.json()).organizations, []);
        const { data: directForeignOrganization, error: directOrgError } =
          await userB.client
            .from("organizations")
            .select("id")
            .eq("id", organizationId);
        assert.ifError(directOrgError);
        assert.deepEqual(directForeignOrganization, []);
        const { data: foreignCapabilities, error: foreignCapabilitiesError } =
          await userB.client
            .from("user_capabilities")
            .select("capability")
            .eq("user_id", userA.userId);
        assert.ifError(foreignCapabilitiesError);
        assert.deepEqual(foreignCapabilities, []);

        const anonymousOrganizations = await makeClient(
          config.supabaseUrl,
          config.publishableKey,
        )
          .from("organizations")
          .select("id");
        assert.ok(anonymousOrganizations.error);

        const deniedSubmission = await fetch(
          new URL(
            `/api/organizations/${organizationId}/verification`,
            config.appUrl,
          ),
          {
            method: "POST",
            headers: { Authorization: `Bearer ${userB.token}` },
          },
        );
        assert.equal(deniedSubmission.status, 403);

        const submitResponse = await fetch(
          new URL(
            `/api/organizations/${organizationId}/verification`,
            config.appUrl,
          ),
          {
            method: "POST",
            headers: { Authorization: `Bearer ${userA.token}` },
          },
        );
        assert.equal(submitResponse.status, 200);
        const updatedOrganizations = await callApi(
          "/api/organizations",
          userA.token,
        );
        assert.equal(updatedOrganizations.status, 200);
        const updatedBody = await updatedOrganizations.json();
        assert.equal(
          updatedBody.organizations.find(({ id }) => id === organizationId)
            .verification_status,
          "pending",
        );
      });

      await t.test("anonymous and invalid sessions are rejected", async () => {
        const anonymousIdentity = await callApi("/api/identity", null);
        const invalidIdentity = await callApi(
          "/api/identity",
          "not-a-valid-session",
        );
        const reportResponse = await callApi("/api/reports", null, {
          scope: "personal",
          category: "education",
          transcript: "Local test report",
          title: "Integration report",
          summary: "A local-only report used to verify ownership boundaries.",
          severity: 2,
          severity_reason: "Used in an isolated integration test.",
          responsible_party: null,
          detected_language: "en",
          tags: ["integration", "ownership", "test"],
          location_text: null,
          lat: null,
          lng: null,
          visibility: "community",
          consent: true,
        });
        const solutionResponse = await callApi("/api/solutions", null, {
          cluster_id: randomUUID(),
          expertise: "Local expertise",
          approach: "A test-only solution proposal for an open public cluster.",
          resources: "Local test resources",
          timeline: "Two weeks",
          impact: "Test-only impact statement",
        });
        assert.equal(anonymousIdentity.status, 401);
        assert.equal(invalidIdentity.status, 401);
        assert.equal(reportResponse.status, 401);
        assert.equal(solutionResponse.status, 401);
      });

      await t.test("expired signed sessions are rejected", async () => {
        const expiredToken = makeExpiredToken(userA.token);
        const response = await callApi("/api/identity", expiredToken);
        assert.equal(response.status, 401);
      });

      const baseReport = {
        transcript: "Local test report",
        title: "Integration report",
        summary: "A local-only report used to verify ownership boundaries.",
        severity: 2,
        severity_reason: "Used in an isolated integration test.",
        responsible_party: null,
        detected_language: "en",
        tags: ["integration", "ownership", "test"],
        visibility: "community",
        consent: true,
        knowledge_report: {
          knowledge_title: "Synthetic knowledge report",
          main_topic: "integration",
          background_context: "Synthetic QA data only.",
          detailed_explanation: "A local-only report verifies ownership and publication boundaries.",
          key_insights: ["The synthetic report is publicly eligible only after publication."],
          experiences_shared: [],
          problems_identified: ["Synthetic ownership verification"],
          methods_approaches: [],
          solutions_discussed: [],
          results_reported: [],
          lessons_learned: [],
          important_warnings: [],
          different_perspectives: [],
          unanswered_questions: [],
          original_transcript: "Local test report",
          ai_summary: "Synthetic QA report for publication verification.",
        },
      };

      await t.test("report RPC enforces location and responsible-party limits", async () => {
        const validReport = {
          ...baseReport,
          scope: "public",
          category: "water",
          location_text: "Local test location",
          lat: null,
          lng: null,
          language: "en",
          tags: ["direct", "rpc", "limits"],
        };
        const longLocation = await userA.client.rpc("rec_submit_report", {
          p_report: {
            ...validReport,
            location_text: "L".repeat(161),
          },
        });
        assert.ok(longLocation.error);

        const longResponsibleParty = await userA.client.rpc(
          "rec_submit_report",
          {
            p_report: {
              ...validReport,
              responsible_party: "R".repeat(121),
            },
          },
        );
        assert.ok(longResponsibleParty.error);
      });

      const { data: existingClusters, error: clustersError } = await admin
        .from("clusters")
        .select("centroid_lat,centroid_lng")
        .eq("scope", "public");
      assert.ifError(clustersError);
      let reportLocation;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const candidate = {
          lat: -85 + Math.random() * 170,
          lng: -180 + Math.random() * 360,
        };
        const isIsolated = (existingClusters ?? []).every((cluster) => {
          if (cluster.centroid_lat === null || cluster.centroid_lng === null) {
            return true;
          }
          return (
            distanceKm(candidate, {
              lat: cluster.centroid_lat,
              lng: cluster.centroid_lng,
            }) > 2.1
          );
        });
        if (isIsolated) {
          reportLocation = candidate;
          break;
        }
      }
      assert.ok(reportLocation, "Could not choose an isolated test location.");
      const publicReportResponse = await fetch(
        new URL("/api/reports", config.appUrl),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userA.token}`,
          },
          body: JSON.stringify({
            ...baseReport,
            scope: "public",
            category: "water",
            location_text: `Local test ${suffix}`,
            ...reportLocation,
          }),
        },
      );
      assert.equal(publicReportResponse.status, 200);
      const publicReport = await publicReportResponse.json();
      createdReportIds.push(publicReport.report_id);
      affectedClusterIds.add(publicReport.cluster_id);
      assert.equal(typeof publicReport.report_id, "string");
      assert.equal(typeof publicReport.cluster_id, "string");

      const privateCommunityReportResponse = await fetch(
        new URL("/api/reports", config.appUrl),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userB.token}`,
          },
          body: JSON.stringify({
            ...baseReport,
            title: "Private integration report",
            summary: "This private summary must never appear in public cluster details.",
            scope: "public",
            category: "water",
            location_text: `Local test ${suffix}`,
            ...reportLocation,
            tags: ["private", "sensitive", "integration"],
            visibility: "private",
          }),
        },
      );
      assert.equal(privateCommunityReportResponse.status, 200);
      const privateCommunityReport =
        await privateCommunityReportResponse.json();
      createdReportIds.push(privateCommunityReport.report_id);
      affectedClusterIds.add(privateCommunityReport.cluster_id);

      await t.test("knowledge report publication appears once in Community and detail", async () => {
        const publishResponse = await fetch(
          new URL(`/api/reports/${publicReport.report_id}/publish`, config.appUrl),
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userA.token}`,
            },
            body: JSON.stringify({}),
          },
        );
        assert.equal(publishResponse.status, 200);
        const publishResult = await publishResponse.json();
        assert.equal(publishResult.publication_status, "PUBLISHED");

        const communityResponse = await fetch(
          new URL("/api/community-reports?limit=50&offset=0", config.appUrl),
        );
        assert.equal(communityResponse.status, 200);
        const community = await communityResponse.json();
        const matching = community.reports.filter(
          (report) => report.report_id === publicReport.report_id,
        );
        assert.equal(matching.length, 1);
        assert.equal(matching[0].contributor_label, "Community contributor");
        assert.ok(matching[0].knowledge_report);
        assert.equal(
          matching[0].knowledge_report.knowledge_title,
          "Synthetic knowledge report",
        );
        assert.ok(
          !community.reports.some(
            (report) => report.report_id === privateCommunityReport.report_id,
          ),
        );

        const detailResponse = await fetch(
          new URL(`/api/reports/${publicReport.report_id}`, config.appUrl),
          {
            headers: { Authorization: `Bearer ${userA.token}` },
          },
        );
        assert.equal(detailResponse.status, 200);
        const detail = await detailResponse.json();
        assert.equal(detail.knowledge_report.knowledge_title, "Synthetic knowledge report");
      });

      await t.test("report ownership and public cluster sanitization", async () => {
        const { data: ownRows, error: ownError } = await userA.client
          .from("reports")
          .select("id,submitter_id,transcript")
          .eq("id", publicReport.report_id);
        assert.ifError(ownError);
        assert.equal(ownRows.length, 1);
        assert.equal(ownRows[0].submitter_id, userA.userId);

        const { data: foreignRows, error: foreignError } = await userB.client
          .from("reports")
          .select("id")
          .eq("id", publicReport.report_id);
        assert.ifError(foreignError);
        assert.deepEqual(foreignRows, []);

        const { error: deleteError } = await userB.client
          .from("reports")
          .delete()
          .eq("id", publicReport.report_id);
        assert.ok(deleteError);

        const clusterResponse = await callApi(
          `/api/clusters/${publicReport.cluster_id}`,
          null,
        );
        assert.equal(clusterResponse.status, 200);
        const cluster = await clusterResponse.json();
        assert.ok(cluster.reports.length > 0);
        assert.equal(
          cluster.reports.some((report) =>
            report.summary.includes("must never appear"),
          ),
          false,
        );
        assert.equal("transcript" in cluster.reports[0], false);
        assert.equal("submitter_id" in cluster.reports[0], false);
      });

      const privateReportResponse = await fetch(
        new URL("/api/reports", config.appUrl),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userA.token}`,
          },
          body: JSON.stringify({
            ...baseReport,
            scope: "personal",
            category: "education",
            location_text: null,
            lat: null,
            lng: null,
            tags: [
              `priv-${suffix.slice(0, 8)}`,
              `owner-${suffix.slice(0, 8)}`,
              `int-${suffix.slice(0, 8)}`,
            ],
          }),
        },
      );
      assert.equal(privateReportResponse.status, 200);
      const privateReport = await privateReportResponse.json();
      createdReportIds.push(privateReport.report_id);
      affectedClusterIds.add(privateReport.cluster_id);

      await t.test("discovery returns public challenges without private clusters", async () => {
        const discovery = await callApi(
          `/api/clusters?q=${encodeURIComponent(`Local test ${suffix}`)}&category=water&limit=50`,
          null,
        );
        assert.equal(discovery.status, 200);
        const result = await discovery.json();
        assert.ok(result.total >= 1);
        assert.ok(
          result.clusters.some(
            (cluster) => cluster.id === publicReport.cluster_id,
          ),
        );
        assert.equal(
          result.clusters.some(
            (cluster) => cluster.id === privateReport.cluster_id,
          ),
          false,
        );
        assert.ok(result.clusters.every((cluster) => cluster.scope === "public"));
        assert.equal("user_id" in result.clusters[0], false);
        assert.equal("transcript" in result.clusters[0], false);
      });

      await t.test("private clusters and solution ownership are restricted", async () => {
        const deniedCluster = await callApi(
          `/api/clusters/${privateReport.cluster_id}`,
          null,
        );
        assert.equal(deniedCluster.status, 404);
        const ownerCluster = await callApi(
          `/api/clusters/${privateReport.cluster_id}`,
          userA.token,
        );
        assert.equal(ownerCluster.status, 200);
        const foreignCluster = await callApi(
          `/api/clusters/${privateReport.cluster_id}`,
          userB.token,
        );
        assert.equal(foreignCluster.status, 404);

        const { data: privateClusterRows, error: privateClusterError } =
          await userA.client
            .from("clusters")
            .select("id")
            .eq("id", privateReport.cluster_id);
        assert.ifError(privateClusterError);
        assert.deepEqual(privateClusterRows, []);

        const foreignSolution = await fetch(
          new URL("/api/solutions", config.appUrl),
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userB.token}`,
            },
            body: JSON.stringify({
              cluster_id: privateReport.cluster_id,
              expertise: "Local expertise",
              approach: "A solution that must be rejected for another user's private cluster.",
              resources: "Local test resources",
              timeline: "Two weeks",
              impact: "Test-only impact statement",
            }),
          },
        );
        assert.notEqual(foreignSolution.status, 200);
      });

      const solutionResponse = await fetch(
        new URL("/api/solutions", config.appUrl),
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${userA.token}`,
          },
          body: JSON.stringify({
            cluster_id: publicReport.cluster_id,
            expertise: "Local expertise",
            approach: "A local solution proposal for an open public cluster.",
            resources: "Local test resources",
            timeline: "Two weeks",
            impact: "Test-only impact statement",
          }),
        },
      );
      assert.equal(solutionResponse.status, 200);
      const solution = await solutionResponse.json();
      createdSolutionIds.push(solution.id);

      await t.test("solution ownership and admin authorization", async () => {
        const { data: ownSolutions, error: ownError } = await userA.client
          .from("solutions")
          .select("id,proposed_by")
          .eq("id", solution.id);
        assert.ifError(ownError);
        assert.equal(ownSolutions.length, 1);
        assert.equal(ownSolutions[0].proposed_by, userA.userId);

        const { data: foreignSolutions, error: foreignError } = await userB.client
          .from("solutions")
          .select("id")
          .eq("id", solution.id);
        assert.ifError(foreignError);
        assert.deepEqual(foreignSolutions, []);

        const adminResponse = await fetch(
          new URL("/api/admin/users", config.appUrl),
          { headers: { Authorization: `Bearer ${userB.token}` } },
        );
        assert.equal(adminResponse.status, 403);
      });

      await t.test("identity-table RLS prevents cross-user reads and writes", async () => {
        const { data: foreignUsers, error: usersReadError } = await userB.client
          .from("users")
          .select("id")
          .eq("id", userA.userId);
        assert.ifError(usersReadError);
        assert.deepEqual(foreignUsers, []);

        const { data: foreignProfiles, error: profilesReadError } =
          await userB.client
            .from("user_profiles")
            .select("user_id")
            .eq("user_id", userA.userId);
        assert.ifError(profilesReadError);
        assert.deepEqual(foreignProfiles, []);

        const { data: foreignRoles, error: rolesReadError } = await userB.client
          .from("user_roles")
          .select("role")
          .eq("user_id", userA.userId);
        assert.ifError(rolesReadError);
        assert.deepEqual(foreignRoles, []);

        const { error: roleError } = await userB.client
          .from("user_roles")
          .insert({ user_id: userA.userId, role: "Administrator" });
        assert.ok(roleError);

        const { error: profileError } = await userB.client
          .from("user_profiles")
          .update({ bio: "unauthorized" })
          .eq("user_id", userA.userId);
        assert.ok(profileError);

        const escalationResponse = await fetch(
          new URL("/api/profile", config.appUrl),
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userB.token}`,
            },
            body: JSON.stringify({
              fullName: "Integration other",
              bio: null,
              preferredLanguage: "en",
              reportingPrivacy: "private",
              profilePicturePath: null,
              roles: ["Administrator"],
            }),
          },
        );
        assert.equal(escalationResponse.status, 400);
      });

      await t.test("database constraints reject invalid relationships and duplicates", async () => {
        const duplicateRole = await admin.from("user_roles").insert({
          user_id: userA.userId,
          role: "Citizen",
        });
        assert.equal(duplicateRole.error?.code, "23505");

        const invalidSolution = await admin.from("solutions").insert({
          cluster_id: randomUUID(),
          proposed_by: userA.userId,
          expertise: "Local expertise",
          approach: "A valid test proposal with a deliberately missing cluster.",
          resources: "Local test resources",
          timeline: "Two weeks",
          impact: "Test-only impact statement",
        });
        assert.equal(invalidSolution.error?.code, "23503");

        const nullScope = await admin.from("clusters").insert({
          scope: null,
          category: "water",
          label: "Invalid null-scope test row",
        });
        assert.equal(nullScope.error?.code, "23502");
      });

      await t.test("profile storage is public-read and owner-write", async () => {
        const objectPath = `${userA.userId}/${randomUUID()}.png`;
        createdStoragePaths.push(objectPath);
        const upload = await userA.client.storage
          .from("profile-pictures")
          .upload(objectPath, Buffer.from("local-test-image"), {
            contentType: "image/png",
          });
        assert.ifError(upload.error);

        const foreignRead = await userB.client.storage
          .from("profile-pictures")
          .download(objectPath);
        assert.ifError(foreignRead.error);
        assert.ok(foreignRead.data);

        const foreignPath = `${userA.userId}/${randomUUID()}.png`;
        createdStoragePaths.push(foreignPath);
        const foreignUpload = await userB.client.storage
          .from("profile-pictures")
          .upload(foreignPath, Buffer.from("unauthorized"), {
            contentType: "image/png",
          });
        assert.ok(foreignUpload.error);

        const foreignDelete = await userB.client.storage
          .from("profile-pictures")
          .remove([objectPath]);
        if (!foreignDelete.error) {
          const stillReadable = await userA.client.storage
            .from("profile-pictures")
            .download(objectPath);
          assert.ifError(stillReadable.error);
          assert.ok(stillReadable.data);
        }
      });

      await t.test("voice recordings remain private and owner-retrievable", async () => {
        const audio = makeWavAudio(1250);
        const upload = await callAudioUpload(
          "/api/recordings",
          userA.token,
          audio,
          1250,
        );
        assert.equal(upload.status, 201);
        const { recording } = await upload.json();
        assert.match(recording.recording_id, /^[0-9a-f-]{36}$/i);
        createdRecordingIds.push(recording.recording_id);
        const storagePath = `${userA.userId}/${recording.recording_id}.wav`;
        createdVoicePaths.push(storagePath);
        assert.equal(recording.content_type, "audio/wav");
        assert.equal(recording.size_bytes, audio.length);
        assert.equal(recording.duration_ms, 1250);
        assert.equal(
          recording.audio_url,
          `/v1/recordings/${recording.recording_id}/audio`,
        );
        const { data: metadata, error: metadataError } = await admin
          .from("voice_recordings")
          .select("user_id,storage_path,content_type,file_size_bytes,duration_ms")
          .eq("id", recording.recording_id)
          .single();
        assert.ifError(metadataError);
        assert.equal(metadata.user_id, userA.userId);
        assert.equal(metadata.storage_path, storagePath);
        assert.equal(metadata.file_size_bytes, audio.length);
        assert.equal(metadata.duration_ms, 1250);

        await (async () => {
          const transcriptId = randomUUID();
          const transcriptParams = {
            p_transcript_id: transcriptId,
            p_audio_id: recording.recording_id,
            p_reprocess_of: null,
            p_original_text: "hello, world",
            p_normalised_text: "Hello, world.",
            p_detected_language: "en",
            p_language_confidence: 0.95,
            p_overall_confidence: 0.9,
            p_low_confidence: false,
            p_confidence_threshold: 0.65,
            p_audio_duration_ms: 1250,
            p_model_name: "test-model",
            p_model_version: "test-model-v1",
            p_segments: [
              {
                start_ms: 0,
                end_ms: 1250,
                text: "hello, world",
                confidence: 0.9,
              },
            ],
          };
          const { data: registered, error: registrationError } =
            await userA.client.rpc("register_my_transcript", transcriptParams);
          assert.ifError(registrationError);
          assert.equal(registered.id, transcriptId);
          assert.equal(registered.audio_id, recording.recording_id);

          const { data: transcriptRows, error: transcriptReadError } =
            await userA.client
              .from("transcripts")
              .select("original_text,normalised_text,overall_confidence,low_confidence")
              .eq("id", transcriptId);
          assert.ifError(transcriptReadError);
          assert.deepEqual(transcriptRows, [
            {
              original_text: "hello, world",
              normalised_text: "Hello, world.",
              overall_confidence: 0.9,
              low_confidence: false,
            },
          ]);

          const { data: segmentRows, error: segmentReadError } =
            await userA.client
              .from("transcript_segments")
              .select("start_ms,end_ms,text,confidence")
              .eq("transcript_id", transcriptId);
          assert.ifError(segmentReadError);
          assert.equal(
            segmentRows.reduce(
              (total, segment) => total + segment.end_ms - segment.start_ms,
              0,
            ),
            1250,
          );

          const nullableTranscriptId = randomUUID();
          const { error: nullableRegistrationError } =
            await userA.client.rpc("register_my_transcript", {
              ...transcriptParams,
              p_transcript_id: nullableTranscriptId,
              p_language_confidence: null,
              p_overall_confidence: null,
              p_low_confidence: null,
              p_segments: [
                {
                  start_ms: 0,
                  end_ms: 1250,
                  text: "provider transcript without ASR confidence",
                  confidence: null,
                },
              ],
            });
          assert.ifError(nullableRegistrationError);
          const { data: nullableTranscriptRows, error: nullableReadError } =
            await userA.client
              .from("transcripts")
              .select("language_confidence,overall_confidence,low_confidence")
              .eq("id", nullableTranscriptId);
          assert.ifError(nullableReadError);
          assert.deepEqual(nullableTranscriptRows, [
            {
              language_confidence: null,
              overall_confidence: null,
              low_confidence: null,
            },
          ]);

          const { data: foreignRows, error: foreignReadError } =
            await userB.client
              .from("transcripts")
              .select("id")
              .eq("id", transcriptId);
          assert.ifError(foreignReadError);
          assert.deepEqual(foreignRows, []);

          const foreignRegistration = await userB.client.rpc(
            "register_my_transcript",
            { ...transcriptParams, p_transcript_id: randomUUID() },
          );
          assert.ok(foreignRegistration.error);

          const originalMutation = await admin
            .from("transcripts")
            .update({ original_text: "changed" })
            .eq("id", transcriptId);
          assert.ok(originalMutation.error);

          const invalidCoverage = await userA.client.rpc(
            "register_my_transcript",
            {
              ...transcriptParams,
              p_transcript_id: randomUUID(),
              p_segments: [
                {
                  start_ms: 0,
                  end_ms: 1200,
                  text: "incomplete",
                  confidence: 0.9,
                },
              ],
            },
          );
          assert.ok(invalidCoverage.error);
        });

        const ownerList = await callApi("/api/recordings", userA.token);
        assert.equal(ownerList.status, 200);
        const ownerRecordings = await ownerList.json();
        assert.ok(
          ownerRecordings.recordings.some(
            (item) => item.recording_id === recording.recording_id,
          ),
        );

        const ownerAudio = await fetch(
          new URL(`/api/recordings/${recording.recording_id}/audio`, config.appUrl),
          { headers: { Authorization: `Bearer ${userA.token}` } },
        );
        assert.equal(ownerAudio.status, 200);
        assert.equal(ownerAudio.headers.get("content-type"), "audio/wav");
        assert.deepEqual(Buffer.from(await ownerAudio.arrayBuffer()), audio);

        const { data: storedAudio, error: storageReadError } = await userA.client
          .storage.from("voice-recordings").download(storagePath);
        assert.ifError(storageReadError);
        assert.ok(storedAudio);
        assert.deepEqual(Buffer.from(await storedAudio.arrayBuffer()), audio);
        const ownerDelete = await userA.client.storage
          .from("voice-recordings")
          .remove([storagePath]);
        if (!ownerDelete.error) {
          const stillStored = await userA.client.storage
            .from("voice-recordings")
            .download(storagePath);
          assert.ifError(stillStored.error);
          assert.ok(stillStored.data);
        }

        const foreignList = await callApi("/api/recordings", userB.token);
        assert.equal(foreignList.status, 200);
        const foreignRecordings = await foreignList.json();
        assert.equal(
          foreignRecordings.recordings.some(
            (item) => item.recording_id === recording.recording_id,
          ),
          false,
        );

        const foreignAudio = await fetch(
          new URL(`/api/recordings/${recording.recording_id}/audio`, config.appUrl),
          { headers: { Authorization: `Bearer ${userB.token}` } },
        );
        assert.equal(foreignAudio.status, 404);
        const { data: privateRead, error: privateReadError } =
          await userB.client.storage
            .from("voice-recordings")
            .download(storagePath);
        assert.ok(privateReadError);
        assert.equal(privateRead, null);

        const foreignStoragePath = `${userA.userId}/${randomUUID()}.wav`;
        createdVoicePaths.push(foreignStoragePath);
        const foreignUpload = await userB.client.storage
          .from("voice-recordings")
          .upload(foreignStoragePath, audio, { contentType: "audio/wav" });
        assert.ok(foreignUpload.error);
      });

      await t.test("admin actions require verified administrator identity", async () => {
        const { error: grantError } = await admin.from("user_roles").insert({
          user_id: userA.userId,
          role: "Administrator",
        });
        assert.ifError(grantError);

        const otherOrganizationResponse = await fetch(
          new URL("/api/organizations", config.appUrl),
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userB.token}`,
            },
            body: JSON.stringify({
              name: `Local company ${suffix.slice(0, 8)}`,
              organizationType: "company",
              description: "Local-only company profile for verification tests.",
              website: null,
              region: "Local test region",
            }),
          },
        );
        assert.equal(otherOrganizationResponse.status, 201);
        const { organizationId: otherOrganizationId } =
          await otherOrganizationResponse.json();
        createdOrganizationIds.push(otherOrganizationId);

        const otherSubmission = await fetch(
          new URL(
            `/api/organizations/${otherOrganizationId}/verification`,
            config.appUrl,
          ),
          {
            method: "POST",
            headers: { Authorization: `Bearer ${userB.token}` },
          },
        );
        assert.equal(otherSubmission.status, 200);

        const pendingQueue = await fetch(
          new URL("/api/admin/organizations", config.appUrl),
          { headers: { Authorization: `Bearer ${userA.token}` } },
        );
        assert.equal(pendingQueue.status, 200);
        const pendingBody = await pendingQueue.json();
        assert.ok(
          pendingBody.organizations.some(
            ({ id }) => id === otherOrganizationId,
          ),
        );

        const selfReview = await fetch(
          new URL(
            `/api/admin/organizations/${otherOrganizationId}/verification`,
            config.appUrl,
          ),
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userB.token}`,
            },
            body: JSON.stringify({
              decision: "verified",
              note: "Self-review must be denied.",
            }),
          },
        );
        assert.equal(selfReview.status, 403);

        const verificationResponse = await fetch(
          new URL(
            `/api/admin/organizations/${otherOrganizationId}/verification`,
            config.appUrl,
          ),
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userA.token}`,
            },
            body: JSON.stringify({
              decision: "verified",
              note: "Local integration review completed.",
            }),
          },
        );
        assert.equal(verificationResponse.status, 200);

        const verifiedOrganizations = await callApi(
          "/api/organizations",
          userB.token,
        );
        assert.equal(verifiedOrganizations.status, 200);
        assert.equal(
          (await verifiedOrganizations.json()).organizations.find(
            ({ id }) => id === otherOrganizationId,
          ).verification_status,
          "verified",
        );

        const { data: ownAudit, error: ownAuditError } = await userA.client
          .from("identity_audit_log")
          .select("event_type,entity_id")
          .eq("entity_id", otherOrganizationId);
        assert.ifError(ownAuditError);
        assert.ok(
          ownAudit.some(
            ({ event_type }) =>
              event_type === "organization.created" ||
              event_type === "organization.verification_changed",
          ),
        );
        const { data: foreignAudit, error: foreignAuditError } =
          await userB.client
            .from("identity_audit_log")
            .select("id")
            .eq("entity_id", otherOrganizationId);
        assert.ifError(foreignAuditError);
        assert.deepEqual(foreignAudit, []);

        const selfSuspension = await userA.client.rpc("admin_update_user", {
          p_user_id: userA.userId,
          p_account_status: "suspended",
          p_roles: null,
        });
        assert.equal(selfSuspension.error?.code, "42501");
        const { data: adminRow, error: adminRowError } = await userA.client
          .from("users")
          .select("account_status")
          .eq("id", userA.userId)
          .single();
        assert.ifError(adminRowError);
        assert.equal(adminRow.account_status, "active");

        const deniedUpdate = await fetch(
          new URL("/api/admin/users", config.appUrl),
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userB.token}`,
            },
            body: JSON.stringify({
              userId: userA.userId,
              roles: ["Administrator"],
            }),
          },
        );
        assert.equal(deniedUpdate.status, 403);

        const adminUpdate = await fetch(
          new URL("/api/admin/users", config.appUrl),
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userA.token}`,
            },
            body: JSON.stringify({
              userId: userB.userId,
              roles: ["Developer"],
            }),
          },
        );
        assert.equal(adminUpdate.status, 200);

        const { data: updatedRoles, error: updatedRolesError } =
          await userB.client
            .from("user_roles")
            .select("role")
            .eq("user_id", userB.userId);
        assert.ifError(updatedRolesError);
        assert.deepEqual(updatedRoles.map(({ role }) => role), ["Developer"]);

        const selfDemotion = await fetch(
          new URL("/api/admin/users", config.appUrl),
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userA.token}`,
            },
            body: JSON.stringify({
              userId: userA.userId,
              roles: ["Citizen"],
            }),
          },
        );
        assert.equal(selfDemotion.status, 403);

        const suspendUser = await fetch(
          new URL("/api/admin/users", config.appUrl),
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userA.token}`,
            },
            body: JSON.stringify({
              userId: userB.userId,
              accountStatus: "suspended",
            }),
          },
        );
        assert.equal(suspendUser.status, 200);
        const suspendedIdentity = await callApi(
          "/api/identity",
          userB.token,
        );
        assert.equal(suspendedIdentity.status, 403);

        const restoreUser = await fetch(
          new URL("/api/admin/users", config.appUrl),
          {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${userA.token}`,
            },
            body: JSON.stringify({
              userId: userB.userId,
              accountStatus: "active",
            }),
          },
        );
        assert.equal(restoreUser.status, 200);
      });

      await t.test("Engine 03 limits are shared across clients and concurrent calls", async () => {
        const secondOwnerClient = makeClient(
          config.supabaseUrl,
          config.publishableKey,
        );
        const ownerSession = await userA.client.auth.getSession();
        assert.ifError(ownerSession.error);
        assert.ok(ownerSession.data.session);
        const secondSession = await secondOwnerClient.auth.setSession({
          access_token: userA.token,
          refresh_token: ownerSession.data.session.refresh_token,
        });
        assert.ifError(secondSession.error);
        const results = await Promise.all(
          Array.from({ length: 12 }, (_, index) =>
            (index % 2 === 0 ? userA.client : secondOwnerClient).rpc(
              "consume_my_engine03_rate_limit",
              { p_action: "speech_transcribe" },
            ),
          ),
        );
        const rows = results.map(({ data, error }) => {
          assert.ifError(error);
          assert.ok(Array.isArray(data));
          assert.equal(data.length, 1);
          return data[0];
        });
        assert.equal(rows.filter(({ allowed }) => allowed).length, 10);
        const denied = rows.filter(({ allowed }) => !allowed);
        assert.equal(denied.length, 2);
        assert.ok(
          denied.every(
            ({ retry_after_seconds }) =>
              Number.isInteger(retry_after_seconds) &&
              retry_after_seconds > 0 &&
              retry_after_seconds <= 3600,
          ),
        );

        const otherUserResult = await userB.client.rpc(
          "consume_my_engine03_rate_limit",
          { p_action: "speech_transcribe" },
        );
        assert.ifError(otherUserResult.error);
        assert.equal(otherUserResult.data[0].allowed, true);
      });
    } finally {
      if (createdOrganizationIds.length > 0) {
        const { error } = await admin
          .from("organizations")
          .delete()
          .in("id", createdOrganizationIds);
        assert.ifError(error);
      }
      const auditedEntityIds = [...createdOrganizationIds, ...createdUserIds];
      if (auditedEntityIds.length > 0) {
        const { error: auditError } = await admin
          .from("identity_audit_log")
          .delete()
          .in("entity_id", auditedEntityIds);
        assert.ifError(auditError);
      }
      if (createdUserIds.length > 0) {
        const { error } = await admin
          .from("identity_audit_log")
          .delete()
          .in("actor_user_id", createdUserIds);
        assert.ifError(error);
      }
      if (createdVoicePaths.length > 0) {
        const { error } = await admin.storage
          .from("voice-recordings")
          .remove(createdVoicePaths);
        assert.ifError(error);
      }
      if (createdRecordingIds.length > 0) {
        const { error } = await admin
          .from("voice_recordings")
          .delete()
          .in("id", createdRecordingIds);
        assert.ifError(error);
      }
      if (createdStoragePaths.length > 0) {
        const { error } = await admin.storage
          .from("profile-pictures")
          .remove(createdStoragePaths);
        assert.ifError(error);
      }
      if (createdSolutionIds.length > 0) {
        const { error } = await admin
          .from("solutions")
          .delete()
          .in("id", createdSolutionIds);
        assert.ifError(error);
      }
      if (createdReportIds.length > 0) {
        const { error } = await admin
          .from("reports")
          .delete()
          .in("id", createdReportIds);
        assert.ifError(error);
      }
      if (affectedClusterIds.size > 0) {
        const clusterIds = [...affectedClusterIds];
        const [
          { data: remainingReports, error: reportsError },
          { data: remainingSolutions, error: solutionsError },
        ] = await Promise.all([
          admin
            .from("reports")
            .select("cluster_id")
            .in("cluster_id", clusterIds),
          admin
            .from("solutions")
            .select("cluster_id")
            .in("cluster_id", clusterIds),
        ]);
        assert.ifError(reportsError);
        assert.ifError(solutionsError);
        const occupied = new Set([
          ...(remainingReports ?? []).map(({ cluster_id }) => cluster_id),
          ...(remainingSolutions ?? []).map(({ cluster_id }) => cluster_id),
        ]);
        const emptyClusters = clusterIds.filter((id) => !occupied.has(id));
        if (emptyClusters.length > 0) {
          const { error } = await admin
            .from("clusters")
            .delete()
            .in("id", emptyClusters);
          assert.ifError(error);
        }
      }
      await Promise.all(
        createdUserIds.map((userId) => admin.auth.admin.deleteUser(userId)),
      );
      for (const { client } of accountClients) {
        await client.auth.signOut();
      }
    }
  },
);
