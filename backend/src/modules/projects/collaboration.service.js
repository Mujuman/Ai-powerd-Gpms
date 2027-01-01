import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { HttpError } from '../../utils/http-error.js'
import { withTransaction } from '../../database/transaction.js'
import { pool } from '../../database/pool.js'
import { recordAudit } from '../audit/audit.repository.js'
import { notifyGroupStudents, notifyUsers } from '../notifications/notifications.service.js'
import {
  analyzeSimilarity,
  generateProjectTitles,
  getAiJobStatus,
  localTfidfSimilarity,
  startGrammarCheckJob,
  startSummarizeJob,
  startTemplateCheckJob,
  startVersionCompareJob,
} from './ai-client.js'
import {
  compareDocumentTexts,
  extractDocumentContent,
} from './document-inspector.js'
import * as repository from './collaboration.repository.js'
import * as templatesRepository from './templates.repository.js'

const DOCUMENT_ROOT = path.resolve(
  process.env.PROJECT_DOCUMENT_ROOT
    ?? path.resolve(import.meta.dirname, '../../../storage/project-documents'),
)

export async function removeUploadedStudentDocuments(storageKeys) {
  for (const storageKey of storageKeys) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(storageKey)) {
      throw new Error('Student document has an invalid storage key')
    }
    try {
      await unlink(path.resolve(DOCUMENT_ROOT, storageKey))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
}

const ALLOWED_DOCUMENT_TYPES = new Map([
  ['application/pdf', { extension: '.pdf', signature: Buffer.from('%PDF-') }],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', {
    extension: '.docx',
    signature: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  }],
])

function normalizedTitle(title) {
  return title.normalize('NFKD').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function safeOriginalFilename(filename) {
  const leafName = path.basename(String(filename).replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
  return leafName.slice(0, 255) || 'project-document'
}

function resolveDocumentPath(storageKey) {
  const storedPath = path.resolve(DOCUMENT_ROOT, storageKey)
  const relativePath = path.relative(DOCUMENT_ROOT, storedPath)
  if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    throw new HttpError(404, 'Project document not found')
  }
  return storedPath
}

async function authorizeGroup(groupId, actor, connection = pool) {
  const group = await repository.findActiveGroup(connection, groupId)
  if (!group) throw new HttpError(404, 'Active project group not found')
  if (actor.role === 'student') {
    if (!await repository.isActiveStudentMember(connection, groupId, actor.id)) {
      throw new HttpError(404, 'Active project group not found')
    }
    return group
  }
  if (actor.role === 'academic_advisor') {
    if (!await repository.isAssignedAdvisor(connection, groupId, actor.id)) {
      throw new HttpError(404, 'Assigned project group not found')
    }
    return group
  }
  if (actor.role === 'examiner') {
    if (!await repository.isAssignedExaminer(connection, groupId, actor.id)) {
      throw new HttpError(404, 'Assigned defense group not found')
    }
    return group
  }
  if (actor.role === 'department_head') {
    const depts = Array.isArray(actor.departments) ? actor.departments : []
    if (!depts.some((d) => d.id === group.departmentId)) {
      throw new HttpError(403, 'You may only view project groups in your assigned departments')
    }
    return group
  }
  throw new HttpError(403, 'Student or assigned advisor access is required')
}

function assertDocument(file) {
  if (!file?.buffer) throw new HttpError(400, 'Choose a PDF or DOCX document to upload')
  const documentInfo = ALLOWED_DOCUMENT_TYPES.get(file.mimetype)
  const extension = path.extname(file.originalname).toLocaleLowerCase()
  if (!documentInfo || extension !== documentInfo.extension) {
    throw new HttpError(400, 'Only PDF and DOCX documents are supported')
  }
  if (!file.buffer.subarray(0, documentInfo.signature.length).equals(documentInfo.signature)) {
    throw new HttpError(400, 'The uploaded file content does not match its file type')
  }
}

export async function recommendTitles(groupId, preferences, actor) {
  if (actor.role !== 'student') throw new HttpError(403, 'Student access is required')
  const group = await authorizeGroup(groupId, actor)
  const comparisonTitles = await repository.listTitlesForComparison(pool, group.departmentId, groupId)
  const generated = await generateProjectTitles(preferences)
  const existingTitles = new Set(comparisonTitles.map(({ title }) => normalizedTitle(title)))
  const seenDrafts = new Set()
  const uniqueDrafts = []
  for (const title of generated.suggestions) {
    const normalized = normalizedTitle(title)
    if (seenDrafts.has(normalized) || existingTitles.has(normalized)) continue
    seenDrafts.add(normalized)
    uniqueDrafts.push({ id: `suggestion-${uniqueDrafts.length}`, title })
  }

  if (!uniqueDrafts.length) {
    return {
      generationMethod: generated.modelName,
      similarityModel: null,
      notice: 'All generated titles matched existing approved projects or reference submissions and were removed. Revise your project details and try again.',
      suggestions: [],
    }
  }

  const items = [
    {
      id: 'project-details',
      text: [
        preferences.projectIdea,
        preferences.problemStatement,
        preferences.generalObjective,
        preferences.specificObjectives,
        preferences.projectDescription,
        preferences.technologies,
        preferences.domain,
      ].filter(Boolean).join('\n').slice(0, 10000),
    },
    ...uniqueDrafts.map(({ id, title }) => ({ id, text: title })),
    ...comparisonTitles.map(({ id, title }) => ({ id: `approved-${id}`, text: title })),
  ]
  const pairs = uniqueDrafts.map(({ id }) => ({ leftId: 'project-details', rightId: id }))
  for (const draft of uniqueDrafts) {
    for (const approved of comparisonTitles) {
      pairs.push({ leftId: draft.id, rightId: `approved-${approved.id}` })
    }
  }
  const analysis = await analyzeSimilarity(items, pairs)
  const scores = new Map(analysis.scores.map((entry) => [
    `${entry.leftId}|${entry.rightId}`,
    entry.score,
  ]))
  const suggestions = uniqueDrafts.map(({ id, title }) => {
    const similarScores = comparisonTitles.map((approved) =>
      scores.get(`${id}|approved-${approved.id}`) ?? 0)
    return {
      title,
      relevanceScore: scores.get(`project-details|${id}`) ?? 0,
      closestApprovedTitleSimilarity: similarScores.length ? Math.max(...similarScores) : null,
    }
  }).sort((left, right) => right.relevanceScore - left.relevanceScore)

  return {
    generationMethod: generated.modelName,
    similarityModel: analysis.modelName,
    notice: 'These titles were generated locally from your project information and compared with approved projects and reference submissions. Similarity scores are advisory, not a plagiarism decision.',
    suggestions,
  }
}

export async function listMessages(groupId, actor) {
  await authorizeGroup(groupId, actor)
  return repository.listMessages(pool, groupId)
}

export async function sendMessage(groupId, body, actor) {
  await withTransaction(pool, async (connection) => {
    await authorizeGroup(groupId, actor, connection)
    const advisorUserId = await repository.getActiveAdvisorId(connection, groupId)
    if (actor.role === 'student' && !advisorUserId) {
      throw new HttpError(409, 'A Department Head must assign an advisor before you can message one')
    }
    const message = {
      id: randomUUID(),
      groupId,
      senderUserId: actor.id,
      body,
    }
    await repository.createMessage(connection, message)
    if (actor.role === 'student' && advisorUserId) {
      await notifyUsers(connection, [advisorUserId], {
        category: 'message',
        title: 'New student message',
        message: `${actor.fullName} sent a message in project chat.`,
        link: '/advisor/chat',
      })
    } else if (actor.role === 'academic_advisor') {
      await notifyGroupStudents(connection, groupId, {
        category: 'message',
        title: 'New advisor message',
        message: `${actor.fullName} sent a message in advisor chat.`,
        link: '/student/project/advisor-chat',
      }, actor.id)
    }
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_message.send',
      targetType: 'student_group',
      targetId: groupId,
      remoteAddress: actor.remoteAddress,
      metadata: { messageId: message.id },
    })
  })
  return repository.listMessages(pool, groupId)
}

function sanitizeDocumentForRole(row, role) {
  if (role === 'student' || role === 'examiner') {
    const {
      templateId,
      templateCheckStatus,
      templateReport,
      grammarReport,
      ...safe
    } = row
    return safe
  }
  if (role === 'department_head') {
    const { grammarReport, ...safe } = row
    return safe
  }
  return row
}

export async function listDocuments(groupId, actor) {
  await authorizeGroup(groupId, actor)
  const rows = await repository.listDocuments(pool, groupId)
  return rows.map((row) => sanitizeDocumentForRole(row, actor.role))
}

export async function uploadDocument(groupId, documentType, file, actor, options = {}) {
  if (actor.role !== 'student') throw new HttpError(403, 'Only students may upload project documents')
  assertDocument(file)
  const originalFilename = safeOriginalFilename(file.originalname)
  const documentCategory = options.documentCategory
    ?? (documentType === 'defense_correction' ? 'defense_correction' : 'advisor_document')

  await authorizeGroup(groupId, actor)
  if (documentType === 'defense_correction'
    && !await repository.hasRevisionRequiredAssessment(pool, groupId)) {
    throw new HttpError(409, 'Defense corrections can be uploaded after an examiner requests revisions')
  }

  const document = {
    id: randomUUID(),
    groupId,
    documentType,
    documentCategory,
    version: 1,
    templateId: null,
    templateCheckStatus: 'not_checked',
    templateReport: null,
    wordCount: null,
    originalFilename,
    mimeType: file.mimetype,
    sizeBytes: file.size,
    storageKey: randomUUID(),
    uploadedBy: actor.id,
    reviewStatus: documentType === 'defense_correction' ? 'pending' : null,
  }
  const storedPath = path.resolve(DOCUMENT_ROOT, document.storageKey)

  await mkdir(DOCUMENT_ROOT, { recursive: true, mode: 0o700 })
  const fileHandle = await open(storedPath, 'wx', 0o600)
  let writeError = null
  let closeError = null
  try {
    await fileHandle.writeFile(file.buffer)
  } catch (error) {
    writeError = error
  }
  try {
    await fileHandle.close()
  } catch (error) {
    closeError = error
  }
  if (writeError || closeError) {
    try {
      await unlink(storedPath)
    } catch (cleanupError) {
      if (cleanupError.code !== 'ENOENT') {
        throw new AggregateError(
          [writeError, closeError, cleanupError].filter(Boolean),
          'Could not save or clean up the project document',
        )
      }
    }
    if (writeError && closeError) {
      throw new AggregateError([writeError, closeError], 'Could not write or close the project document')
    }
    throw writeError ?? closeError
  }

  try {
    await withTransaction(pool, async (connection) => {
      await authorizeGroup(groupId, actor, connection)
      if (documentType === 'defense_correction'
        && !await repository.hasRevisionRequiredAssessment(connection, groupId)) {
        throw new HttpError(409, 'Defense corrections can be uploaded after an examiner requests revisions')
      }
      document.version = await repository.nextDocumentVersion(connection, groupId, documentCategory)
      await repository.createDocument(connection, document)

      const advisorUserId = await repository.getActiveAdvisorId(connection, groupId)
      if (advisorUserId) {
        await notifyUsers(connection, [advisorUserId], {
          category: 'document',
          title: 'New project document uploaded',
          message: `${actor.fullName} uploaded "${originalFilename}" (${documentCategory}, v${document.version}).`,
          link: '/advisor/documents',
        })
      }

      await recordAudit(connection, {
        userId: actor.id,
        action: 'project_document.upload',
        targetType: 'project_document',
        targetId: document.id,
        remoteAddress: actor.remoteAddress,
        metadata: {
          groupId,
          documentType,
          documentCategory,
          version: document.version,
          sizeBytes: file.size,
        },
      })
    })
  } catch (error) {
    try {
      await unlink(storedPath)
    } catch (cleanupError) {
      if (cleanupError.code !== 'ENOENT') {
        throw new AggregateError([error, cleanupError], 'Project document was not recorded and cleanup failed')
      }
    }
    throw error
  }

  const saved = await repository.findDocument(pool, document.id)
  return {
    id: saved.id,
    documentType: saved.documentType,
    documentCategory: saved.documentCategory,
    version: saved.version,
    fileName: saved.fileName,
    mimeType: saved.mimeType,
    sizeBytes: saved.sizeBytes,
    uploadedAt: saved.uploadedAt,
    reviewStatus: saved.reviewStatus,
  }
}

async function resolveConfirmedTemplateForDocument(doc, group, requestedTemplateId) {
  let template = null
  if (requestedTemplateId) {
    template = await templatesRepository.findTemplateById(pool, requestedTemplateId)
    if (!template || template.departmentId !== group.departmentId) {
      throw new HttpError(404, 'Department template not found')
    }
  } else {
    const category = ['research', 'documentation', 'final_report'].includes(doc.documentCategory)
      ? doc.documentCategory
      : 'proposal'
    template = await templatesRepository.findActiveTemplateForCategory(pool, group.departmentId, category)
  }
  if (!template) {
    throw new HttpError(
      400,
      'No active department template is configured for this document type. Ask your Department Head to upload, confirm, and activate one.',
    )
  }
  if (!template.confirmedProfile) {
    throw new HttpError(
      400,
      'This department template has not been confirmed by the Department Head yet.',
    )
  }
  return template
}

export async function runDocumentTemplateCheck(documentId, templateId, actor, headingThreshold = 0.6) {
  if (actor.role !== 'academic_advisor') {
    throw new HttpError(403, 'Only the assigned academic advisor may run template checks')
  }
  const doc = await repository.findDocument(pool, documentId)
  if (!doc) throw new HttpError(404, 'Project document not found')
  const group = await authorizeGroup(doc.groupId, actor)
  const template = await resolveConfirmedTemplateForDocument(doc, group, templateId)

  const buffer = await readFile(resolveDocumentPath(doc.storageKey))
  const dispatch = await startTemplateCheckJob({
    filename: doc.fileName,
    contentBase64: buffer.toString('base64'),
    confirmedProfile: template.confirmedProfile,
    headingThreshold,
    includeAiExplanations: true,
  })

  const jobId = randomUUID()
  await withTransaction(pool, async (connection) => {
    await repository.createAiJob(connection, {
      id: jobId,
      documentId,
      groupId: doc.groupId,
      templateId: template.id,
      jobType: 'template_check',
      aiTaskId: dispatch.taskId,
      status: dispatch.status ?? 'Pending',
      attempts: 1,
      requestedBy: actor.id,
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_document.template_check_request',
      targetType: 'document_ai_job',
      targetId: jobId,
      remoteAddress: actor.remoteAddress,
      metadata: {
        documentId,
        templateId: template.id,
        templateVersion: template.version,
        aiTaskId: dispatch.taskId,
      },
    })
  })

  return repository.findAiJob(pool, jobId)
}

export async function runDocumentGrammarCheck(documentId, language, actor) {
  if (actor.role !== 'academic_advisor') {
    throw new HttpError(403, 'Only the assigned academic advisor may run grammar checks')
  }
  const doc = await repository.findDocument(pool, documentId)
  if (!doc) throw new HttpError(404, 'Project document not found')
  await authorizeGroup(doc.groupId, actor)

  const buffer = await readFile(resolveDocumentPath(doc.storageKey))
  const dispatch = await startGrammarCheckJob({
    filename: doc.fileName,
    contentBase64: buffer.toString('base64'),
    language: language || 'en-US',
  })

  const jobId = randomUUID()
  await withTransaction(pool, async (connection) => {
    await repository.createAiJob(connection, {
      id: jobId,
      documentId,
      groupId: doc.groupId,
      jobType: 'grammar_check',
      aiTaskId: dispatch.taskId,
      status: dispatch.status ?? 'Pending',
      attempts: 1,
      requestedBy: actor.id,
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_document.grammar_check_request',
      targetType: 'document_ai_job',
      targetId: jobId,
      remoteAddress: actor.remoteAddress,
      metadata: { documentId, language: language || 'en-US', aiTaskId: dispatch.taskId },
    })
  })

  return repository.findAiJob(pool, jobId)
}

export async function requestDocumentSummarization(documentId, actor) {
  if (actor.role !== 'academic_advisor') {
    throw new HttpError(403, 'Only an assigned academic advisor may request AI document summaries')
  }
  const doc = await repository.findDocument(pool, documentId)
  if (!doc) throw new HttpError(404, 'Project document not found')
  await authorizeGroup(doc.groupId, actor)

  const buffer = await readFile(resolveDocumentPath(doc.storageKey))
  const jobId = randomUUID()

  const dispatch = await startSummarizeJob({
    filename: doc.fileName,
    contentBase64: buffer.toString('base64'),
    documentTitle: doc.fileName,
  })

  await withTransaction(pool, async (connection) => {
    await repository.createAiJob(connection, {
      id: jobId,
      documentId,
      groupId: doc.groupId,
      jobType: 'summarize',
      aiTaskId: dispatch.taskId,
      status: dispatch.status ?? 'Pending',
      attempts: 1,
      requestedBy: actor.id,
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_document.summarize_request',
      targetType: 'document_ai_job',
      targetId: jobId,
      remoteAddress: actor.remoteAddress,
      metadata: { documentId, aiTaskId: dispatch.taskId },
    })
  })

  return repository.findAiJob(pool, jobId)
}

export async function startDocumentVersionComparison(groupId, leftId, rightId, actor) {
  if (actor.role !== 'academic_advisor') {
    throw new HttpError(403, 'Only the assigned academic advisor may compare document versions')
  }
  await authorizeGroup(groupId, actor)
  const [leftDoc, rightDoc] = await Promise.all([
    repository.findDocument(pool, leftId),
    repository.findDocument(pool, rightId),
  ])
  if (!leftDoc || leftDoc.groupId !== groupId || !rightDoc || rightDoc.groupId !== groupId) {
    throw new HttpError(404, 'Both documents must belong to this project group')
  }

  const [leftBuffer, rightBuffer] = await Promise.all([
    readFile(resolveDocumentPath(leftDoc.storageKey)),
    readFile(resolveDocumentPath(rightDoc.storageKey)),
  ])
  const dispatch = await startVersionCompareJob({
    left: {
      filename: leftDoc.fileName,
      contentBase64: leftBuffer.toString('base64'),
      version: leftDoc.version,
    },
    right: {
      filename: rightDoc.fileName,
      contentBase64: rightBuffer.toString('base64'),
      version: rightDoc.version,
    },
  })

  const jobId = randomUUID()
  await withTransaction(pool, async (connection) => {
    await repository.createAiJob(connection, {
      id: jobId,
      documentId: rightDoc.id,
      secondaryDocumentId: leftDoc.id,
      groupId,
      jobType: 'version_compare',
      aiTaskId: dispatch.taskId,
      status: dispatch.status ?? 'Pending',
      attempts: 1,
      requestedBy: actor.id,
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_document.version_compare_request',
      targetType: 'document_ai_job',
      targetId: jobId,
      remoteAddress: actor.remoteAddress,
      metadata: { groupId, leftId, rightId, aiTaskId: dispatch.taskId },
    })
  })

  return repository.findAiJob(pool, jobId)
}

export async function retryAiJob(jobId, actor, expectedDocumentId = null) {
  if (actor.role !== 'academic_advisor') {
    throw new HttpError(403, 'Only an assigned academic advisor may retry AI document jobs')
  }
  const job = await repository.findAiJob(pool, jobId)
  if (!job || (expectedDocumentId && job.documentId !== expectedDocumentId)) {
    throw new HttpError(404, 'AI document job not found')
  }
  const group = await authorizeGroup(job.groupId, actor)
  if (job.status !== 'Failed') {
    throw new HttpError(409, 'Only failed jobs can be retried')
  }
  if (Number(job.attempts ?? 0) >= 4) {
    throw new HttpError(409, 'Maximum retry attempts reached for this AI job')
  }

  const doc = await repository.findDocument(pool, job.documentId)
  if (!doc) throw new HttpError(404, 'Project document not found')
  const buffer = await readFile(resolveDocumentPath(doc.storageKey))

  let dispatch
  if (job.jobType === 'template_check') {
    const template = await resolveConfirmedTemplateForDocument(doc, group, job.templateId)
    dispatch = await startTemplateCheckJob({
      filename: doc.fileName,
      contentBase64: buffer.toString('base64'),
      confirmedProfile: template.confirmedProfile,
      includeAiExplanations: true,
    })
  } else if (job.jobType === 'grammar_check') {
    dispatch = await startGrammarCheckJob({
      filename: doc.fileName,
      contentBase64: buffer.toString('base64'),
      language: 'en-US',
    })
  } else if (job.jobType === 'version_compare') {
    if (!job.secondaryDocumentId) {
      throw new HttpError(400, 'Original left-side document is no longer available for comparison retry')
    }
    const leftDoc = await repository.findDocument(pool, job.secondaryDocumentId)
    if (!leftDoc) throw new HttpError(404, 'Comparison document not found')
    const leftBuffer = await readFile(resolveDocumentPath(leftDoc.storageKey))
    dispatch = await startVersionCompareJob({
      left: { filename: leftDoc.fileName, contentBase64: leftBuffer.toString('base64'), version: leftDoc.version },
      right: { filename: doc.fileName, contentBase64: buffer.toString('base64'), version: doc.version },
    })
  } else {
    dispatch = await startSummarizeJob({
      filename: doc.fileName,
      contentBase64: buffer.toString('base64'),
      documentTitle: doc.fileName,
    })
  }

  await withTransaction(pool, async (connection) => {
    await repository.updateAiJob(connection, jobId, {
      aiTaskId: dispatch.taskId,
      status: dispatch.status ?? 'Pending',
      attempts: Number(job.attempts ?? 0) + 1,
      errorMessage: null,
      result: null,
      completedAt: null,
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: `project_document.${job.jobType}_retry`,
      targetType: 'document_ai_job',
      targetId: jobId,
      remoteAddress: actor.remoteAddress,
      metadata: { documentId: doc.id, jobType: job.jobType, aiTaskId: dispatch.taskId },
    })
  })

  return repository.findAiJob(pool, jobId)
}

export async function retryDocumentSummarization(documentId, jobId, actor) {
  return retryAiJob(jobId, actor, documentId)
}

const JOB_ROUTE_MAP = {
  template_check: '/advisor/documents/template-check',
  grammar_check: '/advisor/documents/grammar-check',
  summarize: '/advisor/documents/summary',
  version_compare: '/advisor/documents/compare',
}

export async function listGroupAiJobs(groupId, actor, options = {}) {
  if (!['academic_advisor', 'department_head'].includes(actor.role)) {
    throw new HttpError(403, 'Only assigned advisors or department heads may view AI document jobs')
  }
  await authorizeGroup(groupId, actor)
  const effectiveFilter = actor.role === 'department_head'
    ? { jobType: 'template_check' }
    : options
  const jobs = await repository.listGroupAiJobs(pool, groupId, effectiveFilter)

  if (actor.role === 'academic_advisor') {
    for (const job of jobs) {
      if (job.aiTaskId && (job.status === 'Pending' || job.status === 'Processing')) {
        try {
          const remote = await getAiJobStatus(job.aiTaskId)
          if (remote.status && (remote.status !== job.status || remote.status === 'Completed' || remote.status === 'Failed')) {
            const completedAt = (remote.status === 'Completed' || remote.status === 'Failed') ? new Date() : null
            await withTransaction(pool, async (connection) => {
              await repository.updateAiJob(connection, job.id, {
                status: remote.status,
                attempts: remote.attempts ?? job.attempts,
                result: remote.result ?? null,
                errorMessage: remote.error ?? null,
                completedAt,
              })
              if (remote.status === 'Completed' && remote.result) {
                if (job.jobType === 'template_check') {
                  await repository.updateDocumentTemplateReport(connection, job.documentId, {
                    templateId: job.templateId ?? null,
                    templateCheckStatus: remote.result.overallStatus || 'warnings',
                    templateReport: remote.result,
                    wordCount: remote.result.summary?.wordCount ?? null,
                  })
                } else if (job.jobType === 'grammar_check') {
                  await repository.updateDocumentGrammarReport(connection, job.documentId, remote.result)
                }
              }
              if (remote.status === 'Completed' && job.requestedBy) {
                await notifyUsers(connection, [job.requestedBy], {
                  category: 'document',
                  title: 'Document AI analysis complete',
                  message: `The ${job.jobType.replace('_', ' ')} result for "${job.fileName}" is ready.`,
                  link: JOB_ROUTE_MAP[job.jobType] || '/advisor/documents',
                })
              }
            })
            job.status = remote.status
            job.attempts = remote.attempts ?? job.attempts
            job.result = remote.result ?? null
            job.errorMessage = remote.error ?? null
            job.completedAt = completedAt
          }
        } catch {
          // Non-blocking: keep existing DB state if AI service is temporarily unreachable
        }
      }
    }
  }
  return jobs
}

export async function compareGroupDocuments(groupId, leftId, rightId, actor) {
  if (actor.role !== 'academic_advisor') {
    throw new HttpError(403, 'Only the assigned academic advisor may compare document versions')
  }
  await authorizeGroup(groupId, actor)
  const [leftDoc, rightDoc] = await Promise.all([
    repository.findDocument(pool, leftId),
    repository.findDocument(pool, rightId),
  ])
  if (!leftDoc || leftDoc.groupId !== groupId || !rightDoc || rightDoc.groupId !== groupId) {
    throw new HttpError(404, 'Both documents must belong to this project group')
  }

  const [leftBuffer, rightBuffer] = await Promise.all([
    readFile(resolveDocumentPath(leftDoc.storageKey)),
    readFile(resolveDocumentPath(rightDoc.storageKey)),
  ])
  const leftExtracted = extractDocumentContent(leftBuffer, leftDoc.mimeType, leftDoc.fileName)
  const rightExtracted = extractDocumentContent(rightBuffer, rightDoc.mimeType, rightDoc.fileName)
  const diff = compareDocumentTexts(leftExtracted, rightExtracted)

  let similarityScore = null
  let similarityModel = 'lexical baseline'
  if (leftExtracted.text && rightExtracted.text) {
    const sampleLeft = leftExtracted.text.slice(0, 9500)
    const sampleRight = rightExtracted.text.slice(0, 9500)
    try {
      const sim = await analyzeSimilarity(
        [{ id: 'left', text: sampleLeft }, { id: 'right', text: sampleRight }],
        [{ leftId: 'left', rightId: 'right' }],
      )
      similarityScore = sim.scores[0]?.score ?? null
      similarityModel = sim.modelName
    } catch {
      const lexical = localTfidfSimilarity(
        [{ id: 'left', text: sampleLeft }, { id: 'right', text: sampleRight }],
        [{ leftId: 'left', rightId: 'right' }],
      )
      similarityScore = lexical.scores[0]?.score ?? null
    }
  }

  return {
    left: {
      id: leftDoc.id,
      fileName: leftDoc.fileName,
      version: leftDoc.version,
      documentCategory: leftDoc.documentCategory,
      uploadedAt: leftDoc.uploadedAt,
    },
    right: {
      id: rightDoc.id,
      fileName: rightDoc.fileName,
      version: rightDoc.version,
      documentCategory: rightDoc.documentCategory,
      uploadedAt: rightDoc.uploadedAt,
    },
    similarityScore,
    similarityModel,
    ...diff,
  }
}

export async function listFeedbackItems(groupId, actor) {
  await authorizeGroup(groupId, actor)
  return repository.listGroupFeedbackItems(pool, groupId)
}

export async function createFeedbackItem(groupId, data, actor) {
  if (actor.role !== 'academic_advisor') {
    throw new HttpError(403, 'Only the assigned academic advisor may create feedback items')
  }
  const feedbackId = randomUUID()
  await withTransaction(pool, async (connection) => {
    await authorizeGroup(groupId, actor, connection)
    if (data.documentId) {
      const doc = await repository.findDocument(connection, data.documentId)
      if (!doc || doc.groupId !== groupId) {
        throw new HttpError(404, 'Referenced document not found in this project group')
      }
    }
    await repository.createFeedbackItem(connection, {
      id: feedbackId,
      groupId,
      documentId: data.documentId ?? null,
      createdBy: actor.id,
      title: data.title,
      details: data.details,
    })
    await notifyGroupStudents(connection, groupId, {
      category: 'feedback',
      title: 'New advisor feedback item',
      message: `${actor.fullName} added feedback: "${data.title}".`,
      link: '/student/project/documents',
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_feedback.create',
      targetType: 'document_feedback_item',
      targetId: feedbackId,
      remoteAddress: actor.remoteAddress,
      metadata: { groupId, documentId: data.documentId ?? null },
    })
  })
  return repository.findFeedbackItem(pool, feedbackId)
}

export async function addressFeedbackItem(feedbackId, studentResponse, actor) {
  if (actor.role !== 'student') {
    throw new HttpError(403, 'Only group students may mark feedback as addressed')
  }
  await withTransaction(pool, async (connection) => {
    const item = await repository.findFeedbackItem(connection, feedbackId)
    if (!item) throw new HttpError(404, 'Feedback item not found')
    await authorizeGroup(item.groupId, actor, connection)
    if (item.status === 'accepted') {
      throw new HttpError(409, 'Accepted feedback items cannot be modified')
    }
    await repository.addressFeedbackItem(connection, feedbackId, actor.id, studentResponse)
    const advisorUserId = await repository.getActiveAdvisorId(connection, item.groupId)
    if (advisorUserId) {
      await notifyUsers(connection, [advisorUserId], {
        category: 'feedback',
        title: 'Feedback addressed by student',
        message: `${actor.fullName} marked "${item.title}" as addressed.`,
        link: '/advisor/projects',
      })
    }
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_feedback.address',
      targetType: 'document_feedback_item',
      targetId: feedbackId,
      remoteAddress: actor.remoteAddress,
      metadata: { groupId: item.groupId },
    })
  })
  return repository.findFeedbackItem(pool, feedbackId)
}

export async function resolveFeedbackItem(feedbackId, decision, note, actor) {
  if (actor.role !== 'academic_advisor') {
    throw new HttpError(403, 'Only the assigned academic advisor may accept or reopen feedback items')
  }
  await withTransaction(pool, async (connection) => {
    const item = await repository.findFeedbackItem(connection, feedbackId)
    if (!item) throw new HttpError(404, 'Feedback item not found')
    await authorizeGroup(item.groupId, actor, connection)
    await repository.resolveFeedbackItem(connection, feedbackId, actor.id, decision, note)
    await notifyGroupStudents(connection, item.groupId, {
      category: 'feedback',
      title: decision === 'accepted' ? 'Feedback item accepted' : 'Feedback item reopened',
      message: decision === 'accepted'
        ? `${actor.fullName} accepted your response to "${item.title}".`
        : `${actor.fullName} reopened "${item.title}" for further revision.`,
      link: '/student/project/documents',
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: `project_feedback.${decision}`,
      targetType: 'document_feedback_item',
      targetId: feedbackId,
      remoteAddress: actor.remoteAddress,
      metadata: { groupId: item.groupId },
    })
  })
  return repository.findFeedbackItem(pool, feedbackId)
}

export async function reviewCorrection(documentId, decision, note, actor) {
  if (actor.role !== 'examiner') throw new HttpError(403, 'Examiner access is required')
  await withTransaction(pool, async (connection) => {
    const document = await repository.findDocument(connection, documentId)
    if (!document || document.documentType !== 'defense_correction') {
      throw new HttpError(404, 'Defense correction document not found')
    }
    await authorizeGroup(document.groupId, actor, connection)
    await repository.updateCorrectionReview(connection, documentId, {
      decision,
      note,
      reviewerUserId: actor.id,
    })
    await notifyGroupStudents(connection, document.groupId, {
      category: 'defense',
      title: decision === 'approved' ? 'Defense correction approved' : 'Defense correction needs revision',
      message: decision === 'approved'
        ? `${actor.fullName} approved your defense correction "${document.fileName}".`
        : `${actor.fullName} requested changes to "${document.fileName}": ${note}`,
      link: '/student/project/documents',
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: `defense_correction.${decision}`,
      targetType: 'project_document',
      targetId: documentId,
      remoteAddress: actor.remoteAddress,
      metadata: { groupId: document.groupId, note },
    })
  })
  const saved = await repository.findDocument(pool, documentId)
  return {
    id: saved.id,
    reviewStatus: saved.reviewStatus,
    reviewNote: saved.reviewNote,
    reviewedAt: saved.reviewedAt,
  }
}

export async function getDocumentForDownload(documentId, actor) {
  const document = await repository.findDocument(pool, documentId)
  if (!document) throw new HttpError(404, 'Project document not found')
  await authorizeGroup(document.groupId, actor)
  const storedPath = resolveDocumentPath(document.storageKey)
  try {
    const fileStats = await stat(storedPath)
    if (!fileStats.isFile()) throw new HttpError(404, 'Project document file is unavailable')
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(404, 'Project document file is unavailable')
    throw error
  }
  return { filePath: storedPath, fileName: document.fileName }
}

export async function deleteStudentDocument(documentId, actor) {
  if (actor.role !== 'student') {
    throw new HttpError(403, 'Only group students may delete uploaded documents')
  }

  let deletedDoc = null
  await withTransaction(pool, async (connection) => {
    const document = await repository.findDocument(connection, documentId)
    if (!document) throw new HttpError(404, 'Project document not found')
    await authorizeGroup(document.groupId, actor, connection)
    if (document.documentType === 'defense_correction' && document.reviewStatus === 'approved') {
      throw new HttpError(409, 'Approved defense corrections cannot be deleted')
    }
    await repository.deleteDocument(connection, documentId)
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_document.delete',
      targetType: 'project_document',
      targetId: documentId,
      remoteAddress: actor.remoteAddress,
      metadata: {
        groupId: document.groupId,
        fileName: document.fileName,
        documentType: document.documentType,
        documentCategory: document.documentCategory,
        version: document.version,
      },
    })
    deletedDoc = document
  })

  if (deletedDoc?.storageKey) {
    try {
      await unlink(resolveDocumentPath(deletedDoc.storageKey))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }

  return { deleted: true, id: documentId }
}
