import { NextResponse } from "next/server";
import type { Database } from "@/lib/database.types";
import { USER_ROLES } from "@/lib/identity";
import { callBackendApi } from "@/lib/backend-proxy";
import { createSupabaseServerClient } from "@/lib/supabase-server";

type PlatformRole = Database["public"]["Enums"]["platform_role"];
type ReportingPrivacy = Database["public"]["Enums"]["reporting_privacy"];

function isRegistrationRole(value: unknown): value is Exclude<PlatformRole, "Administrator"> {
  return USER_ROLES.some((role) => role === value);
}

function isReportingPrivacy(value: unknown): value is ReportingPrivacy {
  return value === "public" || value === "private" || value === "anonymous";
}

function redirectToPath(request: Request, path: string) {
  const response = NextResponse.redirect(new URL(path, request.url));
  response.headers.set("Location", path);
  return response;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const destination =
    url.searchParams.get("next") === "/auth/update-password"
      ? "/auth/update-password"
      : "/profile/setup";
  if (!code) {
    return redirectToPath(request, "/login?auth_error=callback");
  }

  try {
    const supabase = await createSupabaseServerClient();
    const { data: sessionData, error } =
      await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      console.error("Auth callback exchange failed.", error);
      return redirectToPath(request, "/login?auth_error=callback");
    }
    if (!sessionData.session) {
      console.error("Auth callback exchange returned no session.");
      return redirectToPath(request, "/login?auth_error=callback");
    }

    if (destination === "/profile/setup") {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      const metadata = userData.user?.user_metadata as
        | Record<string, unknown>
        | undefined;
      const fullName =
        typeof metadata?.full_name === "string" ? metadata.full_name.trim() : "";
      const rawRoles = Array.isArray(metadata?.roles) ? metadata.roles : [];
      const roles = rawRoles.filter(isRegistrationRole);
      const rawCapabilities = Array.isArray(metadata?.capabilities)
        ? metadata.capabilities
        : ["citizen"];
      const capabilities = rawCapabilities.filter(
        (capability): capability is
          | "citizen"
          | "individual_solver"
          | "developer"
          | "researcher"
          | "student" =>
          typeof capability === "string" &&
          [
            "citizen",
            "individual_solver",
            "developer",
            "researcher",
            "student",
          ].includes(capability),
      );
      const privacy = metadata?.reporting_privacy;
      if (
        userError ||
        !userData.user ||
        fullName.length < 2 ||
        fullName.length > 100 ||
        roles.length !== rawRoles.length ||
        roles.length < 1 ||
        capabilities.length !== rawCapabilities.length ||
        capabilities.length < 1 ||
        !isReportingPrivacy(privacy) ||
        metadata?.accepted_terms !== true
      ) {
        console.error("Registration metadata was incomplete after confirmation.");
        return redirectToPath(request, "/profile/setup?registration_error=1");
      }

      const accessToken = sessionData.session.access_token;

      let registrationResponse: Response;
      try {
        registrationResponse = await callBackendApi("/v1/auth/register", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            fullName,
            roles,
            capabilities,
            reportingPrivacy: privacy,
            acceptedTerms: true,
          }),
        });
      } catch (registrationError) {
        console.error(
          "Registration completion after confirmation failed.",
          registrationError,
        );
        return redirectToPath(request, "/profile/setup?registration_error=1");
      }
      if (!registrationResponse.ok) {
        console.error(
          "Registration completion after confirmation failed.",
          registrationResponse.status,
        );
        return redirectToPath(request, "/profile/setup?registration_error=1");
      }
    }

    return redirectToPath(request, destination);
  } catch (error) {
    console.error("Auth callback failed.", error);
    return redirectToPath(request, "/login?auth_error=callback");
  }
}
