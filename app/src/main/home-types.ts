import type { RoutineSchedule } from "./types";

export interface HomeItem {
  id: string;
  kind: "question" | "report" | "routine" | "event" | "own";
  title: string;
  summary: string;
  at_ms: number;
  member_id: number;
  name: string;
  avatar: string;
  turn_id: number | null;
  conversation_id: number | null;
  routine_id: number | null;
  all_day?: boolean;
  end_ms?: number;
  event_id?: number;
  notes?: string;
  added_by?: number | null;
  rhythm?: boolean;
  rhythm_schedule?: RoutineSchedule;
  run_status?: string;
}
export type GoogleCalendarState = "connected" | "not_connected" | "unreadable";
export interface HomeOverview {
  generated_at_ms: number;
  today: HomeItem[];
  reports: HomeItem[];
  calendar: HomeItem[];
  calendar_days?: string[];
  calendar_events?: HomeItem[];
  calendar_google?: GoogleCalendarState;
  calendar_note?: string;
  calendar_items?: HomeItem[];
  calendar_counts?: Record<string, number>;
  counts: { today: number; reports: number; calendar: number };
}
