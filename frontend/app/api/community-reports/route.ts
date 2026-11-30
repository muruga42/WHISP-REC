import { proxyBackendRequest } from "@/lib/backend-proxy";

export function GET(request: Request) {
  const query = new URL(request.url).search;
  return proxyBackendRequest(request, `/v1/community-reports${query}`);
}
