import { proxyBackendRequest } from "@/lib/backend-proxy";

export function POST(request: Request) {
  return proxyBackendRequest(request, "/v1/provider-authorizations");
}
