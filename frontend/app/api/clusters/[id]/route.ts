import { proxyBackendRequest } from "@/lib/backend-proxy";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return proxyBackendRequest(
    request,
    `/v1/clusters/${encodeURIComponent(id)}`,
  );
}
