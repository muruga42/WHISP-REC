export const categoriesByScope = {
  public: [
    "water",
    "roads",
    "electricity",
    "sanitation",
    "transport",
    "safety",
  ],
  personal: [
    "education",
    "health",
    "career",
    "finance",
    "accessibility",
    "legal",
  ],
  business: [
    "customers",
    "marketing",
    "operations",
    "staffing",
    "funding",
    "compliance",
  ],
} as const;

export type Scope = keyof typeof categoriesByScope;
export type Category = (typeof categoriesByScope)[Scope][number];

export function isScope(value: unknown): value is Scope {
  return value === "public" || value === "personal" || value === "business";
}

export function isCategoryForScope(
  scope: Scope,
  value: unknown,
): value is Category {
  return (
    typeof value === "string" &&
    (categoriesByScope[scope] as readonly string[]).includes(value)
  );
}
