import type { Category, Scope } from "./categories";
import type { SarvamLanguageCode } from "./voice";

export type Visibility = "private" | "community";

export type KnowledgeReport = {
  knowledge_title: string;
  introduction: string;
  category: string;
  topic: string;
  contributor_expertise: string;
  main_topic: string;
  background_context: string;
  detailed_explanation: string;
  core_concepts: string[];
  key_insights: string[];
  experiences_shared: string[];
  problems_identified: string[];
  methods_approaches: string[];
  step_by_step_process: string[];
  tools_resources: string[];
  best_practices: string[];
  common_mistakes: string[];
  challenges_limitations: string[];
  solutions_discussed: string[];
  results_reported: string[];
  lessons_learned: string[];
  important_warnings: string[];
  different_perspectives: string[];
  unanswered_questions: string[];
  recommendations: string[];
  original_transcript: string;
  ai_summary: string;
};

export type StructuredReport = {
  report_type?: "problem" | "knowledge";
  scope: Scope;
  title: string;
  summary: string;
  category: Category;
  subcategory?: string | null;
  required_skills?: string[];
  industry?: string | null;
  problem_status?: "EXISTING_SOLUTION_IDENTIFIED" | "ACTIONABLE" | "RESEARCH_NEEDED" | "INSUFFICIENT_INFORMATION" | "NO_KNOWN_SOLUTION_IDENTIFIED";
  missing_information?: string[];
  occurrence_at?: string | null;
  severity: number;
  severity_reason: string;
  location_text: string | null;
  responsible_party: string | null;
  detected_language: string;
  tags: string[];
  affected_people: string | null;
  required_solution: string | null;
  knowledge_report?: KnowledgeReport;
};

export type ReportDraft = StructuredReport & {
  transcript: string;
  originalTranscript?: string;
  sourceTranscript?: string;
  translatedTranscript?: string;
  reportLanguageTranscript?: string;
  originalLanguageCode?: SarvamLanguageCode;
  targetLanguageCode?: SarvamLanguageCode;
  reportLanguageCode?: SarvamLanguageCode;
  lat: number | null;
  lng: number | null;
  source?: "ai" | "manual";
};

export type ClusterReport = {
  summary: string;
  location_text: string | null;
  created_at: string;
};

export type ClusterDetails = {
  cluster: {
    id: string;
    scope: Scope;
    category: Category;
    label: string;
    centroid_lat: number | null;
    centroid_lng: number | null;
    report_count: number;
    unique_contributor_count: number;
    created_at: string;
  };
  reports: ClusterReport[];
};
