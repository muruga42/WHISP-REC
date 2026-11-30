import { proxyBackendRequest } from "@/lib/backend-proxy";

export async function GET(
  request: Request,
  context: { params: Promise<{ attachmentId: string }> },
) {
  const { attachmentId } = await context.params;
  return proxyBackendRequest(
    request,
    `/v1/solutions/attachments/${encodeURIComponent(attachmentId)}`,
  );
}
