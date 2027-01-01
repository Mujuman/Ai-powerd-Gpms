import { ZodError, z } from 'zod'
import { HttpError } from '../../utils/http-error.js'
import * as service from './notifications.service.js'

const uuid = z.string().uuid()
const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  unreadOnly: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
}).strict()

function parse(schema, value) {
  try {
    return schema.parse(value)
  } catch (error) {
    if (error instanceof ZodError) {
      throw new HttpError(400, 'Validation failed', error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      })))
    }
    throw error
  }
}

export const notificationsController = {
  listMine: async (request, response, next) => {
    try {
      const query = parse(listQuerySchema, request.query)
      response.json({ success: true, data: await service.listMyNotifications(request.user.id, query) })
    } catch (error) { next(error) }
  },
  markRead: async (request, response, next) => {
    try {
      const id = parse(uuid, request.params.notificationId)
      response.json({ success: true, data: await service.markAsRead(id, request.user.id) })
    } catch (error) { next(error) }
  },
  markAllRead: async (request, response, next) => {
    try {
      response.json({ success: true, data: await service.markAllAsRead(request.user.id) })
    } catch (error) { next(error) }
  },
  remove: async (request, response, next) => {
    try {
      const id = parse(uuid, request.params.notificationId)
      response.json({ success: true, data: await service.deleteNotification(id, request.user.id) })
    } catch (error) { next(error) }
  },
  clearAll: async (request, response, next) => {
    try {
      response.json({ success: true, data: await service.clearAllNotifications(request.user.id) })
    } catch (error) { next(error) }
  },
}
