export const USER_ROLES = [
  "Citizen",
  "Farmer",
  "Shop Owner",
  "Student",
  "Developer",
  "Engineer",
  "NGO",
  "Expert",
] as const;

export const USER_CAPABILITIES = [
  "citizen",
  "individual_solver",
  "developer",
  "researcher",
  "student",
] as const;

export const REGISTRATION_DRAFT_KEY = "whisperflow-registration-pending";

export type UserRole = (typeof USER_ROLES)[number] | "Administrator";
export type UserCapability = (typeof USER_CAPABILITIES)[number];

export type Identity = {
  user: {
    id: string;
    email: string;
    fullName: string;
    accountStatus: "active" | "suspended" | "disabled";
    termsAcceptedAt: string | null;
    createdAt: string;
  };
  profile: {
    profilePicture: string | null;
    profilePicturePath: string | null;
    preferredLanguage: "en" | "hi";
    bio: string | null;
    reportingPrivacy: "public" | "private" | "anonymous";
  };
  roles: UserRole[];
  isAdministrator: boolean;
  capabilities: UserCapability[];
};
