export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  public: {
    Tables: {
      users: {
        Row: {
          id: string;
          email: string;
          full_name: string;
          account_status: Database["public"]["Enums"]["account_status"];
          terms_accepted_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          email: string;
          full_name: string;
          account_status?: Database["public"]["Enums"]["account_status"];
          terms_accepted_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          email?: string;
          full_name?: string;
          account_status?: Database["public"]["Enums"]["account_status"];
          terms_accepted_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_profiles: {
        Row: {
          id: string;
          user_id: string;
          profile_picture: string | null;
          preferred_language: string;
          bio: string | null;
          reporting_privacy: Database["public"]["Enums"]["reporting_privacy"];
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          profile_picture?: string | null;
          preferred_language?: string;
          bio?: string | null;
          reporting_privacy?: Database["public"]["Enums"]["reporting_privacy"];
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          profile_picture?: string | null;
          preferred_language?: string;
          bio?: string | null;
          reporting_privacy?: Database["public"]["Enums"]["reporting_privacy"];
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "user_profiles_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: true;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      user_roles: {
        Row: {
          id: string;
          user_id: string;
          role: Database["public"]["Enums"]["platform_role"];
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          role: Database["public"]["Enums"]["platform_role"];
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          role?: Database["public"]["Enums"]["platform_role"];
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "user_roles_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      user_capabilities: {
        Row: {
          user_id: string;
          capability: string;
          created_at: string;
        };
        Insert: {
          user_id: string;
          capability: string;
          created_at?: string;
        };
        Update: {
          user_id?: string;
          capability?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      organizations: {
        Row: {
          id: string;
          name: string;
          organization_type: string;
          description: string;
          website: string | null;
          region: string;
          created_by: string;
          verification_status: string;
          verification_submitted_at: string | null;
          verification_reviewed_at: string | null;
          verification_reviewed_by: string | null;
          verification_note: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          organization_type: string;
          description: string;
          website?: string | null;
          region: string;
          created_by: string;
          verification_status?: string;
          verification_submitted_at?: string | null;
          verification_reviewed_at?: string | null;
          verification_reviewed_by?: string | null;
          verification_note?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          organization_type?: string;
          description?: string;
          website?: string | null;
          region?: string;
          created_by?: string;
          verification_status?: string;
          verification_submitted_at?: string | null;
          verification_reviewed_at?: string | null;
          verification_reviewed_by?: string | null;
          verification_note?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      organization_memberships: {
        Row: {
          id: string;
          organization_id: string;
          user_id: string;
          member_role: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          user_id: string;
          member_role: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          user_id?: string;
          member_role?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      identity_audit_log: {
        Row: {
          id: number;
          actor_user_id: string | null;
          event_type: string;
          entity_type: string;
          entity_id: string | null;
          details: Json;
          created_at: string;
        };
        Insert: {
          id?: number;
          actor_user_id?: string | null;
          event_type: string;
          entity_type: string;
          entity_id?: string | null;
          details?: Json;
          created_at?: string;
        };
        Update: {
          id?: number;
          actor_user_id?: string | null;
          event_type?: string;
          entity_type?: string;
          entity_id?: string | null;
          details?: Json;
          created_at?: string;
        };
        Relationships: [];
      };
      clusters: {
        Row: {
          id: string;
          scope: string;
          category: string;
          label: string;
          centroid_lat: number | null;
          centroid_lng: number | null;
          tag_set: string[];
          report_count: number;
          unique_contributor_count: number;
          status: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          scope: string;
          category: string;
          label: string;
          centroid_lat?: number | null;
          centroid_lng?: number | null;
          tag_set?: string[];
          report_count?: number;
          unique_contributor_count?: number;
          status?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          scope?: string;
          category?: string;
          label?: string;
          centroid_lat?: number | null;
          centroid_lng?: number | null;
          tag_set?: string[];
          report_count?: number;
          unique_contributor_count?: number;
          status?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      reports: {
        Row: {
          id: string;
          contributor_id: string;
          submitter_id: string | null;
          reporter_privacy: Database["public"]["Enums"]["reporting_privacy"];
          scope: string;
          transcript: string;
          title: string;
          summary: string;
          category: string;
          severity: number;
          severity_reason: string;
          location_text: string | null;
          lat: number | null;
          lng: number | null;
          responsible_party: string | null;
          language: string;
          tags: string[];
          tag_set: string[];
          visibility: string;
          consent: boolean;
          cluster_id: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          contributor_id: string;
          submitter_id?: string | null;
          reporter_privacy?: Database["public"]["Enums"]["reporting_privacy"];
          scope: string;
          transcript: string;
          title: string;
          summary: string;
          category: string;
          severity: number;
          severity_reason: string;
          location_text?: string | null;
          lat?: number | null;
          lng?: number | null;
          responsible_party?: string | null;
          language: string;
          tags: string[];
          tag_set?: string[];
          visibility: string;
          consent: boolean;
          cluster_id?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          contributor_id?: string;
          submitter_id?: string | null;
          reporter_privacy?: Database["public"]["Enums"]["reporting_privacy"];
          scope?: string;
          transcript?: string;
          title?: string;
          summary?: string;
          category?: string;
          severity?: number;
          severity_reason?: string;
          location_text?: string | null;
          lat?: number | null;
          lng?: number | null;
          responsible_party?: string | null;
          language?: string;
          tags?: string[];
          tag_set?: string[];
          visibility?: string;
          consent?: boolean;
          cluster_id?: string | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "reports_submitter_id_fkey";
            columns: ["submitter_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "reports_cluster_id_fkey";
            columns: ["cluster_id"];
            isOneToOne: false;
            referencedRelation: "clusters";
            referencedColumns: ["id"];
          },
        ];
      };
      solutions: {
        Row: {
          id: string;
          cluster_id: string;
          proposed_by: string | null;
          expertise: string;
          approach: string;
          resources: string;
          timeline: string;
          impact: string;
          status: string;
          stage: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          cluster_id: string;
          proposed_by?: string | null;
          expertise: string;
          approach: string;
          resources: string;
          timeline: string;
          impact: string;
          status?: string;
          stage?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          cluster_id?: string;
          proposed_by?: string | null;
          expertise?: string;
          approach?: string;
          resources?: string;
          timeline?: string;
          impact?: string;
          status?: string;
          stage?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "solutions_cluster_id_fkey";
            columns: ["cluster_id"];
            isOneToOne: false;
            referencedRelation: "clusters";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "solutions_proposed_by_fkey";
            columns: ["proposed_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      voice_recordings: {
        Row: {
          id: string;
          user_id: string;
          storage_path: string;
          content_type: string;
          file_size_bytes: number;
          duration_ms: number;
          created_at: string;
        };
        Insert: {
          id: string;
          user_id: string;
          storage_path: string;
          content_type: string;
          file_size_bytes: number;
          duration_ms: number;
          created_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          storage_path?: string;
          content_type?: string;
          file_size_bytes?: number;
          duration_ms?: number;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "voice_recordings_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: Record<string, never>;
    Functions: {
      admin_update_user: {
        Args: {
          p_user_id: string;
          p_account_status?: Database["public"]["Enums"]["account_status"] | null;
          p_roles?: Database["public"]["Enums"]["platform_role"][] | null;
        };
        Returns: undefined;
      };
      complete_my_registration: {
        Args: {
          p_full_name: string;
          p_roles: Database["public"]["Enums"]["platform_role"][];
          p_reporting_privacy: Database["public"]["Enums"]["reporting_privacy"];
          p_terms_accepted: boolean;
        };
        Returns: undefined;
      };
      complete_my_identity_registration: {
        Args: {
          p_full_name: string;
          p_roles: Database["public"]["Enums"]["platform_role"][];
          p_reporting_privacy: Database["public"]["Enums"]["reporting_privacy"];
          p_terms_accepted: boolean;
          p_capabilities: string[];
        };
        Returns: undefined;
      };
      create_my_organization: {
        Args: {
          p_name: string;
          p_organization_type: string;
          p_description: string;
          p_website: string | null;
          p_region: string;
        };
        Returns: string;
      };
      is_active_user: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      is_administrator: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      is_registered_user: {
        Args: Record<PropertyKey, never>;
        Returns: boolean;
      };
      list_my_organizations: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      list_organization_verification_queue: {
        Args: Record<PropertyKey, never>;
        Returns: Json;
      };
      rec_get_cluster: {
        Args: { p_cluster_id: string };
        Returns: Json;
      };
      rec_submit_report: {
        Args: { p_report: Json };
        Returns: Json;
      };
      rec_submit_solution: {
        Args: { p_solution: Json };
        Returns: Json;
      };
      register_my_voice_recording: {
        Args: {
          p_recording_id: string;
          p_storage_path: string;
          p_content_type: string;
          p_file_size_bytes: number;
          p_duration_ms: number;
        };
        Returns: Json;
      };
      review_organization_verification: {
        Args: {
          p_organization_id: string;
          p_decision: string;
          p_note: string;
        };
        Returns: undefined;
      };
      set_my_capabilities: {
        Args: { p_capabilities: string[] };
        Returns: undefined;
      };
      submit_my_organization_verification: {
        Args: { p_organization_id: string };
        Returns: undefined;
      };
      update_my_identity_profile: {
        Args: {
          p_full_name: string;
          p_bio: string | null;
          p_preferred_language: string;
          p_reporting_privacy: Database["public"]["Enums"]["reporting_privacy"];
          p_profile_picture: string | null;
          p_roles: Database["public"]["Enums"]["platform_role"][];
          p_capabilities: string[] | null;
        };
        Returns: undefined;
      };
      update_my_profile: {
        Args: {
          p_full_name: string;
          p_bio: string | null;
          p_preferred_language: string;
          p_reporting_privacy: Database["public"]["Enums"]["reporting_privacy"];
          p_profile_picture: string | null;
          p_roles: Database["public"]["Enums"]["platform_role"][];
        };
        Returns: undefined;
      };
    };
    Enums: {
      account_status: "active" | "suspended" | "disabled";
      platform_role:
        | "Citizen"
        | "Farmer"
        | "Shop Owner"
        | "Student"
        | "Developer"
        | "Engineer"
        | "NGO"
        | "Expert"
        | "Administrator";
      reporting_privacy: "public" | "private" | "anonymous";
    };
    CompositeTypes: Record<string, never>;
  };
};
