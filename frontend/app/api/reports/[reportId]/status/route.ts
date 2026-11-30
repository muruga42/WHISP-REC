import { proxyBackendRequest } from "@/lib/backend-proxy";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ reportId: string }> },
) {
  const { reportId } = await context.params;
  return proxyBackendRequest(
    request,
    `/v1/reports/${encodeURIComponent(reportId)}/status`,
  );
}
