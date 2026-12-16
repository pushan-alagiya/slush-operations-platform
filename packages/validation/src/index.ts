import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

export const bookShiftSchema = z.object({
  shiftId: z.string().uuid(),
});

export const bookMealSchema = z.object({
  mealPeriodId: z.string().uuid(),
  mealOptionId: z.string().uuid().optional(),
});

export const consentSchema = z.object({
  purpose: z.string().min(2).max(64),
  policyVersion: z.string().min(1).max(32),
  granted: z.boolean(),
});

export const submitApplicationSchema = z.object({
  preferredTeamIds: z.array(z.string().uuid()).min(1).max(3),
  preferredRoles: z.array(z.string().min(2).max(64)).min(1).max(5),
  skills: z.array(z.string().min(1).max(64)).max(15).default([]),
  experienceSummary: z.string().max(2000).optional(),
  availabilityNotes: z.string().max(1000).optional(),
  emergencyContactName: z.string().max(120).optional(),
  emergencyContactPhone: z.string().max(40).optional(),
  consentGranted: z.boolean().default(false),
  action: z.enum(['SAVE_DRAFT', 'SUBMIT']).default('SUBMIT'),
});

export const reviewApplicationStatusSchema = z.object({
  status: z.enum(['UNDER_REVIEW', 'ACCEPTED', 'WAITLISTED', 'REJECTED']),
  assignedTeamId: z.string().uuid().optional(),
  reason: z.string().max(500).optional(),
});

export const completeOnboardingTaskSchema = z.object({
  acknowledgedDocumentVersionId: z.string().uuid().optional(),
});

export const createOnboardingTaskSchema = z.object({
  code: z.string().min(2).max(48).regex(/^[A-Z0-9_]+$/),
  title: z.string().min(3).max(160),
  description: z.string().max(500).optional(),
  taskType: z.enum([
    'PROFILE_CONFIRM',
    'DOCUMENT_ACK',
    'AVAILABILITY_CONFIRM',
    'ORIENTATION',
    'SAFETY_ACK',
  ]),
  documentId: z.string().uuid().optional(),
  isRequired: z.boolean().default(true),
  blocksShiftBooking: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(100).default(10),
});

export const createShiftSchema = z.object({
  operationalAreaId: z.string().uuid(),
  title: z.string().min(3).max(160),
  locationDetail: z.string().min(2).max(160),
  startsAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }),
  capacity: z.number().int().min(1).max(200),
  requiresOnboarding: z.boolean().default(true),
});

export const overrideAssignShiftSchema = z.object({
  userId: z.string().uuid(),
  reason: z.string().min(3).max(500),
});

export const cancelShiftSchema = z.object({
  reason: z.string().max(500).optional(),
});

export const qrCheckInSchema = z.object({
  token: z.string().min(10).optional(),
  assignmentId: z.string().uuid().optional(),
  method: z.enum(['QR', 'MANUAL_LIST']),
  notes: z.string().max(500).optional(),
});

export const reserveMealSchema = z.object({
  mealPeriodId: z.string().uuid(),
  mealOptionId: z.string().uuid().optional(),
  overrideReason: z.string().min(3).max(500).optional(),
});

export const updateDietarySchema = z.object({
  dietCategory: z.enum([
    'STANDARD',
    'VEGETARIAN',
    'VEGAN',
    'GLUTEN_FREE',
    'LACTOSE_FREE',
    'HALAL',
    'KOSHER',
    'OTHER',
  ]),
  allergies: z.array(z.string().min(1).max(64)).max(20).default([]),
  notes: z.string().max(500).optional(),
});

export const publishAnnouncementSchema = z.object({
  channelType: z.enum(['GLOBAL', 'TEAM', 'LEAD', 'SHIFT', 'EVENT', 'EMERGENCY']),
  targetTeamId: z.string().uuid().optional(),
  targetShiftId: z.string().uuid().optional(),
  targetEventId: z.string().uuid().optional(),
  priority: z.enum(['NORMAL', 'HIGH', 'URGENT']).default('NORMAL'),
  requiresAcknowledgement: z.boolean().default(false),
  title: z.string().min(3).max(160),
  body: z.string().min(3).max(4000),
});

export const createIssueSchema = z.object({
  operationalAreaId: z.string().uuid().optional(),
  shiftId: z.string().uuid().optional(),
  severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']),
  title: z.string().min(3).max(160),
  description: z.string().min(3).max(2000),
});

export const updateIssueStatusSchema = z.object({
  status: z.enum(['ACKNOWLEDGED', 'ESCALATED', 'RESOLVED']),
});

export const createMeetingRequestSchema = z.object({
  targetCompanyId: z.string().uuid().optional(),
  targetLabel: z.string().min(2).max(160),
  startsAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }),
  location: z.string().max(160).optional(),
});

export const aiChatSchema = z.object({
  message: z.string().min(1).max(2000),
  conversationId: z.string().uuid().optional(),
  confirmed: z.boolean().default(false),
  pendingAction: z
    .object({
      tool: z.string(),
      endpoint: z.string(),
      method: z.enum(['POST', 'DELETE']),
      body: z.record(z.unknown()),
      idempotencyKey: z.string(),
    })
    .optional(),
});

export const createShiftSwapSchema = z.object({
  assignmentId: z.string().uuid(),
  targetUserId: z.string().uuid().optional(),
  reason: z.string().min(3).max(500),
});

export const reviewShiftSwapSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  targetUserId: z.string().uuid().optional(),
});

export const createDelegationSchema = z.object({
  granteeUserId: z.string().uuid(),
  roleCode: z.enum(['TEAM_LEAD', 'VOLUNTEER_LEAD']),
  teamId: z.string().uuid().optional(),
  operationalAreaId: z.string().uuid().optional(),
  reason: z.string().min(3).max(500),
  startsAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }),
});
