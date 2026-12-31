import cors from 'cors'
import express from 'express'
import { rateLimit } from 'express-rate-limit'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import { config, isAllowedFrontendOrigin } from './config/env.js'
import { pool } from './database/pool.js'
import { apiErrorHandler } from './utils/api-error-handler.js'
import { authRoutes } from './modules/auth/auth.routes.js'
import { usersRoutes } from './modules/users/users.routes.js'
import { departmentsRoutes } from './modules/departments/departments.routes.js'
import { rolesRoutes } from './modules/roles/roles.routes.js'
import { academicsRoutes } from './modules/academics/academics.routes.js'
import { studentsRoutes } from './modules/students/students.routes.js'
import { projectsRoutes } from './modules/projects/projects.routes.js'
import { notificationsRoutes } from './modules/notifications/notifications.routes.js'
import { auditRoutes } from './modules/audit/audit.routes.js'

export const app = express()

app.disable('x-powered-by')
app.use(helmet())
app.use(cors({
  origin(origin, callback) {
    if (isAllowedFrontendOrigin(origin, config.frontendOrigins, config.nodeEnv)) {
      callback(null, true)
      return
    }
    callback(Object.assign(new Error('Origin is not allowed by CORS'), { status: 403 }))
  },
  credentials: true,
}))
app.use(express.json({ limit: '1mb' }))
app.use(cookieParser())
app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  skip: () => config.nodeEnv === 'development',
}))

app.get('/health', (_request, response) => {
  response.json({ status: 'ok', service: 'backend' })
})

app.get('/api/health', (_request, response) => {
  response.json({ status: 'ok', service: 'backend' })
})

app.get('/ready', async (_request, response, next) => {
  try {
    await pool.query('SELECT 1')
    response.json({ status: 'ready', checks: { database: 'ok' } })
  } catch (error) {
    next(error)
  }
})

app.use('/api/auth', authRoutes)
app.use('/api/users', usersRoutes)
app.use('/api/departments', departmentsRoutes)
app.use('/api/roles', rolesRoutes)
app.use('/api/academics', academicsRoutes)
app.use('/api/students', studentsRoutes)
app.use('/api/projects', projectsRoutes)
app.use('/api/notifications', notificationsRoutes)
app.use('/api/audit-logs', auditRoutes)

app.use(apiErrorHandler)
