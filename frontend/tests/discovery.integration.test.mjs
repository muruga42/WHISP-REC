import assert from "node:assert/strict";
import test from "node:test";

const appUrl = process.env.WHISPERFLOW_TEST_APP_URL;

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

const ready = Boolean(appUrl && isLoopback(appUrl));

test(
  "public challenge discovery API",
  { skip: ready ? false : "Requires a local prototype URL." },
  async (t) => {
    const baseUrl = new URL(appUrl);
    await t.test("lists only public challenges without private fields", async () => {
      const response = await fetch(
        new URL("/api/clusters?limit=24&offset=0", baseUrl),
      );
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.ok(Number.isInteger(result.total));
      assert.ok(Array.isArray(result.clusters));
      assert.ok(
        result.clusters.every(
          (cluster) =>
            cluster.scope === "public" &&
            typeof cluster.id === "string" &&
            !("user_id" in cluster) &&
            !("transcript" in cluster),
        ),
      );
    });

    await t.test("supports category filtering and rejects private categories", async () => {
      const filtered = await fetch(
        new URL("/api/clusters?category=water&limit=24&offset=0", baseUrl),
      );
      assert.equal(filtered.status, 200);
      const result = await filtered.json();
      assert.ok(result.clusters.every((cluster) => cluster.category === "water"));

      const rejected = await fetch(
        new URL("/api/clusters?category=education", baseUrl),
      );
      assert.equal(rejected.status, 400);
      assert.deepEqual(await rejected.json(), {
        error: "invalid_discovery_query",
      });
    });
  },
);
