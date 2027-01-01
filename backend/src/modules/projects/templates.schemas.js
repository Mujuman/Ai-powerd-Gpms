import { z } from 'zod'

const uuid = z.string().uuid()

export const TEMPLATE_DOCUMENT_CATEGORIES = [
  'proposal',
  'research',
  'documentation',
  'final_report',
]

export const DOCUMENT_CATEGORIES = [
  'proposal',
  'research',
  'documentation',
  'progress',
  'implementation',
  'final_report',
  'advisor_document',
  'defense_correction',
]

export const templateQuerySchema = z.object({
  departmentId: uuid.optional(),
  category: z.enum(TEMPLATE_DOCUMENT_CATEGORIES).optional(),
}).strict()

export const uploadTemplateBodySchema = z.object({
  departmentId: uuid.optional(),
  documentCategory: z.enum(TEMPLATE_DOCUMENT_CATEGORIES),
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().max(2000).optional().default(''),
}).strict()

const headingRuleSchema = z.object({
  text: z.string().trim().min(1).max(300),
  level: z.number().int().min(1).max(6).optional().default(1),
  numbering: z.string().trim().max(40).nullable().optional(),
  required: z.boolean().optional().default(true),
  confidence: z.enum(['high', 'medium', 'low']).optional(),
  page: z.number().int().min(1).nullable().optional(),
}).passthrough()

const requiredElementSchema = z.object({
  key: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(120),
  required: z.boolean(),
  detected: z.boolean().optional(),
  present: z.boolean().optional(),
  page: z.number().int().min(1).nullable().optional(),
  confidence: z.enum(['high', 'medium', 'low']).optional(),
}).passthrough()

export const confirmProfileSchema = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  confirmedProfile: z.object({
    sourceFormat: z.enum(['pdf', 'docx']),
    documentCategory: z.string().max(64).optional(),
    extractionNotice: z.string().max(500).nullable().optional(),
    headings: z.array(headingRuleSchema).max(500),
    requiredElements: z.array(requiredElementSchema).min(1).max(50),
    limits: z.object({
      statedMinPages: z.number().int().min(1).max(2000).nullable().optional(),
      statedMaxPages: z.number().int().min(1).max(2000).nullable().optional(),
      statedMinWords: z.number().int().min(1).max(500000).nullable().optional(),
      statedMaxWords: z.number().int().min(1).max(500000).nullable().optional(),
      observedPages: z.number().int().min(0).nullable().optional(),
      observedWords: z.number().int().min(0).nullable().optional(),
    }).passthrough(),
    formattingRules: z.union([
      z.array(z.record(z.string(), z.unknown())),
      z.record(z.string(), z.unknown()),
    ]).default([]),
  }).passthrough(),
}).strict()
