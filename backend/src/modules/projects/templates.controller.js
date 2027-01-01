import { ZodError, z } from 'zod'
import { HttpError } from '../../utils/http-error.js'
import {
  confirmProfileSchema,
  templateQuerySchema,
  uploadTemplateBodySchema,
} from './templates.schemas.js'
import * as service from './templates.service.js'

const uuid = z.string().uuid()

function parse(schema, value) {
  try {
    return schema.parse(value)
  } catch (error) {
    if (error instanceof ZodError) {
      throw new HttpError(400, 'Validation failed', error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })))
    }
    throw error
  }
}

function actor(request) {
  return { ...request.user, remoteAddress: request.ip }
}

function contentDispositionAttachment(filename) {
  const safeAscii = String(filename || 'template').replace(/[^a-zA-Z0-9._-]+/g, '_')
  const encoded = encodeURIComponent(filename || 'template')
  return `attachment; filename="${safeAscii}"; filename*=UTF-8''${encoded}`
}

export const templatesController = {
  list: async (request, response, next) => {
    try {
      const query = parse(templateQuerySchema, request.query)
      response.json({ success: true, data: await service.listTemplates(query, actor(request)) })
    } catch (error) { next(error) }
  },
  listActive: async (request, response, next) => {
    try {
      const query = parse(templateQuerySchema, request.query)
      response.json({ success: true, data: await service.listActiveTemplateFiles(query, actor(request)) })
    } catch (error) { next(error) }
  },
  upload: async (request, response, next) => {
    try {
      const body = parse(uploadTemplateBodySchema, request.body)
      response.status(201).json({
        success: true,
        data: await service.uploadTemplate(body, request.file, actor(request)),
      })
    } catch (error) { next(error) }
  },
  confirmProfile: async (request, response, next) => {
    try {
      const templateId = parse(uuid, request.params.templateId)
      const payload = parse(confirmProfileSchema, request.body)
      response.json({
        success: true,
        data: await service.confirmTemplateProfile(templateId, payload, actor(request)),
      })
    } catch (error) { next(error) }
  },
  activate: async (request, response, next) => {
    try {
      const templateId = parse(uuid, request.params.templateId)
      response.json({
        success: true,
        data: await service.activateTemplate(templateId, actor(request)),
      })
    } catch (error) { next(error) }
  },
  download: async (request, response, next) => {
    try {
      const templateId = parse(uuid, request.params.templateId)
      const file = await service.downloadTemplateFile(templateId, actor(request))
      response.setHeader('Content-Type', file.mimeType)
      response.setHeader('Content-Disposition', contentDispositionAttachment(file.filename))
      response.send(file.buffer)
    } catch (error) { next(error) }
  },
  remove: async (request, response, next) => {
    try {
      const templateId = parse(uuid, request.params.templateId)
      response.json({ success: true, data: await service.deleteTemplate(templateId, actor(request)) })
    } catch (error) { next(error) }
  },
}
