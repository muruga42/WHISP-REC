import { proxyBackendRequest } from "@/lib/backend-proxy";

export function PATCH(request: Request) {
  return proxyBackendRequest(request, "/v1/profile");
}
