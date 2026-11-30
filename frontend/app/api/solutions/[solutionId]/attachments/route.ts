import { NextResponse } from "next/server";
import { proxyBackendRequest } from "@/lib/backend-proxy";

const maximumAttachmentBytes = 10 * 1024 * 1024;

function solutionAttachmentsPath(solutionId: string) {
  return `/v1/solutions/${encodeURIComponent(solutionId)}/attachments`;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ solutionId: string }> },
) {
  const { solutionId } = await context.params;
  return proxyBackendRequest(request, solutionAttachmentsPath(solutionId));
}

export async function POST(
  request: Request,
  context: { params: Promise<{ solutionId: string }> },
) {
  const { solutionId } = await context.params;
  const contentLength = request.headers.get("content-length");
  if (
    contentLength !== null &&
    (!/^[0-9]+$/.test(contentLength) ||
      Number(contentLength) > maximumAttachmentBytes)
  ) {
    return NextResponse.json(
      { error: "solution_attachment_too_large" },
      { status: 413 },
    );
  }
  return proxyBackendRequest(
    request,
    solutionAttachmentsPath(solutionId),
    maximumAttachmentBytes,
    "solution_attachment_too_large",
  );
}
