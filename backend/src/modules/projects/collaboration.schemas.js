import { z } from 'zod'
import { DOCUMENT_CATEGORIES } from './templates.schemas.js'

const uuid = z.string().uuid()

export const titleRecommendationSchema = z.object({
  projectIdea: z.string().trim().min(2).max(1000),
  problemStatement: z.string().trim().min(2).max(3000),
  generalObjective: z.string().trim().min(2).max(1000),
  specificObjectives: z.string().trim().min(2).max(3000),
  projectDescription: z.string().trim().min(2).max(5000),
  technologies: z.string().trim().min(2).max(1000),
  domain: z.string().trim().min(2).max(1000),
}).strict()

export const projectMessageSchema = z.object({
  message: z.string().trim().min(1).max(5000),
}).strict()

export const projectDocumentSchema = z.object({
  documentType: z.enum(['advisor_document', 'defense_correction']),
  documentCategory: z.enum(DOCUMENT_CATEGORIES).optional(),
  templateId: uuid.optional(),
}).strict()

export const correctionReviewSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(4000).optional().default(''),
}).strict().refine((value) => value.decision !== 'rejected' || value.note.length > 0, {
  path: ['note'],
  message: 'A reason is required when requesting another correction',
})

export const compareDocumentsQuerySchema = z.object({
  leftId: uuid,
  rightId: uuid,
}).strict().refine((value) => value.leftId !== value.rightId, {
  path: ['rightId'],
  message: 'Select two different document versions to compare',
})

export const aiJobsQuerySchema = z.object({
  jobType: z.enum(['template_check', 'grammar_check', 'summarize', 'version_compare']).optional(),
}).strict()

export const templateCheckBodySchema = z.object({
  templateId: uuid.optional(),
  headingThreshold: z.number().min(0.2).max(0.95).optional(),
}).strict()

export const grammarCheckBodySchema = z.object({
  language: z.string().trim().min(2).max(16).optional().default('en-US'),
}).strict()

export const feedbackItemCreateSchema = z.object({
  title: z.string().trim().min(3).max(200),
  details: z.string().trim().min(5).max(5000),
  documentId: uuid.optional(),
}).strict()

export const feedbackItemAddressSchema = z.object({
  studentResponse: z.string().trim().min(2).max(4000),
}).strict()

export const feedbackItemResolveSchema = z.object({
  decision: z.enum(['accepted', 'open']),
  note: z.string().trim().max(4000).optional().default(''),
}).strict()
