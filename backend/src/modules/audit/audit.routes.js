import { Router } from 'express'
import { requireAuth } from '../../middleware/require-auth.js'
import { requireRoles } from '../../middleware/require-roles.js'
import { auditController } from './audit.controller.js'

export const auditRoutes = Router()
auditRoutes.use(requireAuth, requireRoles('system_administrator'))

auditRoutes.get('/', auditController.listLogs)
auditRoutes.get('/actions', auditController.listActions)
