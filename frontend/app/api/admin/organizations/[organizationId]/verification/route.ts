import { proxyBackendRequest } from "@/lib/backend-proxy";

export function POST(
  request: Request,
  context: { params: Promise<{ organizationId: string }> },
) {
  return context.params.then(({ organizationId }) =>
    proxyBackendRequest(
      request,
      `/v1/admin/organizations/${encodeURIComponent(organizationId)}/verification`,
    ),
  );
}
