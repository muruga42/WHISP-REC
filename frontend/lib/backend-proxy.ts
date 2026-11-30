import "server-only";

import { NextResponse } from "next/server";

export class BackendNotConfiguredError extends Error {
  constructor() {
    super("The FastAPI backend URL is not configured.");
  }
}

class RequestBodyTooLargeError extends Error {}

async function readRequestBody(
  request: Request,
  maximumBytes?: number,
): Promise<ArrayBuffer> {
  if (maximumBytes === undefined) {
    return request.arrayBuffer();
  }
  const reader = request.body?.getReader();
  if (!reader) {
    return new ArrayBuffer(0);
  }
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    totalBytes += value.byteLength;
    if (totalBytes > maximumBytes) {
      void reader.cancel().catch(() => undefined);
      throw new RequestBodyTooLargeError();
    }
    chunks.push(value);
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body.buffer;
}

function getBackendUrl(path: string) {
  const configuredUrl = process.env.BACKEND_API_URL;
  if (!configuredUrl) {
    throw new BackendNotConfiguredError();
  }

  let base: URL;
  try {
    base = new URL(configuredUrl);
  } catch {
    throw new BackendNotConfiguredError();
  }
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new BackendNotConfiguredError();
  }

  return new URL(path.replace(/^\/+/, ""), `${base.origin}/`);
}

export async function callBackendApi(
  path: string,
  init: RequestInit,
): Promise<Response> {
  const url = getBackendUrl(path);
  return fetch(url, { ...init, cache: "no-store" });
}

export async function proxyBackendRequest(
  request: Request,
  path: string,
  maximumRequestBytes?: number,
  tooLargeErrorCode = "recording_too_large",
): Promise<Response> {
  const headers = new Headers();
  const authorization = request.headers.get("authorization");
  for (const headerName of [
    "authorization",
    "content-type",
    "x-recording-duration-ms",
    "x-file-name",
  ]) {
    const value = request.headers.get(headerName);
    if (value) {
      headers.set(headerName, value);
    }
  }

  const init: RequestInit = {
    method: request.method,
    headers,
    cache: "no-store",
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    const contentLength = request.headers.get("content-length");
    if (
      maximumRequestBytes !== undefined &&
      contentLength !== null &&
      /^[0-9]+$/.test(contentLength) &&
      Number(contentLength) > maximumRequestBytes
    ) {
      return NextResponse.json({ error: tooLargeErrorCode }, { status: 413 });
    }
  }

  try {
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = await readRequestBody(request, maximumRequestBytes);
    }
    const upstream = await callBackendApi(path, init);
    const responseHeaders = new Headers();
    for (const headerName of [
      "content-type",
      "cache-control",
      "retry-after",
      "content-disposition",
      "x-content-type-options",
    ]) {
      const value = upstream.headers.get(headerName);
      if (value) {
        responseHeaders.set(headerName, value);
      }
    }
    return new Response(await upstream.arrayBuffer(), {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: tooLargeErrorCode }, { status: 413 });
    }
    if (error instanceof BackendNotConfiguredError) {
      return NextResponse.json({ error: "backend_not_configured" }, { status: 503 });
    }
    console.error("FastAPI backend request failed.", { path, error });
    return NextResponse.json({ error: "backend_unavailable" }, { status: 502 });
  }
}
