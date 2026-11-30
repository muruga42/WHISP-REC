from __future__ import annotations

SUBCATEGORIES_BY_CATEGORY: dict[str, tuple[str, ...]] = {
    "water": ("drinking_water", "irrigation", "wastewater", "storage"),
    "roads": ("potholes", "signage", "bridges", "street_lights"),
    "electricity": ("outage", "billing", "grid_safety", "metering"),
    "sanitation": ("waste_collection", "public_toilets", "drainage", "pollution"),
    "transport": ("bus", "rail", "road_safety", "mobility_access"),
    "safety": ("public_safety", "disaster_response", "crime_prevention", "surveillance"),
    "education": ("school_access", "tutoring", "learning_disability", "digital_learning"),
    "health": ("health_information", "access_to_care", "mental_wellbeing", "chronic_support"),
    "career": ("job_search", "resume", "interview", "career_transition"),
    "finance": ("budgeting", "debt", "payments", "pension"),
    "accessibility": ("mobility", "vision", "hearing", "digital_access"),
    "legal": ("rights_information", "documentation", "dispute", "consumer_rights"),
    "customers": ("retention", "support", "feedback", "sales_service"),
    "marketing": ("campaign", "branding", "market_research", "digital_marketing"),
    "operations": ("inventory", "supply_chain", "process", "quality"),
    "staffing": ("hiring", "training", "retention", "workplace_safety"),
    "funding": ("cash_flow", "grant", "investment", "pricing"),
    "compliance": ("documentation", "tax", "industry_rule", "audit"),
    "technology": ("device", "software", "network", "digital_service"),
    "software": ("bug", "feature", "security", "architecture"),
}

PROBLEM_STATUSES = frozenset(
    {
        "EXISTING_SOLUTION_IDENTIFIED",
        "ACTIONABLE",
        "RESEARCH_NEEDED",
        "INSUFFICIENT_INFORMATION",
        "NO_KNOWN_SOLUTION_IDENTIFIED",
    }
)
