export async function readApiErrorCode(
  response: Response,
): Promise<string | null> {
  const responseText = await response.clone().text();
  let payload: unknown;
  try {
    payload = JSON.parse(responseText);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
  if (
    !payload ||
    typeof payload !== "object" ||
    !("error" in payload) ||
    typeof payload.error !== "string"
  ) {
    return null;
  }
  return payload.error;
}
