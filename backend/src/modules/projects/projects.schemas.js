import { z } from 'zod'

const uuid = z.string().uuid()

export const departmentQuerySchema = z.object({
  departmentId: uuid.optional(),
}).strict()

export const staffQuerySchema = departmentQuerySchema.extend({
  role: z.enum(['academic_advisor', 'examiner']).optional(),
}).strict()

export const submissionQuerySchema = departmentQuerySchema.extend({
  status: z.enum(['submitted', 'approved', 'rejected', 'withdrawn']).optional(),
}).strict()

export const studentSubmissionSchema = z.object({
  title: z.string().trim().min(8).max(240),
  description: z.string().trim().min(30).max(10000),
}).strict()

export const reviewSubmissionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(4000).optional().default(''),
}).strict().refine((value) => value.decision !== 'rejected' || value.note.length > 0, {
  path: ['note'],
  message: 'A rejection reason is required',
})

const staffFields = {
  departmentId: uuid.optional(),
  fullName: z.string().trim().min(1).max(160),
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(12).refine(
    (value) => Buffer.byteLength(value, 'utf8') <= 72,
    'Password must be at most 72 UTF-8 bytes',
  ),
  role: z.enum(['academic_advisor', 'examiner']),
  specialization: z.string().trim().max(160).optional().default(''),
  interests: z.string().trim().min(1, 'Interests are required').max(2000),
}

export const createStaffSchema = z.object(staffFields).strict()

export const updateStaffSchema = z.object({
  fullName: z.string().trim().min(1).max(160).optional(),
  isActive: z.boolean().optional(),
  specialization: z.string().trim().max(160).nullable().optional(),
  interests: z.string().trim().min(1, 'Interests are required').max(2000).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required')

export const updateAdvisorWorkloadSchema = z.object({
  maxGroups: z.number().int().min(1).max(50),
}).strict()

export const assignAdvisorSchema = z.object({
  departmentId: uuid.optional(),
  advisorUserId: uuid,
  assignmentMethod: z.enum(['manual', 'ai']).optional().default('manual'),
}).strict()

export const rejectRecommendationSchema = z.object({
  departmentId: uuid.optional(),
  recommendedUserIds: z.array(uuid).min(1).max(20).optional(),
  reason: z.string().trim().max(1000).optional().default(''),
}).strict()

export const respondAdvisorAssignmentSchema = z.object({
  decision: z.enum(['accepted', 'rejected']),
  note: z.string().trim().max(2000).optional().default(''),
}).strict().refine((value) => value.decision !== 'rejected' || value.note.length > 0, {
  path: ['note'],
  message: 'Provide a reason when declining an advisor assignment',
})

export const createDefenseSchema = z.object({
  departmentId: uuid.optional(),
  groupId: uuid,
  defenseType: z.enum(['proposal', 'progress', 'final']).default('proposal'),
  scheduledAt: z.string().datetime({ offset: true }),
  venue: z.string().trim().min(1).max(160),
  chairpersonName: z.string().trim().max(160).optional().default(''),
  notes: z.string().trim().max(4000).optional().default(''),
}).strict()

export const updateDefenseSchema = z.object({
  scheduledAt: z.string().datetime({ offset: true }).optional(),
  venue: z.string().trim().min(1).max(160).optional(),
  chairpersonName: z.string().trim().max(160).nullable().optional(),
  notes: z.string().trim().max(4000).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required')

export const assignExaminersSchema = z.object({
  departmentId: uuid.optional(),
  examinerUserIds: z.array(uuid).min(1).max(20),
  assignmentMethod: z.enum(['manual', 'ai']).optional().default('manual'),
}).strict().refine(
  (value) => new Set(value.examinerUserIds).size === value.examinerUserIds.length,
  { path: ['examinerUserIds'], message: 'Examiner IDs must be unique' },
)

export const submitAssessmentSchema = z.object({
  outcome: z.enum(['pass', 'revision_required', 'fail']),
  comments: z.string().trim().min(5).max(10000),
  studentGrades: z.array(z.object({
    studentUserId: uuid,
    grade: z.number().min(0).max(100),
  }).strict()).max(100).optional(),
}).strict()
  .refine((value) => !value.studentGrades
    || new Set(value.studentGrades.map(({ studentUserId }) => studentUserId)).size === value.studentGrades.length, {
    path: ['studentGrades'],
    message: 'A student may only receive one grade per assessment',
  })

export const saveAdvisorMarksSchema = z.object({
  studentMarks: z.array(z.object({
    studentUserId: uuid,
    mark: z.number().min(0).max(100).nullable(),
  }).strict()).min(1).max(100),
}).strict().refine(
  (value) => new Set(value.studentMarks.map(({ studentUserId }) => studentUserId)).size
    === value.studentMarks.length,
  { path: ['studentMarks'], message: 'A student may only have one advisor mark' },
)

export const assignChairpersonSchema = z.object({
  examinerUserId: uuid,
}).strict()

export const approveResultsSchema = z.object({
  departmentId: uuid.optional(),
  groupId: uuid.optional(),
  studentUserId: uuid.optional(),
  approveAllReady: z.boolean().optional().default(false),
}).strict().refine(
  (value) => value.approveAllReady || (Boolean(value.groupId) && Boolean(value.studentUserId)),
  { message: 'Specify a student and group, or set approveAllReady to true' },
)

export const overrideResultSchema = z.object({
  departmentId: uuid.optional(),
  advisorMark: z.number().min(0).max(100).nullable().optional(),
  examiner1Mark: z.number().min(0).max(100).nullable().optional(),
  examiner2Mark: z.number().min(0).max(100).nullable().optional(),
  reason: z.string().trim().min(5, 'A reason is required to modify an approved or locked result').max(2000),
}).strict()
