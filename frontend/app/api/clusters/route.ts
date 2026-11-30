import { proxyBackendRequest } from "@/lib/backend-proxy";

const allowedParameters = new Set(["q", "category", "limit", "offset"]);

export function GET(request: Request) {
  const incoming = new URL(request.url).searchParams;
  const upstream = new URLSearchParams();
  for (const [key, value] of incoming) {
    if (allowedParameters.has(key)) {
      upstream.append(key, value);
    }
  }
  const query = upstream.size > 0 ? `?${upstream.toString()}` : "";
  return proxyBackendRequest(request, `/v1/clusters${query}`);
}
