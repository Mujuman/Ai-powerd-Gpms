import { z } from 'zod'

const uuid = z.string().uuid()

export const DOCUMENT_CATEGORIES = [
  'proposal',
  'research',
  'progress',
  'implementation',
  'final_report',
  'advisor_document',
  'defense_correction',
]

export const templateQuerySchema = z.object({
  departmentId: uuid.optional(),
  category: z.enum(DOCUMENT_CATEGORIES).optional(),
}).strict()

export const createTemplateSchema = z.object({
  departmentId: uuid.optional(),
  documentCategory: z.enum(DOCUMENT_CATEGORIES),
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().max(2000).optional().default(''),
  requiredSections: z.array(z.string().trim().min(1).max(100)).min(1).max(30),
  minWordCount: z.number().int().min(0).max(500000).optional().default(0),
  maxWordCount: z.number().int().min(1).max(500000).nullable().optional().default(null),
  allowedExtensions: z.array(z.enum(['pdf', 'docx'])).min(1).max(2).optional().default(['pdf', 'docx']),
  requireHeadings: z.boolean().optional().default(true),
}).strict().refine(
  (value) => value.maxWordCount == null || value.maxWordCount >= value.minWordCount,
  { path: ['maxWordCount'], message: 'Maximum word count must be greater than or equal to minimum word count' },
)

export const updateTemplateSchema = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  requiredSections: z.array(z.string().trim().min(1).max(100)).min(1).max(30).optional(),
  minWordCount: z.number().int().min(0).max(500000).optional(),
  maxWordCount: z.number().int().min(1).max(500000).nullable().optional(),
  allowedExtensions: z.array(z.enum(['pdf', 'docx'])).min(1).max(2).optional(),
  requireHeadings: z.boolean().optional(),
  isActive: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one field is required')
