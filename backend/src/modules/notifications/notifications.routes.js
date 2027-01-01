import { Router } from 'express'
import { requireAuth } from '../../middleware/require-auth.js'
import { notificationsController } from './notifications.controller.js'

export const notificationsRoutes = Router()
notificationsRoutes.use(requireAuth)

notificationsRoutes.get('/', notificationsController.listMine)
notificationsRoutes.patch('/:notificationId/read', notificationsController.markRead)
notificationsRoutes.post('/read-all', notificationsController.markAllRead)
notificationsRoutes.delete('/', notificationsController.clearAll)
notificationsRoutes.delete('/:notificationId', notificationsController.remove)
