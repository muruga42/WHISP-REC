import { proxyBackendRequest } from "@/lib/backend-proxy";

async function reportSolutionsPath(
  context: { params: Promise<{ reportId: string }> },
) {
  const { reportId } = await context.params;
  return `/v1/reports/${encodeURIComponent(reportId)}/solutions`;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ reportId: string }> },
) {
  return proxyBackendRequest(request, await reportSolutionsPath(context));
}

export async function POST(
  request: Request,
  context: { params: Promise<{ reportId: string }> },
) {
  return proxyBackendRequest(request, await reportSolutionsPath(context));
}
