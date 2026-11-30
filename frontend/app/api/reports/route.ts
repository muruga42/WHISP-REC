import { proxyBackendRequest } from "@/lib/backend-proxy";

export function POST(request: Request) {
  return proxyBackendRequest(request, "/v1/reports");
}

export function GET(request: Request) {
  const query = new URL(request.url).search;
  return proxyBackendRequest(request, `/v1/reports${query}`);
}
