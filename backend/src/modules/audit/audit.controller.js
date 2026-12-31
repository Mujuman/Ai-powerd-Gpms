import { ZodError, z } from 'zod'
import { pool } from '../../database/pool.js'
import { HttpError } from '../../utils/http-error.js'
import { listAuditActions, listAuditLogs } from './audit.repository.js'

const auditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  action: z.string().trim().max(80).optional(),
  targetType: z.string().trim().max(80).optional(),
  userId: z.string().uuid().optional(),
  search: z.string().trim().max(120).optional(),
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
}).strict()

function parse(schema, value) {
  try {
    return schema.parse(value)
  } catch (error) {
    if (error instanceof ZodError) {
      throw new HttpError(400, 'Invalid audit query parameters', error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      })))
    }
    throw error
  }
}

export const auditController = {
  listLogs: async (request, response, next) => {
    try {
      const filters = parse(auditQuerySchema, request.query)
      response.json({ success: true, data: await listAuditLogs(pool, filters) })
    } catch (error) { next(error) }
  },
  listActions: async (_request, response, next) => {
    try {
      response.json({ success: true, data: await listAuditActions(pool) })
    } catch (error) { next(error) }
  },
}
