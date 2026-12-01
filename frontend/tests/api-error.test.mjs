import assert from "node:assert/strict";
import test from "node:test";
import { readApiErrorCode } from "../lib/api-error.ts";

test("reads a structured backend error code from a response", async () => {
  const response = new Response(
    JSON.stringify({ error: "registration_incomplete" }),
    { status: 403, headers: { "Content-Type": "application/json" } },
  );

  assert.equal(await readApiErrorCode(response), "registration_incomplete");
});

test("does not interpret other forbidden responses as incomplete registration", async () => {
  const response = new Response(JSON.stringify({ error: "not_authorized" }), {
    status: 403,
    headers: { "Content-Type": "application/json" },
  });

  assert.equal(await readApiErrorCode(response), "not_authorized");
});

test("returns no error code for malformed or non-error response bodies", async () => {
  assert.equal(await readApiErrorCode(new Response("not json")), null);
  assert.equal(
    await readApiErrorCode(new Response(JSON.stringify({ message: "no code" }))),
    null,
  );
});
