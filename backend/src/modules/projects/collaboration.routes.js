import { Router } from 'express'
import multer from 'multer'
import { HttpError } from '../../utils/http-error.js'
import { requireRoles } from '../../middleware/require-roles.js'
import { collaborationController } from './collaboration.controller.js'
import { templatesController } from './templates.controller.js'

const MAX_DOCUMENT_SIZE = 20 * 1024 * 1024
const allowedDocumentTypes = new Map([
  ['.pdf', new Set(['application/pdf'])],
  ['.docx', new Set(['application/vnd.openxmlformats-officedocument.wordprocessingml.document'])],
])

const allowedTemplateTypes = new Map([
  ['.pdf', new Set(['application/pdf'])],
  ['.docx', new Set([
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/octet-stream',
  ])],
  ['.doc', new Set(['application/msword', 'application/octet-stream'])],
])

const uploadDocument = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_DOCUMENT_SIZE, files: 1 },
  fileFilter(_request, file, callback) {
    const extension = file.originalname.slice(file.originalname.lastIndexOf('.')).toLocaleLowerCase()
    const mimes = allowedDocumentTypes.get(extension)
    if (!mimes || !mimes.has(file.mimetype)) {
      callback(new HttpError(400, 'Only PDF and DOCX documents are supported'))
      return
    }
    callback(null, true)
  },
}).single('document')

const uploadTemplate = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_DOCUMENT_SIZE, files: 1 },
  fileFilter(_request, file, callback) {
    const extension = file.originalname.slice(file.originalname.lastIndexOf('.')).toLocaleLowerCase()
    const mimes = allowedTemplateTypes.get(extension)
    if (!mimes || !mimes.has(file.mimetype)) {
      callback(new HttpError(400, 'Only PDF, DOCX, and DOC template files are supported'))
      return
    }
    callback(null, true)
  },
}).single('templateFile')

function makeUploadMiddleware(multerSingle, emptyLimitMessage) {
  return (request, response, next) => {
    multerSingle(request, response, (error) => {
      if (!error) {
        next()
        return
      }
      if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        next(new HttpError(413, emptyLimitMessage))
        return
      }
      if (error instanceof multer.MulterError) {
        next(new HttpError(400, error.message))
        return
      }
      next(error)
    })
  }
}

const handleDocumentUpload = makeUploadMiddleware(uploadDocument, 'Documents must be 20 MB or smaller')
const handleTemplateUpload = makeUploadMiddleware(uploadTemplate, 'Template files must be 20 MB or smaller')

export const collaborationRoutes = Router()

// Templates (management is Department Head only; active file download allowed for students & advisors)
collaborationRoutes.get(
  '/templates',
  requireRoles('department_head'),
  templatesController.list,
)
collaborationRoutes.get(
  '/templates/active',
  requireRoles('student', 'academic_advisor', 'department_head'),
  templatesController.listActive,
)
collaborationRoutes.post(
  '/templates/upload',
  requireRoles('department_head'),
  handleTemplateUpload,
  templatesController.upload,
)
collaborationRoutes.post(
  '/templates/:templateId/confirm',
  requireRoles('department_head'),
  templatesController.confirmProfile,
)
collaborationRoutes.post(
  '/templates/:templateId/activate',
  requireRoles('department_head'),
  templatesController.activate,
)
collaborationRoutes.get(
  '/templates/:templateId/download',
  requireRoles('department_head', 'student', 'academic_advisor'),
  templatesController.download,
)
collaborationRoutes.delete(
  '/templates/:templateId',
  requireRoles('department_head'),
  templatesController.remove,
)

// Titles & Messages
collaborationRoutes.post(
  '/mine/:groupId/title-recommendations',
  requireRoles('student'),
  collaborationController.recommendTitles,
)
collaborationRoutes.get(
  '/groups/:groupId/messages',
  requireRoles('student', 'academic_advisor'),
  collaborationController.listMessages,
)
collaborationRoutes.post(
  '/groups/:groupId/messages',
  requireRoles('student', 'academic_advisor'),
  collaborationController.sendMessage,
)

// Documents & Advisor-only background AI tools
collaborationRoutes.get(
  '/groups/:groupId/documents',
  requireRoles('student', 'academic_advisor', 'examiner', 'department_head'),
  collaborationController.listDocuments,
)
collaborationRoutes.post(
  '/groups/:groupId/documents',
  requireRoles('student'),
  handleDocumentUpload,
  collaborationController.uploadDocument,
)
collaborationRoutes.get(
  '/documents/:documentId/download',
  requireRoles('student', 'academic_advisor', 'examiner', 'department_head'),
  collaborationController.downloadDocument,
)
collaborationRoutes.delete(
  '/documents/:documentId',
  requireRoles('student'),
  collaborationController.deleteDocument,
)
collaborationRoutes.patch(
  '/documents/:documentId/review',
  requireRoles('examiner'),
  collaborationController.reviewCorrection,
)
collaborationRoutes.post(
  '/documents/:documentId/template-check',
  requireRoles('academic_advisor'),
  collaborationController.runTemplateCheck,
)
collaborationRoutes.post(
  '/documents/:documentId/grammar-check',
  requireRoles('academic_advisor'),
  collaborationController.runGrammarCheck,
)
collaborationRoutes.post(
  '/documents/:documentId/summarize',
  requireRoles('academic_advisor'),
  collaborationController.summarizeDocument,
)
collaborationRoutes.post(
  '/groups/:groupId/documents/compare',
  requireRoles('academic_advisor'),
  collaborationController.startCompareDocuments,
)
collaborationRoutes.get(
  '/groups/:groupId/documents/compare',
  requireRoles('academic_advisor'),
  collaborationController.compareDocuments,
)
collaborationRoutes.post(
  '/documents/:documentId/summarize/:jobId/retry',
  requireRoles('academic_advisor'),
  collaborationController.retrySummarizeDocument,
)
collaborationRoutes.post(
  '/ai-jobs/:jobId/retry',
  requireRoles('academic_advisor'),
  collaborationController.retryAiJob,
)
collaborationRoutes.get(
  '/groups/:groupId/ai-jobs',
  requireRoles('academic_advisor', 'department_head'),
  collaborationController.listGroupAiJobs,
)

// Structured advisor feedback items (open -> addressed -> accepted)
collaborationRoutes.get(
  '/groups/:groupId/feedback',
  requireRoles('student', 'academic_advisor', 'department_head'),
  collaborationController.listFeedback,
)
collaborationRoutes.post(
  '/groups/:groupId/feedback',
  requireRoles('academic_advisor'),
  collaborationController.createFeedback,
)
collaborationRoutes.patch(
  '/feedback/:feedbackId/address',
  requireRoles('student'),
  collaborationController.addressFeedback,
)
collaborationRoutes.patch(
  '/feedback/:feedbackId/resolve',
  requireRoles('academic_advisor'),
  collaborationController.resolveFeedback,
)
