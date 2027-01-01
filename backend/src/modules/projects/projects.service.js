import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import ExcelJS from 'exceljs'
import * as XLSX from '@e965/xlsx'
import { pool } from '../../database/pool.js'
import { withTransaction } from '../../database/transaction.js'
import { recordAudit } from '../audit/audit.repository.js'
import {
  notifyDepartmentHeads,
  notifyGroupStudents,
  notifyUsers,
} from '../notifications/notifications.service.js'
import { getRules } from '../students/students.repository.js'
import {
  createUser as insertUser,
  setUserDepartments,
  upsertAdvisorProfile,
  upsertExaminerProfile,
} from '../users/users.repository.js'
import { HttpError } from '../../utils/http-error.js'
import { analyzeSimilarity } from './ai-client.js'
import { createStaffSchema } from './projects.schemas.js'
import * as repository from './projects.repository.js'
import * as collaborationRepository from './collaboration.repository.js'

const PASSWORD_HASH_ROUNDS = 12
const PROJECT_AUTO_APPROVAL_THRESHOLD = 0.5
const PROJECT_POTENTIAL_SIMILARITY_THRESHOLD = 0.35
const STAFF_HEADER_ALIASES = new Map([
  ['fullname', 'fullName'],
  ['name', 'fullName'],
  ['email', 'email'],
  ['emailaddress', 'email'],
  ['password', 'password'],
  ['initialpassword', 'password'],
  ['temporarypassword', 'password'],
  ['role', 'role'],
  ['staffrole', 'role'],
  ['specialization', 'specialization'],
  ['interest', 'interests'],
  ['interests', 'interests'],
  ['instructorinterest', 'interests'],
  ['instructorinterests', 'interests'],
  ['areasofinterest', 'interests'],
])

export function classifySimilarity(score, thresholds = {}) {
  const highThreshold = Number(thresholds.highThreshold ?? PROJECT_AUTO_APPROVAL_THRESHOLD)
  const potentialThreshold = Number(thresholds.potentialThreshold ?? PROJECT_POTENTIAL_SIMILARITY_THRESHOLD)
  if (score >= highThreshold) return 'high'
  if (score >= potentialThreshold) return 'potential'
  return 'low'
}

export function evaluateSubmissionApproval(comparisons, thresholds = {}) {
  const highThreshold = Number(thresholds.highThreshold ?? PROJECT_AUTO_APPROVAL_THRESHOLD)
  const potentialThreshold = Number(thresholds.potentialThreshold ?? PROJECT_POTENTIAL_SIMILARITY_THRESHOLD)
  const highestSimilarity = comparisons.reduce(
    (highest, comparison) => Math.max(highest, comparison.score),
    0,
  )
  return {
    automaticallyApproved: highestSimilarity < highThreshold,
    automaticallyRejected: highestSimilarity >= highThreshold,
    similarityClass: classifySimilarity(highestSimilarity, { potentialThreshold, highThreshold }),
    highestSimilarity,
    threshold: highThreshold,
    potentialThreshold,
    highThreshold,
  }
}

export function isAwaitingAutomaticReview(project) {
  return project.submissionStatus === 'submitted'
    && Boolean(project.submissionId)
    && (!project.reviewNote || project.reviewNote.startsWith('Automatic similarity check:'))
}

export function selectAiAdvisorCandidate(candidates, scores) {
  return candidates
    .filter((advisor) => scores.has(advisor.userId))
    .sort((left, right) => (
      scores.get(right.userId) - scores.get(left.userId)
      || Number(left.activeWorkload) - Number(right.activeWorkload)
      || left.fullName.localeCompare(right.fullName)
      || left.userId.localeCompare(right.userId)
    ))[0] ?? null
}

export function selectAiExaminerCandidates(candidates, scores, count) {
  return candidates
    .filter((examiner) => scores.has(examiner.userId))
    .sort((left, right) => (
      scores.get(right.userId) - scores.get(left.userId)
      || Number(left.activeWorkload) - Number(right.activeWorkload)
      || left.fullName.localeCompare(right.fullName)
      || left.userId.localeCompare(right.userId)
    ))
    .slice(0, count)
}

export function calculateFinalResultTotal(advisorMark, examinerMarks) {
  if (advisorMark == null || examinerMarks.length !== 2
    || examinerMarks.some((mark) => mark == null)) return null
  const total = Number(advisorMark) + examinerMarks.reduce((sum, mark) => sum + Number(mark), 0)
  return Math.round(total * 100) / 100
}

async function analyzeProjectSimilarity({ groupId, departmentId, title, description }) {
  const [approvedTitles, rules] = await Promise.all([
    collaborationRepository.listTitlesForComparison(pool, departmentId, groupId),
    getRules(pool, departmentId),
  ])
  const thresholds = {
    potentialThreshold: rules?.similarity?.potentialThreshold ?? PROJECT_POTENTIAL_SIMILARITY_THRESHOLD,
    highThreshold: rules?.similarity?.highThreshold ?? PROJECT_AUTO_APPROVAL_THRESHOLD,
  }
  if (!approvedTitles.length) {
    return {
      modelName: null,
      thresholds,
      notice: 'No other approved projects are available for comparison yet.',
      comparisons: [],
    }
  }
  const analysis = await analyzeSimilarity(
    [
      { id: 'student-proposal', text: `${title}\n${description}` },
      ...approvedTitles.map(({ id, title: approvedTitle, description: approvedDescription }) => ({
        id: `approved-${id}`,
        text: `${approvedTitle}\n${approvedDescription}`,
      })),
    ],
    approvedTitles.map(({ id }) => ({
      leftId: 'student-proposal',
      rightId: `approved-${id}`,
    })),
  )
  return {
    modelName: analysis.modelName,
    thresholds,
    notice: 'Compare the proposal with approved projects. Similarity is advisory and does not determine plagiarism.',
    comparisons: approvedTitles.map((project) => {
      const score = analysis.scores.find((entry) => entry.rightId === `approved-${project.id}`)?.score ?? 0
      return {
        title: project.title,
        score,
        similarityClass: classifySimilarity(score, thresholds),
      }
    }).sort((left, right) => right.score - left.score),
  }
}

export function automaticReviewNote(similarityCheck, approval) {
  if (approval.automaticallyApproved && !similarityCheck.comparisons.length) {
    return 'Automatically approved: no approved projects were available for comparison.'
  }
  const formatPercent = (score) => `${(Math.floor(score * 10000) / 100).toFixed(2)}%`
  const highest = formatPercent(approval.highestSimilarity)
  if (approval.automaticallyRejected) {
    const closestMatch = similarityCheck.comparisons[0]
    const matchMessage = closestMatch
      ? ` Closest approved project: "${closestMatch.title}" (${formatPercent(closestMatch.score)} similarity).`
      : ''
    return `Automatically rejected: the proposal's highest similarity was ${highest}, at or above the ${Math.round(approval.threshold * 100)}% limit.${matchMessage} Revise the title and project scope to make it clearly distinct before resubmitting.`
  }
  if (approval.similarityClass === 'potential') {
    const closestMatch = similarityCheck.comparisons[0]
    const matchMessage = closestMatch ? ` Closest reference: "${closestMatch.title}".` : ''
    return `Automatically approved (potential similarity): highest similarity was ${highest}, within the ${Math.round((approval.potentialThreshold ?? 0.35) * 100)}%–${Math.round(approval.threshold * 100)}% review band.${matchMessage}`
  }
  return `Automatically approved (low similarity): highest similarity was ${highest}, below the ${Math.round(approval.threshold * 100)}% threshold.`
}

async function rankAdvisorCandidates(departmentId, title, description) {
  const candidates = await repository.listAdvisorCandidates(pool, departmentId)
  if (!candidates.length) return { modelName: null, scores: new Map() }

  const analysis = await analyzeSimilarity(
    [
      { id: 'approved-project', text: `${title}\n${description}` },
      ...candidates.map((advisor) => ({
        id: `advisor:${advisor.userId}`,
        text: `${advisor.title} ${advisor.specialization} ${advisor.interests}`.trim()
          || 'Academic project supervision',
      })),
    ],
    candidates.map((advisor) => ({
      leftId: 'approved-project',
      rightId: `advisor:${advisor.userId}`,
    })),
  )
  return {
    modelName: analysis.modelName,
    scores: new Map(analysis.scores.map((entry) => [
      entry.rightId.slice('advisor:'.length),
      entry.score,
    ])),
  }
}

export function buildAdvisorSimilarityRequest(projects, candidates) {
  const projectItems = projects.map((project) => ({
    id: `project:${project.groupId}`,
    text: `${project.title}\n${project.description}`.slice(0, 10000),
  }))
  const advisorItems = candidates.map((advisor) => ({
    id: `advisor:${advisor.userId}`,
    text: `${advisor.title} ${advisor.specialization} ${advisor.interests}`.trim()
      || 'Academic project supervision',
  }))

  return {
    items: [...projectItems, ...advisorItems],
    pairs: projects.flatMap((project) => candidates.map((advisor) => ({
      leftId: `project:${project.groupId}`,
      rightId: `advisor:${advisor.userId}`,
    }))),
  }
}

async function rankAdvisorCandidatesForProjects(departmentId, projects) {
  const scoresByGroup = new Map(projects.map((project) => [project.groupId, new Map()]))
  if (!projects.length) return { modelName: null, scoresByGroup }

  const candidates = await repository.listAdvisorCandidates(pool, departmentId)
  if (!candidates.length) return { modelName: null, scoresByGroup }
  if (candidates.length >= 500) {
    throw new HttpError(422, 'Automatic advisor matching supports fewer than 500 active advisors per department')
  }

  const projectBatchSize = Math.max(
    1,
    Math.min(500 - candidates.length, Math.floor(25000 / candidates.length)),
  )
  let modelName = null
  for (let offset = 0; offset < projects.length; offset += projectBatchSize) {
    const projectBatch = projects.slice(offset, offset + projectBatchSize)
    const { items, pairs } = buildAdvisorSimilarityRequest(projectBatch, candidates)
    const analysis = await analyzeSimilarity(items, pairs)
    modelName = analysis.modelName
    for (const score of analysis.scores) {
      const groupId = score.leftId.slice('project:'.length)
      const advisorUserId = score.rightId.slice('advisor:'.length)
      scoresByGroup.get(groupId)?.set(advisorUserId, score.score)
    }
  }
  return { modelName, scoresByGroup }
}

async function assignApprovedProjectAdvisor(
  connection,
  { groupId, departmentId, ranking, actor, replaceExisting = false },
) {
  const group = await repository.findGroupForDepartment(
    connection, groupId, departmentId, true,
  )
  if (!group || !group.isActive) return { status: 'unassigned', reason: 'Project group is no longer active' }

  const current = await repository.currentAdvisorAssignment(connection, groupId, true)
  if (current && !replaceExisting) {
    return { status: 'already_assigned', advisorUserId: current.advisorUserId }
  }

  const [candidates, workloadLimits, rules] = await Promise.all([
    repository.listAdvisorCandidates(connection, departmentId),
    repository.listAdvisorWorkloadLimits(connection, departmentId),
    getRules(connection, departmentId),
  ])
  const deptCap = rules?.grouping?.maxAdvisorGroups ?? null
  const eligibleCandidates = candidates.filter((advisor) => {
    const limit = deptCap ?? workloadLimits.get(advisor.userId) ?? 5
    const effectiveLoad = current?.advisorUserId === advisor.userId
      ? Math.max(0, Number(advisor.activeWorkload) - 1)
      : Number(advisor.activeWorkload)
    return effectiveLoad < limit
  })
  const selected = selectAiAdvisorCandidate(eligibleCandidates, ranking.scores)
  if (!selected) {
    if (current) return { status: 'already_assigned', advisorUserId: current.advisorUserId }
    return {
      status: 'unassigned',
      reason: candidates.length
        ? 'All active department advisors have reached their active group workload limit.'
        : 'No active advisor is available in this department.',
    }
  }

  if (current?.advisorUserId === selected.userId) {
    return { status: 'already_assigned', advisorUserId: current.advisorUserId }
  }

  if (current) await repository.endAdvisorAssignment(connection, current.id)
  const assignmentId = randomUUID()
  await repository.createAdvisorAssignment(connection, {
    id: assignmentId,
    groupId,
    advisorUserId: selected.userId,
    method: 'ai',
    assignedBy: actor.id,
  })
  await notifyUsers(connection, [selected.userId], {
    category: 'advisor_assignment',
    title: 'New advisor assignment',
    message: `You were matched as academic advisor for a project group. Please accept or decline the assignment.`,
    link: '/advisor/projects',
  })
  await notifyGroupStudents(connection, groupId, {
    category: 'advisor_assignment',
    title: 'Advisor assigned',
    message: `${selected.fullName} was assigned as your academic advisor.`,
    link: '/student/project',
  })
  await recordAudit(connection, {
    userId: actor.id,
    action: current ? 'project_advisors.ai_reassign' : 'project_advisors.ai_assign',
    targetType: 'student_group',
    targetId: groupId,
    remoteAddress: actor.remoteAddress,
    metadata: {
      advisorUserId: selected.userId,
      previousAdvisorUserId: current?.advisorUserId ?? null,
      modelName: ranking.modelName,
      similarity: ranking.scores.get(selected.userId),
    },
  })
  return {
    status: 'assigned',
    advisorUserId: selected.userId,
    advisorName: selected.fullName,
    assignmentMethod: 'ai',
    modelName: ranking.modelName,
    similarity: ranking.scores.get(selected.userId),
  }
}

function cellText(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') {
    if ('formula' in value || 'sharedFormula' in value) return ''
    if ('text' in value) return String(value.text).trim()
    if ('result' in value) return String(value.result ?? '').trim()
    return ''
  }
  return String(value).trim()
}

function normalizeHeader(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

function assertDepartmentAccess(actor, requestedDepartmentId) {
  if (actor.role === 'system_administrator') {
    if (!requestedDepartmentId) throw new HttpError(400, 'departmentId is required')
    return requestedDepartmentId
  }
  if (actor.role !== 'department_head') throw new HttpError(403, 'Department Head access is required')
  const departments = Array.isArray(actor.departments) ? actor.departments : []
  if (requestedDepartmentId) {
    if (!departments.some((department) => department.id === requestedDepartmentId)) {
      throw new HttpError(403, 'You may only manage your assigned departments')
    }
    return requestedDepartmentId
  }
  if (departments.length !== 1) throw new HttpError(400, 'Select one of your assigned departments')
  return departments[0].id
}

function utcSqlDate(value) {
  return new Date(value).toISOString().slice(0, 23).replace('T', ' ')
}

async function assertActiveDepartment(connection, departmentId) {
  const [rows] = await connection.execute(
    'SELECT id FROM departments WHERE id = ? AND is_active = TRUE LIMIT 1',
    [departmentId],
  )
  if (!rows[0]) throw new HttpError(404, 'Department not found')
}

export async function parseStaffWorkbook(buffer) {
  const zipSignature = Buffer.from([0x50, 0x4b, 0x03, 0x04])
  const oleSignature = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  const isZipWorkbook = Buffer.isBuffer(buffer) && buffer.length >= zipSignature.length
    && buffer.subarray(0, zipSignature.length).equals(zipSignature)
  const isLegacyWorkbook = Buffer.isBuffer(buffer) && buffer.length >= oleSignature.length
    && buffer.subarray(0, oleSignature.length).equals(oleSignature)
  if (!isZipWorkbook && !isLegacyWorkbook) {
    throw new HttpError(400, 'The file content is not a supported Excel workbook (.xls, .xlsx, .xlsm, or .xlsb).')
  }

  let workbook
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', cellDates: false })
  } catch (error) {
    console.error('Excel parser could not read the staff workbook', {
      name: error.name,
      code: error.code,
    })
    throw new HttpError(400, 'Excel could not open this workbook. It may be damaged or password-protected.')
  }

  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet?.['!ref']) throw new HttpError(400, 'The workbook must contain headers and at least one staff row')
  const range = XLSX.utils.decode_range(sheet['!ref'])
  const rowCount = range.e.r - range.s.r + 1
  if (rowCount < 2) throw new HttpError(400, 'The workbook must contain headers and at least one staff row')

  function getRowValues(rowIndex) {
    const values = []
    for (let columnIndex = range.s.c; columnIndex <= range.e.c; columnIndex += 1) {
      const cell = sheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })]
      values.push(cell?.f || cell?.F ? '' : cellText(cell?.v))
    }
    return values
  }

  const columns = getRowValues(range.s.r).map((header) => (
    STAFF_HEADER_ALIASES.get(normalizeHeader(header)) ?? null
  ))
  const required = ['fullName', 'email', 'password', 'role']
  const missing = required.filter((field) => !columns.includes(field))
  if (!columns.includes('interests')) missing.push('interests')
  if (missing.length) throw new HttpError(400, `Missing required Excel columns: ${missing.join(', ')}`)

  const rows = []
  for (let rowIndex = range.s.r + 1; rowIndex <= range.e.r; rowIndex += 1) {
    const values = getRowValues(rowIndex)
    if (!values.some((value) => value !== '')) continue
    const row = { rowNumber: rowIndex + 1 }
    columns.forEach((column, index) => {
      if (column) row[column] = values[index]
    })

    const role = normalizeHeader(row.role)
    if (role === 'advisor' || role === 'academicadvisor') row.role = 'academic_advisor'
    else if (role === 'examiner') row.role = 'examiner'

    rows.push(row)
  }
  if (!rows.length) throw new HttpError(400, 'The workbook must contain at least one staff row')
  return rows
}

export function validateStaffImportRows(rows, departmentId) {
  const emails = new Set()
  const staffRows = []
  const errors = []

  for (const row of rows) {
    const { rowNumber, ...staffData } = row
    const parsed = createStaffSchema.safeParse({ ...staffData, departmentId })
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        errors.push({
          path: `row ${rowNumber}.${issue.path.join('.')}`,
          message: issue.message,
        })
      }
      continue
    }
    if (emails.has(parsed.data.email)) {
      errors.push({
        path: `row ${rowNumber}.email`,
        message: 'This email is duplicated in the workbook',
      })
      continue
    }
    emails.add(parsed.data.email)
    staffRows.push({ id: randomUUID(), data: parsed.data })
  }

  if (errors.length) throw new HttpError(400, 'Correct the staff rows and upload the workbook again', errors)
  return staffRows
}

async function insertDepartmentStaff(connection, { id, data, departmentId, passwordHash, actor }) {
  await insertUser(connection, {
    id,
    email: data.email,
    fullName: data.fullName,
    passwordHash,
    role: data.role,
  })
  if (data.role === 'academic_advisor') {
    await upsertAdvisorProfile(connection, id, {
      specialization: data.specialization || null,
      interests: data.interests,
    })
  } else {
    await upsertExaminerProfile(connection, id, {
      specialization: data.specialization || null,
      interests: data.interests,
    })
  }
  await setUserDepartments(connection, id, [departmentId], actor.id)
  await recordAudit(connection, {
    userId: actor.id,
    action: 'department_staff.create',
    targetType: 'user',
    targetId: id,
    remoteAddress: actor.remoteAddress,
    metadata: { role: data.role, departmentId },
  })
}

export async function listDepartmentGroups(filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  return repository.listDepartmentGroups(pool, departmentId)
}

export async function listSubmissions(filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  return repository.listSubmissions(pool, departmentId, filters.status)
}

export async function listMyProjects(actor) {
  if (actor.role !== 'student') throw new HttpError(403, 'Student access is required')
  const projects = await repository.listStudentGroups(pool, actor.id)
  return projects.map((project) => ({
    ...project,
    isGroupLeader: project.leaderUserId === actor.id,
  }))
}

export async function autoReviewMySubmissions(actor) {
  if (actor.role !== 'student') throw new HttpError(403, 'Student access is required')
  const projects = await repository.listStudentGroups(pool, actor.id)
  const reviewed = []
  for (const project of projects) {
    const needsReview = isAwaitingAutomaticReview(project)
    if (!needsReview) continue

    const similarityCheck = await analyzeProjectSimilarity({
      groupId: project.groupId,
      departmentId: project.departmentId,
      title: project.title,
      description: project.description,
    })
    const approval = evaluateSubmissionApproval(similarityCheck.comparisons, similarityCheck.thresholds)
    const reviewNote = automaticReviewNote(similarityCheck, approval)

    await withTransaction(pool, async (connection) => {
      const group = await repository.findStudentGroup(connection, project.groupId, actor.id, true)
      if (!group) return
      const current = await repository.getLatestSubmission(connection, project.groupId, true)
      if (!current) return
      const hasLegacyAutomaticReviewNote = current.reviewNote?.startsWith('Automatic similarity check:')
      if (current.id !== project.submissionId || current.status !== 'submitted'
        || (current.reviewNote && !hasLegacyAutomaticReviewNote)) return
      const decision = approval.automaticallyApproved ? 'approved' : 'rejected'
      await repository.updateSubmissionReview(connection, current.id, null, decision, reviewNote)
      await recordAudit(connection, {
        userId: actor.id,
        action: approval.automaticallyApproved
          ? 'project_submissions.auto_approved'
          : 'project_submissions.auto_rejected',
        targetType: 'project_submission',
        targetId: current.id,
        remoteAddress: actor.remoteAddress,
        metadata: {
          groupId: project.groupId,
          highestSimilarity: approval.highestSimilarity,
          autoApprovalThreshold: approval.threshold,
        },
      })
      reviewed.push({
        submissionId: current.id,
        status: decision,
      })
    })
  }
  return { reviewed, advisorAssignments: [] }
}

async function createProjectVersion(groupId, data, actor, { approvedEdit = false } = {}) {
  const submissionId = randomUUID()
  const group = await repository.findStudentGroup(pool, groupId, actor.id)
  if (!group) throw new HttpError(404, 'Active project group not found')
  if (approvedEdit && group.leaderUserId !== actor.id) {
    throw new HttpError(403, 'Only the project group leader may edit an approved proposal')
  }
  const previous = await repository.getLatestSubmission(pool, groupId)
  if (approvedEdit && previous?.status !== 'approved' && previous?.status !== 'submitted') {
    throw new HttpError(409, 'Only a submitted or approved project proposal can be edited')
  }
  if (!approvedEdit && previous?.status === 'submitted') {
    throw new HttpError(409, 'Your group already has a title awaiting review')
  }
  if (!approvedEdit && previous?.status === 'approved') {
    throw new HttpError(409, 'Edit the approved proposal as the group leader')
  }
  if (approvedEdit && await repository.currentAdvisorAssignment(pool, groupId)) {
    throw new HttpError(409, 'Project title and proposal can only be edited before an advisor is assigned')
  }

  const similarityCheck = await analyzeProjectSimilarity({
    groupId,
    departmentId: group.departmentId,
    title: data.title,
    description: data.description,
  })
  const approval = evaluateSubmissionApproval(similarityCheck.comparisons, similarityCheck.thresholds)
  const reviewNote = automaticReviewNote(similarityCheck, approval)
  similarityCheck.autoApproval = {
    automaticallyApproved: approval.automaticallyApproved,
    similarityClass: approval.similarityClass,
    highestSimilarity: approval.highestSimilarity,
    potentialThresholdPercent: Math.round(approval.potentialThreshold * 100),
    thresholdPercent: Math.round(approval.threshold * 100),
  }

  return withTransaction(pool, async (connection) => {
    const group = await repository.findStudentGroup(connection, groupId, actor.id, true)
    if (!group) throw new HttpError(404, 'Active project group not found')
    if (approvedEdit && group.leaderUserId !== actor.id) {
      throw new HttpError(403, 'Only the project group leader may edit an approved proposal')
    }
    if (approvedEdit && await repository.currentAdvisorAssignment(connection, groupId, true)) {
      throw new HttpError(409, 'Project title and proposal can only be edited before an advisor is assigned')
    }
    const latest = await repository.getLatestSubmission(connection, groupId, true)
    if (approvedEdit) {
      if (latest?.id !== previous.id || (latest.status !== 'approved' && latest.status !== 'submitted')) {
        throw new HttpError(409, 'The proposal changed; reload and try again')
      }
    } else {
      if (latest?.status === 'submitted') {
        throw new HttpError(409, 'Your group already has a title awaiting review')
      }
      if (latest?.status === 'approved') {
        throw new HttpError(409, 'Edit the approved proposal as the group leader')
      }
    }
    const version = (latest?.version ?? 0) + 1
    await repository.insertSubmission(connection, {
      id: submissionId,
      groupId,
      version,
      title: data.title,
      description: data.description,
      submittedBy: actor.id,
    })
    const decision = approval.automaticallyApproved ? 'approved' : 'rejected'
    await repository.updateSubmissionReview(
      connection,
      submissionId,
      null,
      decision,
      reviewNote,
    )
    const advisorAssignment = null
    await notifyGroupStudents(connection, groupId, {
      category: 'proposal',
      title: decision === 'approved' ? 'Project proposal approved' : 'Project proposal rejected',
      message: decision === 'approved'
        ? `"${data.title}" was approved (${approval.similarityClass} similarity).`
        : `"${data.title}" was rejected due to high similarity. Review the feedback and resubmit.`,
      link: '/student/project/proposal',
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: approval.automaticallyRejected
        ? 'project_submissions.auto_rejected'
        : approvedEdit
          ? 'project_submissions.update'
          : 'project_submissions.auto_approved',
      targetType: 'project_submission',
      targetId: submissionId,
      metadata: {
        groupId,
        version,
        previousSubmissionId: approvedEdit ? latest.id : null,
        highestSimilarity: approval.highestSimilarity,
        autoApprovalThreshold: approval.threshold,
      },
    })
    return {
      id: submissionId,
      groupId,
      version,
      status: decision,
      reviewNote,
      similarityCheck,
      advisorAssignment,
    }
  })
}

export async function submitProject(data, actor) {
  if (actor.role !== 'student') throw new HttpError(403, 'Only students may submit project titles')
  return createProjectVersion(data.groupId, data, actor)
}

export async function updateApprovedProject(groupId, data, actor) {
  if (actor.role !== 'student') throw new HttpError(403, 'Only students may edit project proposals')
  return createProjectVersion(groupId, data, actor, { approvedEdit: true })
}

export async function deleteUnassignedProjectTitle(groupId, actor) {
  if (actor.role !== 'student') throw new HttpError(403, 'Only students may delete project titles')

  return withTransaction(pool, async (connection) => {
    const group = await repository.findStudentGroup(connection, groupId, actor.id, true)
    if (!group) throw new HttpError(404, 'Active project group not found')
    if (group.leaderUserId !== actor.id) {
      throw new HttpError(403, 'Only the project group leader may delete the submitted title')
    }
    if (await repository.currentAdvisorAssignment(connection, groupId, true)) {
      throw new HttpError(409, 'Project title can only be deleted before an advisor is assigned')
    }
    const latest = await repository.getLatestSubmission(connection, groupId, true)
    if (!latest || (latest.status !== 'submitted' && latest.status !== 'approved')) {
      throw new HttpError(409, 'No editable title submission is available to delete')
    }
    await repository.deleteUnassignedSubmission(connection, latest.id)
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_submissions.delete_before_advisor',
      targetType: 'project_submission',
      targetId: latest.id,
      remoteAddress: actor.remoteAddress,
      metadata: { groupId, version: latest.version },
    })
    return { id: latest.id, groupId, deleted: true }
  })
}

export async function withdrawApprovedProject(groupId, actor) {
  if (actor.role !== 'student') throw new HttpError(403, 'Only students may withdraw project proposals')

  return withTransaction(pool, async (connection) => {
    const group = await repository.findStudentGroup(connection, groupId, actor.id, true)
    if (!group) throw new HttpError(404, 'Active project group not found')
    if (group.leaderUserId !== actor.id) {
      throw new HttpError(403, 'Only the project group leader may withdraw an approved proposal')
    }

    const latest = await repository.getLatestSubmission(connection, groupId, true)
    if (latest?.status !== 'approved') {
      throw new HttpError(409, 'Only an approved project proposal can be withdrawn')
    }

    await repository.withdrawSubmission(connection, latest.id, actor.id)
    const assignment = await repository.currentAdvisorAssignment(connection, groupId, true)
    if (assignment) await repository.endAdvisorAssignment(connection, assignment.id)
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_submissions.withdraw',
      targetType: 'project_submission',
      targetId: latest.id,
      remoteAddress: actor.remoteAddress,
      metadata: { groupId, version: latest.version },
    })
    return { id: latest.id, groupId, status: 'withdrawn' }
  })
}

export async function reviewSubmission(submissionId, decision, actor) {
  const submission = await repository.findSubmission(pool, submissionId)
  if (!submission) throw new HttpError(404, 'Project submission not found')
  const departmentId = assertDepartmentAccess(actor, submission.departmentId)
  await withTransaction(pool, async (connection) => {
    const group = await repository.findGroupForDepartment(
      connection, submission.groupId, departmentId, true,
    )
    if (!group || !group.isActive) throw new HttpError(404, 'Active project group not found')
    const current = await repository.findSubmission(connection, submissionId, true)
    if (!current) throw new HttpError(404, 'Project submission not found')
    if (current.status !== 'submitted') throw new HttpError(409, 'This project submission has already been reviewed')
    const latest = await repository.getLatestSubmission(connection, current.groupId, true)
    if (latest?.id !== submissionId) throw new HttpError(409, 'Only the latest project submission can be reviewed')
    await repository.updateSubmissionReview(
      connection,
      submissionId,
      actor.id,
      decision.decision,
      decision.note,
    )
    await notifyGroupStudents(connection, current.groupId, {
      category: 'proposal',
      title: decision.decision === 'approved' ? 'Project title approved' : 'Project title rejected',
      message: decision.decision === 'approved'
        ? `Your Department Head approved "${current.title}".`
        : `Your Department Head rejected "${current.title}": ${decision.note}`,
      link: '/student/project/proposal',
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: `project_submissions.${decision.decision}`,
      targetType: 'project_submission',
      targetId: submissionId,
      remoteAddress: actor.remoteAddress,
      metadata: { departmentId, note: decision.note },
    })
  })
  return { id: submissionId, status: decision.decision, advisorAssignment: null }
}

export async function listStaff(filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const role = filters.role
  const staff = []
  for (const staffRole of role ? [role] : ['academic_advisor', 'examiner']) {
    staff.push(...await repository.listDepartmentStaff(pool, departmentId, staffRole))
  }
  return staff
}

export async function createStaff(data, actor) {
  if (actor.role !== 'department_head') throw new HttpError(403, 'Only a Department Head may add departmental staff')
  const departmentId = assertDepartmentAccess(actor, data.departmentId)
  const id = randomUUID()
  const passwordHash = await bcrypt.hash(data.password, PASSWORD_HASH_ROUNDS)

  try {
    await withTransaction(pool, async (connection) => {
      await assertActiveDepartment(connection, departmentId)
      await insertDepartmentStaff(connection, {
        id,
        data,
        departmentId,
        passwordHash,
        actor,
      })
    })
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'An account already uses this email address')
    throw error
  }

  return { id, fullName: data.fullName, email: data.email, role: data.role, departmentId }
}

export async function importStaffWorkbook({ buffer, departmentId: requestedDepartmentId }, actor) {
  if (actor.role !== 'department_head') throw new HttpError(403, 'Only a Department Head may add departmental staff')
  const departmentId = assertDepartmentAccess(actor, requestedDepartmentId)
  const rows = await parseStaffWorkbook(buffer)
  const staffRows = validateStaffImportRows(rows, departmentId)

  const preparedRows = await Promise.all(staffRows.map(async (row) => ({
    ...row,
    passwordHash: await bcrypt.hash(row.data.password, PASSWORD_HASH_ROUNDS),
  })))

  try {
    await withTransaction(pool, async (connection) => {
      await assertActiveDepartment(connection, departmentId)
      for (const row of preparedRows) {
        await insertDepartmentStaff(connection, {
          ...row,
          departmentId,
          actor,
        })
      }
    })
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      throw new HttpError(409, 'One or more email addresses already belong to an account; no staff were imported')
    }
    throw error
  }

  return {
    imported: preparedRows.length,
    advisors: preparedRows.filter((row) => row.data.role === 'academic_advisor').length,
    examiners: preparedRows.filter((row) => row.data.role === 'examiner').length,
  }
}

export async function updateStaff(userId, changes, actor) {
  const departmentId = assertDepartmentAccess(actor, changes.departmentId)
  await withTransaction(pool, async (connection) => {
    const staff = await repository.findStaffInDepartment(connection, departmentId, userId, changes.role, true)
    if (!staff) throw new HttpError(404, 'Department staff member not found')
    const userUpdates = []
    const userParams = []
    if (changes.fullName !== undefined) {
      userUpdates.push('full_name = ?')
      userParams.push(changes.fullName)
    }
    if (changes.isActive !== undefined) {
      userUpdates.push('is_active = ?')
      userParams.push(changes.isActive)
    }
    if (userUpdates.length) {
      userParams.push(userId)
      await connection.execute(`UPDATE users SET ${userUpdates.join(', ')} WHERE id = ?`, userParams)
    }

    const profileTable = changes.role === 'academic_advisor' ? 'advisor_profiles' : 'examiner_profiles'
    const profileUpdates = []
    const profileParams = []
    for (const [field, column] of Object.entries({
      specialization: 'specialization',
      interests: 'interests',
    })) {
      if (changes[field] !== undefined) {
        profileUpdates.push(`${column} = ?`)
        profileParams.push(field === 'interests' ? changes[field] : changes[field] || null)
      }
    }
    if (profileUpdates.length) {
      profileParams.push(userId)
      await connection.execute(
        `UPDATE ${profileTable} SET ${profileUpdates.join(', ')} WHERE user_id = ?`,
        profileParams,
      )
    }

    if (changes.isActive === false) {
      await connection.execute(
        `UPDATE project_advisor_assignments
            SET is_active = FALSE, ended_at = CURRENT_TIMESTAMP(3)
          WHERE advisor_user_id = ? AND is_active = TRUE`,
        [userId],
      )
      await connection.execute(
        `UPDATE defense_schedule_examiners
            SET is_active = FALSE, ended_at = CURRENT_TIMESTAMP(3)
          WHERE examiner_user_id = ? AND is_active = TRUE`,
        [userId],
      )
    }
    await recordAudit(connection, {
      userId: actor.id,
      action: changes.isActive === false
        ? 'department_staff.deactivate'
        : changes.isActive === true
          ? 'department_staff.activate'
          : 'department_staff.update',
      targetType: 'user',
      targetId: userId,
      remoteAddress: actor.remoteAddress,
      metadata: {
        role: changes.role,
        changedFields: Object.keys(changes).filter((key) => key !== 'departmentId' && key !== 'role'),
      },
    })
  })
  return { id: userId, ...changes }
}

export async function deleteStaff(userId, role, filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  await withTransaction(pool, async (connection) => {
    const staff = await repository.findStaffInDepartment(
      connection, departmentId, userId, role, true,
    )
    if (!staff) throw new HttpError(404, 'Department staff member not found')
    if (await repository.hasOtherActiveDepartmentAssignments(connection, userId, departmentId)) {
      throw new HttpError(409, 'Remove this staff member from their other departments before deleting the account')
    }
    if (await repository.countStaffHistoryReferences(connection, userId) > 0) {
      throw new HttpError(409, 'This staff account has project or defense history and cannot be permanently deleted. Deactivate it instead.')
    }
    await recordAudit(connection, {
      userId: actor.id,
      action: 'department_staff.delete',
      targetType: 'user',
      targetId: userId,
      remoteAddress: actor.remoteAddress,
      metadata: { role },
    })
    const deleted = await repository.permanentlyDeleteStaff(connection, userId)
    if (!deleted) throw new HttpError(404, 'Department staff member not found')
  })
  return { id: userId, deleted: true }
}

export async function updateAdvisorWorkloadLimit(userId, maxGroups, filters, actor) {
  if (actor.role !== 'department_head') {
    throw new HttpError(403, 'Only a Department Head may configure advisor workload limits')
  }
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  await withTransaction(pool, async (connection) => {
    const staff = await repository.findStaffInDepartment(
      connection, departmentId, userId, 'academic_advisor', true,
    )
    if (!staff) throw new HttpError(404, 'Department advisor not found')
    await repository.updateAdvisorMaxGroups(connection, userId, maxGroups)
    await recordAudit(connection, {
      userId: actor.id,
      action: 'department_staff.workload_limit_update',
      targetType: 'user',
      targetId: userId,
      remoteAddress: actor.remoteAddress,
      metadata: { departmentId, maxGroups },
    })
  })
  return { userId, maxGroups }
}

export async function assignAdvisor(groupId, advisorUserId, filters, actor, method = 'manual') {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const assignmentId = randomUUID()
  await withTransaction(pool, async (connection) => {
    const group = await repository.findGroupForDepartment(connection, groupId, departmentId, true)
    if (!group || !group.isActive) throw new HttpError(404, 'Active project group not found')
    if (!await repository.getApprovedProjectText(connection, groupId)) {
      throw new HttpError(409, 'An advisor may be assigned after the project title is approved')
    }
    const advisor = await repository.findStaffInDepartment(
      connection, departmentId, advisorUserId, 'academic_advisor', true,
    )
    if (!advisor?.isActive) throw new HttpError(400, 'Select an active advisor assigned to this department')
    const [profileRows] = await connection.execute(
      'SELECT user_id AS userId, max_groups AS maxGroups FROM advisor_profiles WHERE user_id = ? FOR UPDATE',
      [advisorUserId],
    )
    if (!profileRows[0]) throw new HttpError(400, 'Advisor profile is not configured')
    const current = await repository.currentAdvisorAssignment(connection, groupId, true)
    if (current?.advisorUserId === advisorUserId) {
      throw new HttpError(409, 'This advisor is already assigned to the project')
    }
    const [rules, countRows] = await Promise.all([
      getRules(connection, departmentId),
      connection.execute(
        'SELECT COUNT(*) AS activeWorkload FROM project_advisor_assignments WHERE advisor_user_id = ? AND is_active = TRUE',
        [advisorUserId],
      ),
    ])
    const currentWorkload = Number(countRows[0]?.[0]?.activeWorkload ?? 0)
    const maxGroups = Number(rules?.grouping?.maxAdvisorGroups ?? profileRows[0].maxGroups ?? 5)
    if (currentWorkload >= maxGroups) {
      throw new HttpError(409, `This advisor has reached their active group workload limit (${maxGroups})`)
    }
    if (current) await repository.endAdvisorAssignment(connection, current.id)
    await repository.createAdvisorAssignment(connection, {
      id: assignmentId,
      groupId,
      advisorUserId,
      method,
      assignedBy: actor.id,
    })
    await notifyUsers(connection, [advisorUserId], {
      category: 'advisor_assignment',
      title: 'New project supervision assignment',
      message: `A Department Head assigned you as advisor for a project group. Accept or decline the assignment.`,
      link: '/advisor/projects',
    })
    await notifyGroupStudents(connection, groupId, {
      category: 'advisor_assignment',
      title: 'Advisor assigned',
      message: 'A Department Head assigned an academic advisor to your group.',
      link: '/student/project',
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_advisors.assign',
      targetType: 'student_group',
      targetId: groupId,
      remoteAddress: actor.remoteAddress,
      metadata: { advisorUserId, method },
    })
  })
  return { id: assignmentId, groupId, advisorUserId, assignmentMethod: method }
}

export async function respondToAdvisorAssignment(groupId, decision, note, actor) {
  if (actor.role !== 'academic_advisor') {
    throw new HttpError(403, 'Academic Advisor access is required')
  }
  await withTransaction(pool, async (connection) => {
    const [rows] = await connection.execute(
      `SELECT aa.id, aa.response_status AS responseStatus, g.department_id AS departmentId,
              g.name AS groupName
         FROM project_advisor_assignments aa
         JOIN student_groups g ON g.id = aa.group_id
        WHERE aa.group_id = ? AND aa.advisor_user_id = ? AND aa.is_active = TRUE
          AND g.is_active = TRUE
        LIMIT 1 FOR UPDATE`,
      [groupId, actor.id],
    )
    const assignment = rows[0]
    if (!assignment) throw new HttpError(404, 'Active advisor assignment not found')
    await repository.respondAdvisorAssignment(connection, assignment.id, decision, note)

    if (decision === 'rejected') {
      await notifyDepartmentHeads(connection, assignment.departmentId, {
        category: 'advisor_assignment',
        title: 'Advisor declined assignment',
        message: `${actor.fullName} declined supervision of ${assignment.groupName}${note ? `: ${note}` : '.'}`,
        link: '/head/advisor-assignments',
      })
    } else {
      await notifyGroupStudents(connection, groupId, {
        category: 'advisor_assignment',
        title: 'Advisor accepted supervision',
        message: `${actor.fullName} accepted your group's supervision assignment.`,
        link: '/student/project',
      })
      await notifyDepartmentHeads(connection, assignment.departmentId, {
        category: 'advisor_assignment',
        title: 'Advisor accepted assignment',
        message: `${actor.fullName} accepted supervision of ${assignment.groupName}.`,
        link: '/head/advisor-assignments',
      })
    }

    await recordAudit(connection, {
      userId: actor.id,
      action: decision === 'accepted' ? 'project_advisors.accept' : 'project_advisors.reject',
      targetType: 'student_group',
      targetId: groupId,
      remoteAddress: actor.remoteAddress,
      metadata: { assignmentId: assignment.id, note },
    })
  })
  return { groupId, decision, note }
}

export async function runSimilarityAnalysis(filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const projects = await repository.listLatestProposals(pool, departmentId)
  const pairs = []
  for (let left = 0; left < projects.length; left += 1) {
    for (let right = left + 1; right < projects.length; right += 1) {
      pairs.push({
        leftId: projects[left].submissionId,
        rightId: projects[right].submissionId,
      })
    }
  }
  let modelName = 'No model required'
  let scoredPairs = []
  if (pairs.length) {
    const analysis = await analyzeSimilarity(
      projects.map((project) => ({
        id: project.submissionId,
        text: `${project.title}\n${project.description}`,
      })),
      pairs,
    )
    modelName = analysis.modelName
    const projectById = new Map(projects.map((project) => [project.submissionId, project]))
    scoredPairs = analysis.scores.map((score) => ({
      left: projectById.get(score.leftId),
      right: projectById.get(score.rightId),
      score: score.score,
    })).sort((left, right) => right.score - left.score)
  }

  const analysisId = randomUUID()
  const results = {
    projectCount: projects.length,
    projects: projects.map(({ submissionId, groupId, title, status }) => ({
      submissionId,
      groupId,
      title,
      status,
    })),
    comparisons: scoredPairs.map(({ left, right, score }) => ({
      leftSubmissionId: left.submissionId,
      leftTitle: left.title,
      rightSubmissionId: right.submissionId,
      rightTitle: right.title,
      score,
    })),
  }
  await withTransaction(pool, async (connection) => {
    await repository.saveSimilarityAnalysis(connection, {
      id: analysisId,
      departmentId,
      modelName,
      results,
      createdBy: actor.id,
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'projects.similarity_analyzed',
      targetType: 'department',
      targetId: departmentId,
      remoteAddress: actor.remoteAddress,
      metadata: { analysisId, projectCount: projects.length, comparisonCount: scoredPairs.length, modelName },
    })
  })
  return { id: analysisId, modelName, ...results }
}

export async function listSimilarityAnalyses(filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  return repository.listSimilarityAnalyses(pool, departmentId)
}

export async function assignManualAdvisor(groupId, advisorUserId, filters, actor, method = 'manual') {
  return assignAdvisor(groupId, advisorUserId, filters, actor, method)
}

export async function recommendAdvisorForGroup(groupId, filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const group = await repository.findGroupForDepartment(pool, groupId, departmentId)
  if (!group || !group.isActive) throw new HttpError(404, 'Active project group not found')
  const project = await repository.getApprovedProjectText(pool, groupId)
  if (!project) throw new HttpError(409, 'An advisor recommendation requires an approved project title')

  const [candidates, workloadLimits, rules, current, ranking] = await Promise.all([
    repository.listAdvisorCandidates(pool, departmentId),
    repository.listAdvisorWorkloadLimits(pool, departmentId),
    getRules(pool, departmentId),
    repository.currentAdvisorAssignment(pool, groupId),
    rankAdvisorCandidates(departmentId, project.title, project.description),
  ])
  if (!candidates.length) {
    throw new HttpError(409, 'No active academic advisors are available in this department')
  }

  const deptCap = rules?.grouping?.maxAdvisorGroups ?? null
  const enriched = candidates
    .map((advisor) => {
      const maxGroups = Number(deptCap ?? workloadLimits.get(advisor.userId) ?? 5)
      const activeWorkload = Number(advisor.activeWorkload ?? 0)
      const effectiveLoad = current?.advisorUserId === advisor.userId
        ? Math.max(0, activeWorkload - 1)
        : activeWorkload
      return {
        userId: advisor.userId,
        fullName: advisor.fullName,
        title: advisor.title,
        specialization: advisor.specialization,
        interests: advisor.interests,
        similarity: ranking.scores.get(advisor.userId) ?? 0,
        activeWorkload,
        maxGroups,
        eligible: effectiveLoad < maxGroups && current?.advisorUserId !== advisor.userId,
        atCapacity: effectiveLoad >= maxGroups,
      }
    })
    .sort((left, right) => (
      Number(right.eligible) - Number(left.eligible)
      || right.similarity - left.similarity
      || left.activeWorkload - right.activeWorkload
      || left.fullName.localeCompare(right.fullName)
    ))

  const recommended = enriched.find((c) => c.eligible) ?? enriched[0] ?? null
  await withTransaction(pool, async (connection) => {
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_advisors.ai_recommend',
      targetType: 'student_group',
      targetId: groupId,
      remoteAddress: actor.remoteAddress,
      metadata: {
        recommendedAdvisorUserId: recommended?.userId ?? null,
        modelName: ranking.modelName,
      },
    })
  })

  return {
    groupId,
    projectTitle: project.title,
    modelName: ranking.modelName,
    notice: 'AI advisor recommendations are advisory. Accept to assign the advisor or reject to choose another.',
    recommended,
    candidates: enriched.slice(0, 5),
  }
}

export async function recommendAdvisorsBatch(filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const groups = await repository.listDepartmentGroups(pool, departmentId)
  const approvedUnassigned = groups.filter(
    (group) => group.isActive && group.submissionStatus === 'approved' && !group.advisorUserId,
  )
  const projects = approvedUnassigned.map((group) => ({
    groupId: group.id,
    groupName: group.name,
    submissionId: group.submissionId,
    title: group.title,
    description: group.description,
  }))
  if (!projects.length) {
    return {
      modelName: null,
      notice: 'All approved groups already have an assigned advisor.',
      recommendations: [],
    }
  }

  const [candidates, workloadLimits, rules, ranking] = await Promise.all([
    repository.listAdvisorCandidates(pool, departmentId),
    repository.listAdvisorWorkloadLimits(pool, departmentId),
    getRules(pool, departmentId),
    rankAdvisorCandidatesForProjects(departmentId, projects),
  ])
  const deptCap = rules?.grouping?.maxAdvisorGroups ?? null
  const simulatedLoad = new Map(candidates.map((c) => [c.userId, Number(c.activeWorkload ?? 0)]))

  const recommendations = projects.map((project) => {
    const scores = ranking.scoresByGroup.get(project.groupId) ?? new Map()
    const eligibleCandidates = candidates.filter((advisor) => {
      const limit = Number(deptCap ?? workloadLimits.get(advisor.userId) ?? 5)
      return (simulatedLoad.get(advisor.userId) ?? 0) < limit
    })
    const ranked = eligibleCandidates
      .map((advisor) => ({
        userId: advisor.userId,
        fullName: advisor.fullName,
        title: advisor.title,
        specialization: advisor.specialization,
        interests: advisor.interests,
        similarity: scores.get(advisor.userId) ?? 0,
        activeWorkload: simulatedLoad.get(advisor.userId) ?? 0,
        maxGroups: Number(deptCap ?? workloadLimits.get(advisor.userId) ?? 5),
      }))
      .sort((a, b) => (
        b.similarity - a.similarity
        || a.activeWorkload - b.activeWorkload
        || a.fullName.localeCompare(b.fullName)
      ))

    const top = ranked[0] ?? null
    if (top) {
      simulatedLoad.set(top.userId, (simulatedLoad.get(top.userId) ?? 0) + 1)
    }
    return {
      groupId: project.groupId,
      groupName: project.groupName,
      projectTitle: project.title,
      recommended: top,
      alternatives: ranked.slice(1, 4),
    }
  })

  return {
    modelName: ranking.modelName,
    notice: 'Review each AI advisor recommendation and click Accept or Reject.',
    recommendations,
  }
}

export async function rejectAdvisorRecommendation(groupId, body, filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const group = await repository.findGroupForDepartment(pool, groupId, departmentId)
  if (!group || !group.isActive) throw new HttpError(404, 'Active project group not found')

  await withTransaction(pool, async (connection) => {
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_advisors.ai_recommendation_rejected',
      targetType: 'student_group',
      targetId: groupId,
      remoteAddress: actor.remoteAddress,
      metadata: {
        departmentId,
        recommendedUserIds: body.recommendedUserIds ?? [],
        reason: body.reason || null,
      },
    })
  })
  return { groupId, rejected: true }
}

export async function automaticallyAssignAdvisors(filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const groups = await repository.listDepartmentGroups(pool, departmentId)
  const projects = groups
    .filter((group) => group.isActive && group.submissionStatus === 'approved')
    .map((group) => ({
      groupId: group.id,
      groupName: group.name,
      submissionId: group.submissionId,
      title: group.title,
      description: group.description,
    }))
  const ranking = await rankAdvisorCandidatesForProjects(departmentId, projects)

  const results = await withTransaction(pool, async (connection) => {
    const assignments = []
    for (const project of projects) {
      const group = await repository.findGroupForDepartment(
        connection, project.groupId, departmentId, true,
      )
      if (!group || !group.isActive) {
        assignments.push({
          groupId: project.groupId,
          groupName: project.groupName,
          status: 'unassigned',
          reason: 'Project group is no longer active.',
        })
        continue
      }

      const approvedProject = await repository.getApprovedProjectText(connection, project.groupId)
      if (!approvedProject || approvedProject.id !== project.submissionId) {
        assignments.push({
          groupId: project.groupId,
          groupName: project.groupName,
          status: 'unassigned',
          reason: 'The approved project changed while assignments were being prepared.',
        })
        continue
      }

      const assignment = await assignApprovedProjectAdvisor(connection, {
        groupId: project.groupId,
        departmentId,
        ranking: {
          modelName: ranking.modelName,
          scores: ranking.scoresByGroup.get(project.groupId) ?? new Map(),
        },
        actor,
        replaceExisting: true,
      })
      assignments.push({
        groupId: project.groupId,
        groupName: project.groupName,
        ...assignment,
      })
    }
    return assignments
  })

  return {
    modelName: ranking.modelName,
    totalProjects: projects.length,
    assignedCount: results.filter((result) => result.status === 'assigned').length,
    unchangedCount: results.filter((result) => result.status === 'already_assigned').length,
    unassignedCount: results.filter((result) => result.status === 'unassigned').length,
    results,
  }
}

export async function listDefenseSchedules(filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  return repository.listDefenseSchedules(pool, departmentId)
}

export async function createDefense(data, actor) {
  const departmentId = assertDepartmentAccess(actor, data.departmentId)
  const scheduledAt = new Date(data.scheduledAt)
  if (scheduledAt.getTime() <= Date.now()) throw new HttpError(400, 'Defense time must be in the future')
  const id = randomUUID()
  await withTransaction(pool, async (connection) => {
    const group = await repository.findGroupForDepartment(connection, data.groupId, departmentId, true)
    if (!group || !group.isActive) throw new HttpError(404, 'Active project group not found')
    if (!await repository.getApprovedProjectText(connection, data.groupId)) {
      throw new HttpError(409, 'A defense can be scheduled after the project title is approved')
    }
    await repository.createDefenseSchedule(connection, {
      id,
      departmentId,
      groupId: data.groupId,
      defenseType: data.defenseType,
      scheduledAt: utcSqlDate(scheduledAt),
      venue: data.venue,
      chairpersonName: data.chairpersonName,
      notes: data.notes,
      createdBy: actor.id,
    })
    await notifyGroupStudents(connection, data.groupId, {
      category: 'defense',
      title: 'Defense session scheduled',
      message: `A ${data.defenseType} defense is scheduled at ${data.venue} on ${scheduledAt.toLocaleString()}.`,
      link: '/student/project/defense',
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'defense_schedules.create',
      targetType: 'defense_schedule',
      targetId: id,
      remoteAddress: actor.remoteAddress,
      metadata: { groupId: data.groupId, defenseType: data.defenseType, scheduledAt: scheduledAt.toISOString() },
    })
  })
  return { id, status: 'scheduled' }
}

export async function updateDefense(scheduleId, changes, filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  if (changes.scheduledAt) {
    const parsedDate = new Date(changes.scheduledAt)
    if (parsedDate.getTime() <= Date.now()) throw new HttpError(400, 'Defense time must be in the future')
    changes = { ...changes, scheduledAt: utcSqlDate(parsedDate) }
  }
  await withTransaction(pool, async (connection) => {
    const schedule = await repository.findDefenseSchedule(connection, scheduleId, departmentId, true)
    if (!schedule) throw new HttpError(404, 'Defense schedule not found')
    if (schedule.status !== 'scheduled') throw new HttpError(409, 'Only scheduled defenses can be updated')
    await repository.updateDefenseSchedule(connection, scheduleId, changes)
    await recordAudit(connection, {
      userId: actor.id,
      action: 'defense_schedules.update',
      targetType: 'defense_schedule',
      targetId: scheduleId,
      remoteAddress: actor.remoteAddress,
      metadata: changes,
    })
  })
  return { id: scheduleId, ...changes }
}

export async function cancelDefense(scheduleId, filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  await withTransaction(pool, async (connection) => {
    const schedule = await repository.findDefenseSchedule(connection, scheduleId, departmentId, true)
    if (!schedule) throw new HttpError(404, 'Defense schedule not found')
    if (schedule.status !== 'scheduled') throw new HttpError(409, 'Only scheduled defenses can be cancelled')
    await repository.setDefenseStatus(connection, scheduleId, 'cancelled')
    await repository.endScheduleExaminers(connection, scheduleId)
    await recordAudit(connection, {
      userId: actor.id,
      action: 'defense_schedules.cancel',
      targetType: 'defense_schedule',
      targetId: scheduleId,
      remoteAddress: actor.remoteAddress,
    })
  })
  return { id: scheduleId, status: 'cancelled' }
}

export async function deleteDefense(scheduleId, filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  await withTransaction(pool, async (connection) => {
    const schedule = await repository.findDefenseSchedule(connection, scheduleId, departmentId, true)
    if (!schedule) throw new HttpError(404, 'Defense schedule not found')
    const assessmentCount = await repository.countScheduleAssessments(connection, scheduleId)
    if (assessmentCount > 0) {
      throw new HttpError(
        409,
        'Defense schedules with submitted examiner assessments cannot be deleted; cancel the schedule instead',
      )
    }
    await repository.deleteDefenseSchedule(connection, scheduleId)
    await recordAudit(connection, {
      userId: actor.id,
      action: 'defense_schedules.delete',
      targetType: 'defense_schedule',
      targetId: scheduleId,
      remoteAddress: actor.remoteAddress,
      metadata: {
        departmentId,
        groupId: schedule.groupId,
        defenseType: schedule.defenseType,
      },
    })
  })
  return { deleted: true, id: scheduleId }
}

export async function assignExaminersManually(scheduleId, examinerUserIds, filters, actor, method = 'manual') {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  await withTransaction(pool, async (connection) => {
    const schedule = await repository.findDefenseSchedule(connection, scheduleId, departmentId, true)
    if (!schedule || schedule.status !== 'scheduled') throw new HttpError(404, 'Scheduled defense not found')
    if (schedule.defenseType === 'final' && examinerUserIds.length !== 2) {
      throw new HttpError(400, 'A final defense requires exactly two examiners')
    }
    const examinerRows = await Promise.all(examinerUserIds.map((userId) =>
      repository.findExaminerInDepartment(connection, departmentId, userId, true),
    ))
    if (examinerRows.some((examiner) => !examiner?.isActive)) {
      throw new HttpError(400, 'Every examiner must be active and assigned to this department')
    }
    for (const examinerUserId of examinerUserIds) {
      if (await repository.isGroupAdvisor(connection, schedule.groupId, examinerUserId)) {
        throw new HttpError(409, 'An examiner cannot examine a project group they advise (BR-4)')
      }
    }
    await repository.endScheduleExaminers(connection, scheduleId)
    for (const examinerUserId of examinerUserIds) {
      await repository.insertScheduleExaminer(connection, {
        id: randomUUID(),
        scheduleId,
        examinerUserId,
        method,
        assignedBy: actor.id,
      })
    }
    await notifyUsers(connection, examinerUserIds, {
      category: 'defense',
      title: 'Assigned to defense evaluation',
      message: `You have been assigned as an examiner for a ${schedule.defenseType} defense on ${new Date(schedule.scheduledAt).toLocaleString()}.`,
      link: '/examiner/defenses',
    })
    await notifyGroupStudents(connection, schedule.groupId, {
      category: 'defense',
      title: 'Defense examiners assigned',
      message: `Examiners have been assigned to your ${schedule.defenseType} defense.`,
      link: '/student/project/defense',
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: method === 'ai' ? 'defense_examiners.ai_accept' : 'defense_examiners.manual_assign',
      targetType: 'defense_schedule',
      targetId: scheduleId,
      remoteAddress: actor.remoteAddress,
      metadata: { examinerUserIds, method },
    })
  })
}

export async function recommendExaminersWithAi(scheduleId, filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const [schedule, allCandidates] = await Promise.all([
    repository.findDefenseSchedule(pool, scheduleId, departmentId),
    repository.listExaminerCandidates(pool, departmentId),
  ])
  if (!schedule || schedule.status !== 'scheduled') throw new HttpError(404, 'Scheduled defense not found')
  const advisorIds = await repository.listGroupAdvisorIdentifiers(pool, schedule.groupId)
  const candidates = allCandidates.filter(
    (candidate) => !advisorIds.userIds.has(candidate.userId) && !advisorIds.emails.has(candidate.email),
  )
  const examinerCount = schedule.defenseType === 'final' ? 2 : 1
  if (candidates.length < examinerCount) {
    throw new HttpError(
      409,
      `At least ${examinerCount} eligible active examiners (who do not advise this group) are required`,
    )
  }
  const project = await repository.getApprovedProjectText(pool, schedule.groupId)
  if (!project) throw new HttpError(409, 'The project title must be approved before examiner recommendation')
  const items = [
    { id: 'project', text: `${project.title}\n${project.description}` },
    ...candidates.map((candidate) => ({
      id: candidate.userId,
      text: `${candidate.title} ${candidate.specialization} ${candidate.interests}`.trim()
        || 'Graduation project examiner',
    })),
  ]
  const analysis = await analyzeSimilarity(
    items,
    candidates.map((candidate) => ({ leftId: 'project', rightId: candidate.userId })),
  )
  const scores = new Map(analysis.scores.map((entry) => [entry.rightId, entry.score]))
  const ranked = candidates
    .map((candidate) => ({
      userId: candidate.userId,
      fullName: candidate.fullName,
      title: candidate.title,
      specialization: candidate.specialization,
      interests: candidate.interests,
      activeWorkload: Number(candidate.activeWorkload ?? 0),
      similarity: scores.get(candidate.userId) ?? 0,
    }))
    .sort((left, right) => (
      right.similarity - left.similarity
      || left.activeWorkload - right.activeWorkload
      || left.fullName.localeCompare(right.fullName)
    ))

  const recommended = ranked.slice(0, examinerCount)
  if (recommended.length !== examinerCount) {
    throw new HttpError(502, 'Could not rank enough active examiners for this defense')
  }

  await withTransaction(pool, async (connection) => {
    await recordAudit(connection, {
      userId: actor.id,
      action: 'defense_examiners.ai_recommend',
      targetType: 'defense_schedule',
      targetId: scheduleId,
      remoteAddress: actor.remoteAddress,
      metadata: {
        recommendedExaminerUserIds: recommended.map(({ userId }) => userId),
        modelName: analysis.modelName,
      },
    })
  })

  return {
    scheduleId,
    defenseType: schedule.defenseType,
    requiredCount: examinerCount,
    modelName: analysis.modelName,
    notice: 'AI examiner recommendations exclude the project advisor (BR-4). Accept to assign or reject to pick manually.',
    recommended,
    candidates: ranked,
  }
}

export async function rejectExaminerRecommendation(scheduleId, body, filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const schedule = await repository.findDefenseSchedule(pool, scheduleId, departmentId)
  if (!schedule || schedule.status !== 'scheduled') throw new HttpError(404, 'Scheduled defense not found')

  await withTransaction(pool, async (connection) => {
    await recordAudit(connection, {
      userId: actor.id,
      action: 'defense_examiners.ai_recommendation_rejected',
      targetType: 'defense_schedule',
      targetId: scheduleId,
      remoteAddress: actor.remoteAddress,
      metadata: {
        departmentId,
        recommendedUserIds: body.recommendedUserIds ?? [],
        reason: body.reason || null,
      },
    })
  })
  return { scheduleId, rejected: true }
}

export async function assignExaminerWithAi(scheduleId, filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const [schedule, allCandidates] = await Promise.all([
    repository.findDefenseSchedule(pool, scheduleId, departmentId),
    repository.listExaminerCandidates(pool, departmentId),
  ])
  if (!schedule || schedule.status !== 'scheduled') throw new HttpError(404, 'Scheduled defense not found')
  const advisorIds = await repository.listGroupAdvisorIdentifiers(pool, schedule.groupId)
  const candidates = allCandidates.filter(
    (candidate) => !advisorIds.userIds.has(candidate.userId) && !advisorIds.emails.has(candidate.email),
  )
  const examinerCount = schedule.defenseType === 'final' ? 2 : 1
  if (candidates.length < examinerCount) {
    throw new HttpError(
      409,
      `At least ${examinerCount} eligible active examiners (who do not advise this group) are required`,
    )
  }
  const project = await repository.getApprovedProjectText(pool, schedule.groupId)
  if (!project) throw new HttpError(409, 'The project title must be approved before examiner assignment')
  const items = [
    { id: 'project', text: `${project.title}\n${project.description}` },
    ...candidates.map((candidate) => ({
      id: candidate.userId,
      text: `${candidate.title} ${candidate.specialization} ${candidate.interests}`.trim()
        || 'Graduation project examiner',
    })),
  ]
  const analysis = await analyzeSimilarity(
    items,
    candidates.map((candidate) => ({ leftId: 'project', rightId: candidate.userId })),
  )
  const scores = new Map(analysis.scores.map((entry) => [entry.rightId, entry.score]))
  const selected = selectAiExaminerCandidates(candidates, scores, examinerCount)
  if (selected.length !== examinerCount) {
    throw new HttpError(502, 'Could not rank enough active examiners for this defense')
  }
  await withTransaction(pool, async (connection) => {
    const currentSchedule = await repository.findDefenseSchedule(connection, scheduleId, departmentId, true)
    if (!currentSchedule || currentSchedule.status !== 'scheduled') {
      throw new HttpError(409, 'Defense schedule is no longer available for examiner assignment')
    }
    const examiners = await Promise.all(selected.map((candidate) =>
      repository.findExaminerInDepartment(connection, departmentId, candidate.userId, true),
    ))
    if (examiners.some((examiner) => !examiner?.isActive)) {
      throw new HttpError(409, 'A recommended examiner is no longer active in this department')
    }
    await repository.endScheduleExaminers(connection, scheduleId)
    for (const candidate of selected) {
      await repository.insertScheduleExaminer(connection, {
        id: randomUUID(),
        scheduleId,
        examinerUserId: candidate.userId,
        method: 'ai',
        assignedBy: actor.id,
      })
    }
    await recordAudit(connection, {
      userId: actor.id,
      action: 'defense_examiners.ai_assign',
      targetType: 'defense_schedule',
      targetId: scheduleId,
      remoteAddress: actor.remoteAddress,
      metadata: { examinerUserIds: selected.map(({ userId }) => userId), modelName: analysis.modelName },
    })
  })
  return {
    scheduleId,
    examiners: selected.map(({ userId, fullName }) => ({ userId, fullName })),
    modelName: analysis.modelName,
  }
}

export async function assignDefenseChairperson(scheduleId, examinerUserId, filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  await withTransaction(pool, async (connection) => {
    const schedule = await repository.findDefenseSchedule(connection, scheduleId, departmentId, true)
    if (!schedule || schedule.status !== 'scheduled') {
      throw new HttpError(404, 'Scheduled defense not found')
    }
    if (!await repository.findScheduleExaminer(connection, scheduleId, examinerUserId, true)) {
      throw new HttpError(400, 'The chairperson must be selected from the assigned examiners')
    }
    await repository.setScheduleChairperson(connection, scheduleId, examinerUserId)
    await recordAudit(connection, {
      userId: actor.id,
      action: 'defense_examiners.chairperson_assign',
      targetType: 'defense_schedule',
      targetId: scheduleId,
      remoteAddress: actor.remoteAddress,
      metadata: { examinerUserId },
    })
  })
}

export async function listExaminerDefenses(actor) {
  if (actor.role !== 'examiner') throw new HttpError(403, 'Examiner access is required')
  return repository.listExaminerDefenses(pool, actor.id)
}

export async function listAdvisorProjects(actor) {
  if (actor.role !== 'academic_advisor') throw new HttpError(403, 'Academic Advisor access is required')
  return repository.listAdvisorProjects(pool, actor.id)
}

export async function saveAdvisorMarks(groupId, data, actor) {
  if (actor.role !== 'academic_advisor') throw new HttpError(403, 'Academic Advisor access is required')
  await withTransaction(pool, async (connection) => {
    const group = await repository.findAdvisorGroup(connection, groupId, actor.id, true)
    if (!group) throw new HttpError(404, 'Active assigned project group not found')
    if (await repository.isAnyStudentResultLocked(
      connection,
      groupId,
      data.studentMarks.map((m) => m.studentUserId),
    )) {
      throw new HttpError(409, 'Final results for this group are locked; only the Department Head may modify locked results')
    }
    const students = await repository.listActiveGroupStudents(connection, groupId)
    const studentIds = new Set(students.map((student) => student.userId))
    if (data.studentMarks.some(({ studentUserId }) => !studentIds.has(studentUserId))) {
      throw new HttpError(400, 'Advisor marks can only be saved for active students in the assigned group')
    }

    for (const { studentUserId, mark } of data.studentMarks) {
      if (mark === null) {
        await repository.deleteAdvisorMark(connection, groupId, studentUserId, actor.id)
      } else {
        await repository.saveAdvisorMark(connection, {
          id: randomUUID(),
          groupId,
          studentUserId,
          advisorUserId: actor.id,
          mark,
        })
      }
    }
    await recordAudit(connection, {
      userId: actor.id,
      action: 'advisor_assessments.submit',
      targetType: 'student_group',
      targetId: groupId,
      remoteAddress: actor.remoteAddress,
      metadata: { studentCount: data.studentMarks.length },
    })
  })
  return { groupId, savedCount: data.studentMarks.filter(({ mark }) => mark !== null).length }
}

export async function listDepartmentResults(filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const [results, approvedRows] = await Promise.all([
    repository.listDepartmentResults(pool, departmentId),
    repository.listApprovedFinalResults(pool, departmentId),
  ])
  const approvedMap = new Map(
    approvedRows.map((row) => [`${row.groupId}:${row.studentUserId}`, row]),
  )

  return results.map(({ finalScheduleId, ...result }) => {
    const approved = approvedMap.get(`${result.groupId}:${result.studentUserId}`)
    const advisorMark = approved ? approved.advisorMark : result.advisorMark
    const examinerResults = approved
      ? [
        { mark: approved.examiner1Mark },
        { mark: approved.examiner2Mark },
      ]
      : result.examinerResults
    const calculatedTotal = calculateFinalResultTotal(
      advisorMark,
      examinerResults.map(({ mark }) => mark),
    )
    const totalMark = approved?.totalMark ?? calculatedTotal

    return {
      ...result,
      advisorMark,
      examinerResults,
      finalDefenseScheduled: Boolean(finalScheduleId),
      totalMark,
      isLocked: Boolean(approved?.isLocked),
      resultStatus: approved?.status ?? (calculatedTotal != null ? 'ready' : 'pending'),
      approvedAt: approved?.approvedAt ?? null,
      approvedByName: approved?.approvedByName ?? null,
      lastModifiedAt: approved?.lastModifiedAt ?? null,
      lastModifiedByName: approved?.lastModifiedByName ?? null,
      modificationReason: approved?.modificationReason ?? null,
    }
  })
}

export async function approveDepartmentResults(data, actor) {
  if (actor.role !== 'department_head') {
    throw new HttpError(403, 'Only a Department Head may approve final results')
  }
  const departmentId = assertDepartmentAccess(actor, data.departmentId)
  const rows = await listDepartmentResults({ departmentId }, actor)
  const targets = data.approveAllReady
    ? rows.filter((row) => !row.isLocked && row.totalMark != null)
    : rows.filter((row) => row.groupId === data.groupId && row.studentUserId === data.studentUserId)

  if (!targets.length) {
    throw new HttpError(409, 'No complete unlocked results are ready for approval')
  }

  const approved = []
  await withTransaction(pool, async (connection) => {
    for (const target of targets) {
      if (target.isLocked) continue
      const ex1 = target.examinerResults?.[0]?.mark ?? null
      const ex2 = target.examinerResults?.[1]?.mark ?? null
      if (target.advisorMark == null || ex1 == null || ex2 == null) {
        throw new HttpError(409, `Marks are incomplete for ${target.studentName}`)
      }
      const totalMark = calculateFinalResultTotal(target.advisorMark, [ex1, ex2])
      await repository.upsertApprovedFinalResult(connection, {
        id: randomUUID(),
        departmentId,
        groupId: target.groupId,
        studentUserId: target.studentUserId,
        advisorMark: target.advisorMark,
        examiner1Mark: ex1,
        examiner2Mark: ex2,
        totalMark,
        approvedBy: actor.id,
      })
      await notifyUsers(connection, [target.studentUserId], {
        category: 'result',
        title: 'Final project result approved',
        message: `Your final graduation project result (${totalMark}) has been approved by your Department Head.`,
        link: '/student/project/defense',
      })
      await recordAudit(connection, {
        userId: actor.id,
        action: 'project_results.approve',
        targetType: 'student_user',
        targetId: target.studentUserId,
        remoteAddress: actor.remoteAddress,
        metadata: {
          departmentId,
          groupId: target.groupId,
          advisorMark: target.advisorMark,
          examiner1Mark: ex1,
          examiner2Mark: ex2,
          totalMark,
        },
      })
      approved.push({ studentUserId: target.studentUserId, groupId: target.groupId, totalMark })
    }
  })
  return { approvedCount: approved.length, approved }
}

export async function overrideLockedResult(groupId, studentUserId, changes, actor) {
  if (actor.role !== 'department_head') {
    throw new HttpError(403, 'Only a Department Head may modify locked results')
  }
  const departmentId = assertDepartmentAccess(actor, changes.departmentId)
  const currentRows = await listDepartmentResults({ departmentId }, actor)
  const currentRow = currentRows.find(
    (row) => row.groupId === groupId && row.studentUserId === studentUserId,
  )
  if (!currentRow) throw new HttpError(404, 'Student result not found in this department')

  const nextAdvisor = changes.advisorMark !== undefined ? changes.advisorMark : currentRow.advisorMark
  const nextEx1 = changes.examiner1Mark !== undefined
    ? changes.examiner1Mark
    : (currentRow.examinerResults?.[0]?.mark ?? null)
  const nextEx2 = changes.examiner2Mark !== undefined
    ? changes.examiner2Mark
    : (currentRow.examinerResults?.[1]?.mark ?? null)
  const nextTotal = calculateFinalResultTotal(nextAdvisor, [nextEx1, nextEx2])

  await withTransaction(pool, async (connection) => {
    const existing = await repository.findFinalResult(connection, groupId, studentUserId, true)
    if (!existing) {
      await repository.upsertApprovedFinalResult(connection, {
        id: randomUUID(),
        departmentId,
        groupId,
        studentUserId,
        advisorMark: nextAdvisor,
        examiner1Mark: nextEx1,
        examiner2Mark: nextEx2,
        totalMark: nextTotal,
        approvedBy: actor.id,
      })
    }
    await repository.updateLockedFinalResult(connection, groupId, studentUserId, {
      advisorMark: nextAdvisor,
      examiner1Mark: nextEx1,
      examiner2Mark: nextEx2,
      totalMark: nextTotal,
      modifiedBy: actor.id,
      reason: changes.reason,
    })
    await notifyUsers(connection, [studentUserId], {
      category: 'result',
      title: 'Final result updated by Department Head',
      message: `Your Department Head updated your final result (total: ${nextTotal ?? 'pending'}).`,
      link: '/student/project/defense',
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_results.override',
      targetType: 'student_user',
      targetId: studentUserId,
      remoteAddress: actor.remoteAddress,
      metadata: {
        departmentId,
        groupId,
        previousTotal: currentRow.totalMark,
        newTotal: nextTotal,
        advisorMark: nextAdvisor,
        examiner1Mark: nextEx1,
        examiner2Mark: nextEx2,
        reason: changes.reason,
      },
    })
  })
  return { groupId, studentUserId, advisorMark: nextAdvisor, examiner1Mark: nextEx1, examiner2Mark: nextEx2, totalMark: nextTotal }
}

export async function exportDepartmentResultsWorkbook(filters, actor) {
  if (actor.role !== 'department_head') {
    throw new HttpError(403, 'Only a Department Head may export departmental results')
  }
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const results = await listDepartmentResults({ departmentId }, actor)

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AI-GPMS Werabe University'
  workbook.created = new Date()
  const sheet = workbook.addWorksheet('Final Results')

  sheet.columns = [
    { header: 'Group', key: 'groupName', width: 18 },
    { header: 'Student Name', key: 'studentName', width: 28 },
    { header: 'Project Title', key: 'title', width: 40 },
    { header: 'Advisor Mark', key: 'advisorMark', width: 15 },
    { header: 'Examiner 1', key: 'examiner1Mark', width: 15 },
    { header: 'Examiner 2', key: 'examiner2Mark', width: 15 },
    { header: 'Total Mark', key: 'totalMark', width: 15 },
    { header: 'Status', key: 'resultStatus', width: 14 },
    { header: 'Locked', key: 'isLocked', width: 10 },
    { header: 'Approved At', key: 'approvedAt', width: 22 },
    { header: 'Modification Reason', key: 'modificationReason', width: 32 },
  ]
  sheet.getRow(1).font = { bold: true }

  for (const row of results) {
    sheet.addRow({
      groupName: row.groupName ?? '',
      studentName: row.studentName ?? '',
      title: row.title ?? 'No approved project title',
      advisorMark: row.advisorMark ?? '',
      examiner1Mark: row.examinerResults?.[0]?.mark ?? '',
      examiner2Mark: row.examinerResults?.[1]?.mark ?? '',
      totalMark: row.totalMark ?? '',
      resultStatus: row.resultStatus,
      isLocked: row.isLocked ? 'Yes' : 'No',
      approvedAt: row.approvedAt ? new Date(row.approvedAt).toISOString() : '',
      modificationReason: row.modificationReason ?? '',
    })
  }

  await withTransaction(pool, async (connection) => {
    await recordAudit(connection, {
      userId: actor.id,
      action: 'project_results.export',
      targetType: 'department',
      targetId: departmentId,
      remoteAddress: actor.remoteAddress,
      metadata: { rowCount: results.length },
    })
  })

  const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
  return {
    buffer,
    filename: `final-project-results-${departmentId.slice(0, 8)}.xlsx`,
  }
}

export async function submitAssessment(scheduleId, data, actor) {
  if (actor.role !== 'examiner') throw new HttpError(403, 'Examiner access is required')
  await withTransaction(pool, async (connection) => {
    const schedule = await repository.findExaminerSchedule(connection, scheduleId, actor.id, true)
    if (!schedule || schedule.status === 'cancelled') {
      throw new HttpError(404, 'Active assigned defense not found')
    }
    if (await repository.isGroupAdvisor(connection, schedule.groupId, actor.id)) {
      throw new HttpError(409, 'An examiner cannot assess a project group they advise (BR-4)')
    }
    if (await repository.isAnyStudentResultLocked(connection, schedule.groupId)) {
      throw new HttpError(409, 'Final results for this group are locked; only the Department Head may modify locked results')
    }
    const members = await repository.listActiveGroupStudents(connection, schedule.groupId)
    const hasRevisionRequest = await collaborationRepository.hasRevisionRequiredAssessment(
      connection,
      schedule.groupId,
    )
    if (data.outcome === 'revision_required') {
      if (data.studentGrades?.length) {
        throw new HttpError(400, 'Do not submit final grades while requesting revisions')
      }
    } else {
      if (hasRevisionRequest
        && !await collaborationRepository.hasApprovedDefenseCorrection(connection, schedule.groupId)) {
        throw new HttpError(409, 'Approve a submitted defense correction before entering final grades')
      }
      if (members.length !== data.studentGrades?.length
        || members.some((member) => !data.studentGrades.some((grade) => grade.studentUserId === member.userId))) {
        throw new HttpError(400, 'Submit one grade for every active student in this group')
      }
    }
    await repository.saveAssessment(connection, {
      id: randomUUID(),
      scheduleId,
      examinerUserId: actor.id,
      outcome: data.outcome,
      comments: data.comments,
      studentGrades: data.studentGrades,
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'defense_assessments.submit',
      targetType: 'defense_schedule',
      targetId: scheduleId,
      remoteAddress: actor.remoteAddress,
      metadata: { outcome: data.outcome },
    })
  })
}

export async function listStudentDefenses(actor) {
  if (actor.role !== 'student') throw new HttpError(403, 'Student access is required')
  const groups = await repository.listStudentGroups(pool, actor.id)
  const groupIds = groups.map((group) => group.groupId)
  return collaborationRepository.listStudentDefenseSchedules(pool, groupIds, actor.id)
}

export async function getDepartmentReport(filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const [summary, projects, similarity] = await Promise.all([
    repository.getDepartmentReport(pool, departmentId),
    repository.listDepartmentGroups(pool, departmentId),
    repository.listSimilarityAnalyses(pool, departmentId, 1),
  ])
  const projectSummary = Object.fromEntries(
    Object.entries(summary).map(([key, value]) => [key, Number(value)]),
  )
  return {
    summary: projectSummary,
    projects,
    latestSimilarityAnalysis: similarity[0] ?? null,
  }
}

export async function getDepartmentDashboardStats(filters, actor) {
  const departmentId = assertDepartmentAccess(actor, filters.departmentId)
  const summary = await repository.getDepartmentReport(pool, departmentId)
  return Object.fromEntries(
    Object.entries(summary).map(([key, value]) => [key, Number(value)]),
  )
}
