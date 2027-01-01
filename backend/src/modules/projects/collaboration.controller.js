import { ZodError, z } from 'zod'
import { HttpError } from '../../utils/http-error.js'
import {
  aiJobsQuerySchema,
  compareDocumentsQuerySchema,
  correctionReviewSchema,
  feedbackItemAddressSchema,
  feedbackItemCreateSchema,
  feedbackItemResolveSchema,
  grammarCheckBodySchema,
  projectDocumentSchema,
  projectMessageSchema,
  templateCheckBodySchema,
  titleRecommendationSchema,
} from './collaboration.schemas.js'
import * as service from './collaboration.service.js'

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

export const collaborationController = {
  recommendTitles: async (request, response, next) => {
    try {
      const groupId = parse(uuid, request.params.groupId)
      const preferences = parse(titleRecommendationSchema, request.body)
      response.json({
        success: true,
        data: await service.recommendTitles(groupId, preferences, actor(request)),
      })
    } catch (error) { next(error) }
  },
  listMessages: async (request, response, next) => {
    try {
      const groupId = parse(uuid, request.params.groupId)
      response.json({ success: true, data: await service.listMessages(groupId, actor(request)) })
    } catch (error) { next(error) }
  },
  sendMessage: async (request, response, next) => {
    try {
      const groupId = parse(uuid, request.params.groupId)
      const { message } = parse(projectMessageSchema, request.body)
      response.status(201).json({
        success: true,
        data: await service.sendMessage(groupId, message, actor(request)),
      })
    } catch (error) { next(error) }
  },
  listDocuments: async (request, response, next) => {
    try {
      const groupId = parse(uuid, request.params.groupId)
      response.json({ success: true, data: await service.listDocuments(groupId, actor(request)) })
    } catch (error) { next(error) }
  },
  uploadDocument: async (request, response, next) => {
    try {
      const groupId = parse(uuid, request.params.groupId)
      const { documentType, documentCategory, templateId } = parse(projectDocumentSchema, request.body)
      if (!request.file) throw new HttpError(400, 'Select one PDF or DOCX document')
      response.status(201).json({
        success: true,
        data: await service.uploadDocument(groupId, documentType, request.file, actor(request), {
          documentCategory,
          templateId,
        }),
      })
    } catch (error) { next(error) }
  },
  downloadDocument: async (request, response, next) => {
    try {
      const documentId = parse(uuid, request.params.documentId)
      const document = await service.getDocumentForDownload(documentId, actor(request))
      response.download(document.filePath, document.fileName, (error) => {
        if (error) next(error)
      })
    } catch (error) { next(error) }
  },
  deleteDocument: async (request, response, next) => {
    try {
      const documentId = parse(uuid, request.params.documentId)
      response.json({
        success: true,
        data: await service.deleteStudentDocument(documentId, actor(request)),
      })
    } catch (error) { next(error) }
  },
  reviewCorrection: async (request, response, next) => {
    try {
      const documentId = parse(uuid, request.params.documentId)
      const { decision, note } = parse(correctionReviewSchema, request.body)
      response.json({
        success: true,
        data: await service.reviewCorrection(documentId, decision, note, actor(request)),
      })
    } catch (error) { next(error) }
  },
  runTemplateCheck: async (request, response, next) => {
    try {
      const documentId = parse(uuid, request.params.documentId)
      const { templateId, headingThreshold } = parse(templateCheckBodySchema, request.body ?? {})
      response.status(202).json({
        success: true,
        data: await service.runDocumentTemplateCheck(
          documentId,
          templateId ?? null,
          actor(request),
          headingThreshold,
        ),
      })
    } catch (error) { next(error) }
  },
  runGrammarCheck: async (request, response, next) => {
    try {
      const documentId = parse(uuid, request.params.documentId)
      const { language } = parse(grammarCheckBodySchema, request.body ?? {})
      response.status(202).json({
        success: true,
        data: await service.runDocumentGrammarCheck(documentId, language, actor(request)),
      })
    } catch (error) { next(error) }
  },
  summarizeDocument: async (request, response, next) => {
    try {
      const documentId = parse(uuid, request.params.documentId)
      response.status(202).json({
        success: true,
        data: await service.requestDocumentSummarization(documentId, actor(request)),
      })
    } catch (error) { next(error) }
  },
  startCompareDocuments: async (request, response, next) => {
    try {
      const groupId = parse(uuid, request.params.groupId)
      const { leftId, rightId } = parse(compareDocumentsQuerySchema, request.body ?? {})
      response.status(202).json({
        success: true,
        data: await service.startDocumentVersionComparison(groupId, leftId, rightId, actor(request)),
      })
    } catch (error) { next(error) }
  },
  retrySummarizeDocument: async (request, response, next) => {
    try {
      const documentId = parse(uuid, request.params.documentId)
      const jobId = parse(uuid, request.params.jobId)
      response.status(202).json({
        success: true,
        data: await service.retryDocumentSummarization(documentId, jobId, actor(request)),
      })
    } catch (error) { next(error) }
  },
  retryAiJob: async (request, response, next) => {
    try {
      const jobId = parse(uuid, request.params.jobId)
      response.status(202).json({
        success: true,
        data: await service.retryAiJob(jobId, actor(request)),
      })
    } catch (error) { next(error) }
  },
  listGroupAiJobs: async (request, response, next) => {
    try {
      const groupId = parse(uuid, request.params.groupId)
      const query = parse(aiJobsQuerySchema, request.query)
      response.json({
        success: true,
        data: await service.listGroupAiJobs(groupId, actor(request), query),
      })
    } catch (error) { next(error) }
  },
  compareDocuments: async (request, response, next) => {
    try {
      const groupId = parse(uuid, request.params.groupId)
      const { leftId, rightId } = parse(compareDocumentsQuerySchema, request.query)
      response.json({
        success: true,
        data: await service.compareGroupDocuments(groupId, leftId, rightId, actor(request)),
      })
    } catch (error) { next(error) }
  },
  listFeedback: async (request, response, next) => {
    try {
      const groupId = parse(uuid, request.params.groupId)
      response.json({
        success: true,
        data: await service.listFeedbackItems(groupId, actor(request)),
      })
    } catch (error) { next(error) }
  },
  createFeedback: async (request, response, next) => {
    try {
      const groupId = parse(uuid, request.params.groupId)
      const data = parse(feedbackItemCreateSchema, request.body)
      response.status(201).json({
        success: true,
        data: await service.createFeedbackItem(groupId, data, actor(request)),
      })
    } catch (error) { next(error) }
  },
  addressFeedback: async (request, response, next) => {
    try {
      const feedbackId = parse(uuid, request.params.feedbackId)
      const { studentResponse } = parse(feedbackItemAddressSchema, request.body)
      response.json({
        success: true,
        data: await service.addressFeedbackItem(feedbackId, studentResponse, actor(request)),
      })
    } catch (error) { next(error) }
  },
  resolveFeedback: async (request, response, next) => {
    try {
      const feedbackId = parse(uuid, request.params.feedbackId)
      const { decision, note } = parse(feedbackItemResolveSchema, request.body)
      response.json({
        success: true,
        data: await service.resolveFeedbackItem(feedbackId, decision, note, actor(request)),
      })
    } catch (error) { next(error) }
  },
}
