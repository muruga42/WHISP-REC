import { proxyBackendRequest } from "@/lib/backend-proxy";

export function GET(request: Request) {
  return proxyBackendRequest(request, "/v1/admin/provider-authorizations");
}
