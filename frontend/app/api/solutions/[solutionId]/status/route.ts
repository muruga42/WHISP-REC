import { proxyBackendRequest } from "@/lib/backend-proxy";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ solutionId: string }> },
) {
  const { solutionId } = await context.params;
  return proxyBackendRequest(
    request,
    `/v1/solutions/${encodeURIComponent(solutionId)}/status`,
  );
}
