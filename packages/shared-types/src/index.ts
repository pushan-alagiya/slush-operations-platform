export type RoleCode =
  | 'SUPER_ADMIN'
  | 'SLUSH_STAFF'
  | 'TEAM_LEAD'
  | 'VOLUNTEER_LEAD'
  | 'VOLUNTEER'
  | 'ATTENDEE'
  | 'AUDITOR';

export type ApplicationStatus =
  | 'DRAFT'
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'ACCEPTED'
  | 'WAITLISTED'
  | 'REJECTED'
  | 'ONBOARDED';

export type ShiftStatus =
  | 'DRAFT'
  | 'PUBLISHED'
  | 'OPEN'
  | 'FULL'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED';

export type AssignmentStatus =
  | 'BOOKED'
  | 'CONFIRMED'
  | 'CHECKED_IN'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'NO_SHOW'
  | 'EXCUSED_ABSENCE'
  | 'REASSIGNED';

export type MealType = 'LUNCH' | 'DINNER';

export type AnnouncementChannel =
  | 'GLOBAL'
  | 'TEAM'
  | 'LEAD'
  | 'SHIFT'
  | 'EVENT'
  | 'EMERGENCY';

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  correlationId: string;
  code: string;
}
