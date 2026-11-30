import { proxyBackendRequest } from "@/lib/backend-proxy";

export async function GET(
  request: Request,
  context: { params: Promise<{ reportId: string }> },
) {
  const { reportId } = await context.params;
  const query = new URL(request.url).search;
  return proxyBackendRequest(
    request,
    `/v1/reports/${encodeURIComponent(reportId)}/solution-discovery${query}`,
  );
}
