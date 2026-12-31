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
  getSummaryJobStatus,
  localTfidfSimilarity,
  requestDocumentSummary,
  requestGrammarCheck,
} from './ai-client.js'
import {
  checkDocumentAgainstTemplate,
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

export async function listDocuments(groupId, actor) {
  await authorizeGroup(groupId, actor)
  return repository.listDocuments(pool, groupId)
}

export async function uploadDocument(groupId, documentType, file, actor, options = {}) {
  if (actor.role !== 'student') throw new HttpError(403, 'Only students may upload project documents')
  assertDocument(file)
  const originalFilename = safeOriginalFilename(file.originalname)
  const documentCategory = options.documentCategory
    ?? (documentType === 'defense_correction' ? 'defense_correction' : 'advisor_document')

  const group = await authorizeGroup(groupId, actor)
  if (documentType === 'defense_correction'
    && !await repository.hasRevisionRequiredAssessment(pool, groupId)) {
    throw new HttpError(409, 'Defense corrections can be uploaded after an examiner requests revisions')
  }

  let selectedTemplate = null
  if (options.templateId) {
    selectedTemplate = await templatesRepository.findTemplateById(pool, options.templateId)
    if (!selectedTemplate || selectedTemplate.departmentId !== group.departmentId) {
      throw new HttpError(404, 'Selected document template not found')
    }
  } else {
    selectedTemplate = await templatesRepository.findActiveTemplateForCategory(
      pool,
      group.departmentId,
      documentCategory,
    )
  }

  const extracted = extractDocumentContent(file.buffer, file.mimetype, originalFilename)
  const templateCheck = checkDocumentAgainstTemplate(
    extracted,
    { mimeType: file.mimetype, filename: originalFilename },
    selectedTemplate,
  )

  const document = {
    id: randomUUID(),
    groupId,
    documentType,
    documentCategory,
    version: 1,
    templateId: selectedTemplate?.id ?? null,
    templateCheckStatus: templateCheck.status,
    templateReport: templateCheck.report,
    wordCount: extracted.wordCount,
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

      if (selectedTemplate) {
        await repository.createAiJob(connection, {
          id: randomUUID(),
          documentId: document.id,
          groupId,
          jobType: 'template_check',
          status: 'Completed',
          attempts: 1,
          result: templateCheck.report,
          requestedBy: actor.id,
          completedAt: new Date(),
        })
      }

      const advisorUserId = await repository.getActiveAdvisorId(connection, groupId)
      if (advisorUserId) {
        await notifyUsers(connection, [advisorUserId], {
          category: 'document',
          title: 'New project document uploaded',
          message: `${actor.fullName} uploaded "${originalFilename}" (${documentCategory}, v${document.version}).`,
          link: '/advisor/projects',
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
          templateCheckStatus: templateCheck.status,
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
    wordCount: saved.wordCount,
    templateCheckStatus: saved.templateCheckStatus,
    templateReport: saved.templateReport,
    uploadedAt: saved.uploadedAt,
    reviewStatus: saved.reviewStatus,
  }
}

export async function runDocumentTemplateCheck(documentId, templateId, actor) {
  const doc = await repository.findDocument(pool, documentId)
  if (!doc) throw new HttpError(404, 'Project document not found')
  const group = await authorizeGroup(doc.groupId, actor)

  const template = templateId
    ? await templatesRepository.findTemplateById(pool, templateId)
    : await templatesRepository.findActiveTemplateForCategory(
      pool,
      group.departmentId,
      doc.documentCategory || 'advisor_document',
    )
  if (templateId && (!template || template.departmentId !== group.departmentId)) {
    throw new HttpError(404, 'Template not found')
  }

  const buffer = await readFile(resolveDocumentPath(doc.storageKey))
  const extracted = extractDocumentContent(buffer, doc.mimeType, doc.fileName)
  const templateCheck = checkDocumentAgainstTemplate(
    extracted,
    { mimeType: doc.mimeType, filename: doc.fileName },
    template,
  )

  await withTransaction(pool, async (connection) => {
    await repository.updateDocumentTemplateReport(connection, documentId, {
      templateId: template?.id ?? null,
      templateCheckStatus: templateCheck.status,
      templateReport: templateCheck.report,
      wordCount: extracted.wordCount,
    })
    await repository.createAiJob(connection, {
      id: randomUUID(),
      documentId,
      groupId: doc.groupId,
      jobType: 'template_check',
      status: 'Completed',
      attempts: 1,
      result: templateCheck.report,
      requestedBy: actor.id,
      completedAt: new Date(),
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_document.template_check',
      targetType: 'project_document',
      targetId: documentId,
      remoteAddress: actor.remoteAddress,
      metadata: { templateId: template?.id ?? null, status: templateCheck.status },
    })
  })

  return {
    documentId,
    templateCheckStatus: templateCheck.status,
    templateReport: templateCheck.report,
    wordCount: extracted.wordCount,
  }
}

export async function runDocumentGrammarCheck(documentId, language, actor) {
  if (!['student', 'academic_advisor'].includes(actor.role)) {
    throw new HttpError(403, 'Only group students and assigned advisors may run grammar checks')
  }
  const doc = await repository.findDocument(pool, documentId)
  if (!doc) throw new HttpError(404, 'Project document not found')
  await authorizeGroup(doc.groupId, actor)

  const buffer = await readFile(resolveDocumentPath(doc.storageKey))
  const jobId = randomUUID()
  let grammarReport
  try {
    grammarReport = await requestGrammarCheck({
      filename: doc.fileName,
      contentBase64: buffer.toString('base64'),
      language,
    })
  } catch (error) {
    await withTransaction(pool, async (connection) => {
      await repository.createAiJob(connection, {
        id: jobId,
        documentId,
        groupId: doc.groupId,
        jobType: 'grammar_check',
        status: 'Failed',
        attempts: 1,
        errorMessage: error.message,
        requestedBy: actor.id,
        completedAt: new Date(),
      })
    })
    throw error
  }

  await withTransaction(pool, async (connection) => {
    await repository.updateDocumentGrammarReport(connection, documentId, grammarReport)
    await repository.createAiJob(connection, {
      id: jobId,
      documentId,
      groupId: doc.groupId,
      jobType: 'grammar_check',
      status: 'Completed',
      attempts: 1,
      result: grammarReport,
      requestedBy: actor.id,
      completedAt: new Date(),
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_document.grammar_check',
      targetType: 'project_document',
      targetId: documentId,
      remoteAddress: actor.remoteAddress,
      metadata: { engine: grammarReport.engine, issueCount: grammarReport.issueCount },
    })
  })

  return { jobId, documentId, grammarReport }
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

  const dispatch = await requestDocumentSummary({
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

export async function retryDocumentSummarization(documentId, jobId, actor) {
  if (actor.role !== 'academic_advisor') {
    throw new HttpError(403, 'Only an assigned academic advisor may retry AI document summaries')
  }
  const doc = await repository.findDocument(pool, documentId)
  if (!doc) throw new HttpError(404, 'Project document not found')
  await authorizeGroup(doc.groupId, actor)

  const job = await repository.findAiJob(pool, jobId)
  if (!job || job.documentId !== documentId || job.jobType !== 'summarize') {
    throw new HttpError(404, 'Summarization job not found')
  }
  if (job.status !== 'Failed') {
    throw new HttpError(409, 'Only failed summarization jobs can be retried')
  }
  if (Number(job.attempts ?? 0) >= 4) {
    throw new HttpError(409, 'Maximum retry attempts reached for this summarization job')
  }

  const buffer = await readFile(resolveDocumentPath(doc.storageKey))
  const dispatch = await requestDocumentSummary({
    filename: doc.fileName,
    contentBase64: buffer.toString('base64'),
    documentTitle: doc.fileName,
  })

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
      action: 'project_document.summarize_retry',
      targetType: 'document_ai_job',
      targetId: jobId,
      remoteAddress: actor.remoteAddress,
      metadata: { documentId, aiTaskId: dispatch.taskId },
    })
  })

  return repository.findAiJob(pool, jobId)
}

export async function listGroupAiJobs(groupId, actor) {
  await authorizeGroup(groupId, actor)
  const jobs = await repository.listGroupAiJobs(pool, groupId)

  for (const job of jobs) {
    if (job.jobType === 'summarize' && job.aiTaskId && (job.status === 'Pending' || job.status === 'Processing')) {
      try {
        const remote = await getSummaryJobStatus(job.aiTaskId)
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
            if (remote.status === 'Completed' && job.requestedBy) {
              await notifyUsers(connection, [job.requestedBy], {
                category: 'document',
                title: 'AI document summary ready',
                message: `The summary for "${job.fileName}" is ready.`,
                link: '/advisor/projects',
              })
            }
          })
          job.status = remote.status
          job.result = remote.result ?? null
          job.errorMessage = remote.error ?? null
          job.completedAt = completedAt
        }
      } catch {
        // Non-blocking: keep existing DB state if AI service is temporarily unreachable
      }
    }
  }
  return jobs
}

export async function compareGroupDocuments(groupId, leftId, rightId, actor) {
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
