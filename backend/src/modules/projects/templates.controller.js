import { ZodError, z } from 'zod'
import { HttpError } from '../../utils/http-error.js'
import { createTemplateSchema, templateQuerySchema, updateTemplateSchema } from './templates.schemas.js'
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

export const templatesController = {
  list: async (request, response, next) => {
    try {
      const query = parse(templateQuerySchema, request.query)
      response.json({ success: true, data: await service.listTemplates(query, actor(request)) })
    } catch (error) { next(error) }
  },
  create: async (request, response, next) => {
    try {
      const data = parse(createTemplateSchema, request.body)
      response.status(201).json({ success: true, data: await service.createTemplate(data, actor(request)) })
    } catch (error) { next(error) }
  },
  update: async (request, response, next) => {
    try {
      const templateId = parse(uuid, request.params.templateId)
      const changes = parse(updateTemplateSchema, request.body)
      response.json({ success: true, data: await service.updateTemplate(templateId, changes, actor(request)) })
    } catch (error) { next(error) }
  },
  remove: async (request, response, next) => {
    try {
      const templateId = parse(uuid, request.params.templateId)
      response.json({ success: true, data: await service.deleteTemplate(templateId, actor(request)) })
    } catch (error) { next(error) }
  },
}
