import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { Database } from "@/lib/database.types";
import { getSupabaseServerConfig } from "@/lib/supabase-config";

export async function proxy(request: NextRequest) {
  const { url, key, authCookieName } = getSupabaseServerConfig();
  let response = NextResponse.next({ request });

  const supabase = createServerClient<Database>(url, key, {
    cookieOptions: { name: authCookieName },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value),
        );
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options),
        );
      },
    },
  });

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  const authCookieChunkPrefix = `${authCookieName}.`;
  const hasSessionCookie = request.cookies.getAll().some(({ name }) => {
    if (name === authCookieName) {
      return true;
    }
    const chunkIndex = name.startsWith(authCookieChunkPrefix)
      ? name.slice(authCookieChunkPrefix.length)
      : "";
    return /^\d+$/.test(chunkIndex);
  });
  if (!user && authError?.status === 0 && hasSessionCookie) {
    console.warn(
      "Supabase Auth could not verify the session in the route proxy; client identity checks will enforce access.",
      { path: request.nextUrl.pathname },
    );
    return response;
  }

  if (!user) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = "/login";
    redirectUrl.searchParams.set("next", request.nextUrl.pathname);
    const redirectResponse = NextResponse.redirect(redirectUrl);
    response.cookies.getAll().forEach((cookie) =>
      redirectResponse.cookies.set(cookie),
    );
    return redirectResponse;
  }

  return response;
}

export const config = {
  matcher: ["/dashboard/:path*", "/admin/:path*", "/profile/:path*"],
};
