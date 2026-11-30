import { getSupabasePublicConfig } from "@/lib/supabase-config";
import type { Identity, UserRole } from "@/lib/identity";
import {
  createSupabaseUserClient,
  getBearerToken,
} from "@/lib/supabase-server";

const pictureFilePattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|jpeg|png|webp)$/i;

function getOwnedProfilePicturePath(
  value: string | null,
  userId: string,
  projectUrl: string,
) {
  if (value === null) {
    return null;
  }

  let path = value;
  if (/^https?:\/\//i.test(value)) {
    const storedUrl = new URL(value);
    const projectOrigin = new URL(projectUrl).origin;
    const storagePrefix = `/storage/v1/object/public/profile-pictures/${userId}/`;
    if (
      storedUrl.origin !== projectOrigin ||
      !storedUrl.pathname.startsWith(storagePrefix)
    ) {
      throw new Error("Stored profile picture is not owned by this user.");
    }
    path = storedUrl.pathname.slice(storagePrefix.length);
  } else if (path.startsWith(`${userId}/`)) {
    path = path.slice(userId.length + 1);
  } else {
    throw new Error("Stored profile picture path is invalid.");
  }

  if (!pictureFilePattern.test(path)) {
    throw new Error("Stored profile picture path is invalid.");
  }
  return `${userId}/${path}`;
}

export async function getIdentity(request: Request): Promise<Identity | null> {
  const token = getBearerToken(request);
  if (!token) {
    return null;
  }

  const supabase = createSupabaseUserClient(token);
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData.user) {
    return null;
  }

  const userId = authData.user.id;
  const publicSupabaseUrl = getSupabasePublicConfig().url;
  const [
    { data: user, error: userError },
    { data: profile, error: profileError },
    { data: roleRows, error: rolesError },
    { data: capabilityRows, error: capabilitiesError },
  ] = await Promise.all([
    supabase
      .from("users")
      .select("id,email,full_name,account_status,terms_accepted_at,created_at")
      .eq("id", userId)
      .maybeSingle(),
    supabase
      .from("user_profiles")
      .select("profile_picture,preferred_language,bio,reporting_privacy")
      .eq("user_id", userId)
      .maybeSingle(),
    supabase.from("user_roles").select("role").eq("user_id", userId),
    supabase
      .from("user_capabilities")
      .select("capability")
      .eq("user_id", userId),
  ]);

  if (userError || profileError || rolesError || capabilitiesError) {
    throw new Error(
      `Identity lookup failed: ${userError?.message ?? profileError?.message ?? rolesError?.message ?? capabilitiesError?.message}`,
    );
  }
  if (!user || !profile) {
    throw new Error("The authenticated account is missing its application profile.");
  }

  const picturePath = getOwnedProfilePicturePath(
    profile.profile_picture,
    userId,
    publicSupabaseUrl,
  );
  const roles = (roleRows ?? []).map((row) => row.role as UserRole);
  const capabilities = (capabilityRows ?? []).map(
    (row) => row.capability as Identity["capabilities"][number],
  );

  return {
    user: {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      accountStatus: user.account_status,
      termsAcceptedAt: user.terms_accepted_at,
      createdAt: user.created_at,
    },
    profile: {
      profilePicture: picturePath
        ? new URL(
            `/storage/v1/object/public/profile-pictures/${picturePath}`,
            publicSupabaseUrl,
          ).toString()
        : null,
      profilePicturePath: picturePath,
      preferredLanguage: profile.preferred_language as "en" | "hi",
      bio: profile.bio,
      reportingPrivacy: profile.reporting_privacy,
    },
    roles,
    isAdministrator: roles.includes("Administrator"),
    capabilities,
  };
}
