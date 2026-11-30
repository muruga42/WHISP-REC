import { proxyBackendRequest } from "@/lib/backend-proxy";

export function POST(
  request: Request,
  context: { params: Promise<{ authorizationId: string }> },
) {
  return context.params.then(({ authorizationId }) =>
    proxyBackendRequest(
      request,
      `/v1/admin/provider-authorizations/${encodeURIComponent(authorizationId)}/review`,
    ),
  );
}
