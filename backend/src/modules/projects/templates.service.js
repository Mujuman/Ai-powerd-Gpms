import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, open, readFile, rm, unlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { pool } from '../../database/pool.js'
import { withTransaction } from '../../database/transaction.js'
import { HttpError } from '../../utils/http-error.js'
import { recordAudit } from '../audit/audit.repository.js'
import { extractTemplateProfile } from './ai-client.js'
import * as repository from './templates.repository.js'

const execFileAsync = promisify(execFile)

const TEMPLATE_STORAGE_ROOT = path.resolve(
  process.env.TEMPLATE_DOCUMENT_ROOT
    ?? path.resolve(import.meta.dirname, '../../../storage/templates'),
)

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const TEMPLATE_SIGNATURE_RULES = [
  {
    extension: '.pdf',
    mimeTypes: new Set(['application/pdf']),
    normalizedMimeType: 'application/pdf',
    signature: Buffer.from('%PDF-'),
  },
  {
    extension: '.docx',
    mimeTypes: new Set([
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/octet-stream',
    ]),
    normalizedMimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    signature: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  },
  {
    extension: '.doc',
    mimeTypes: new Set(['application/msword', 'application/octet-stream']),
    normalizedMimeType: 'application/msword',
    signature: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  },
]

function safeFilename(filename) {
  const leafName = path.basename(String(filename ?? '').replace(/\\/g, '/'))
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
  return leafName.slice(0, 255) || 'department-template'
}

async function resolveDepartmentHeadScope(actor, requestedDepartmentId) {
  if (actor.role !== 'department_head') {
    throw new HttpError(403, 'Only a Department Head may manage department templates')
  }
  const depts = Array.isArray(actor.departments) ? actor.departments : []
  if (requestedDepartmentId) {
    if (!depts.some((d) => d.id === requestedDepartmentId)) {
      throw new HttpError(403, 'You may only manage templates for your assigned departments')
    }
    return requestedDepartmentId
  }
  if (depts.length === 1) return depts[0].id
  if (depts.length === 0) {
    throw new HttpError(403, 'No department assignment was found for this Department Head')
  }
  throw new HttpError(400, 'Select one of your assigned departments')
}

async function findLibreOfficeBinary() {
  const candidates = [
    process.env.LIBREOFFICE_PATH,
    'soffice',
    'libreoffice',
    'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
    'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      try {
        await access(candidate)
        return candidate
      } catch {
        continue
      }
    }
    try {
      const lookupCmd = process.platform === 'win32' ? 'where' : 'which'
      const { stdout } = await execFileAsync(lookupCmd, [candidate], { timeout: 5000 })
      const resolved = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean)
      if (resolved) return resolved
    } catch {
      continue
    }
  }
  return null
}

async function convertLegacyDocToDocx(buffer, originalName) {
  const sofficePath = await findLibreOfficeBinary()
  if (!sofficePath) {
    throw new HttpError(
      400,
      'Legacy .doc conversion requires LibreOffice (soffice) on the server. Save the template as .docx or .pdf and upload again.',
    )
  }

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'ai-gpms-doc-'))
  try {
    const baseName = path.basename(originalName, '.doc').replace(/[^a-zA-Z0-9._-]+/g, '_') || 'template'
    const inputPath = path.join(tempDir, `${baseName}.doc`)
    const outHandle = await open(inputPath, 'wx')
    try {
      await outHandle.writeFile(buffer)
    } finally {
      await outHandle.close()
    }

    await execFileAsync(
      sofficePath,
      ['--headless', '--convert-to', 'docx', '--outdir', tempDir, inputPath],
      { timeout: 60000 },
    )
    const convertedPath = path.join(tempDir, `${baseName}.docx`)
    const convertedBuffer = await readFile(convertedPath)
    if (!convertedBuffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
      throw new HttpError(400, 'Converted .doc template did not produce a valid .docx archive')
    }
    return {
      buffer: convertedBuffer,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      filename: `${path.basename(originalName, path.extname(originalName))}.docx`,
      convertedFromDoc: true,
    }
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(
      400,
      'Could not convert legacy .doc file to .docx. Please convert it to .docx or .pdf before uploading.',
    )
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
}

export async function prepareUploadedTemplateFile(file) {
  if (!file) {
    throw new HttpError(400, 'Select a PDF, DOCX, or DOC template file to upload')
  }
  const cleanName = safeFilename(file.originalname)
  const ext = path.extname(cleanName).toLocaleLowerCase()
  const rule = TEMPLATE_SIGNATURE_RULES.find((entry) => entry.extension === ext)
  if (!rule) {
    throw new HttpError(400, 'Only .pdf, .docx, and .doc template files are supported')
  }
  if (!Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new HttpError(400, 'Uploaded template file cannot be empty')
  }
  if (file.mimetype && !rule.mimeTypes.has(file.mimetype)) {
    throw new HttpError(400, `Uploaded file MIME type (${file.mimetype}) does not match ${ext}`)
  }
  if (!file.buffer.subarray(0, rule.signature.length).equals(rule.signature)) {
    throw new HttpError(400, `File contents do not match a valid ${ext} template`)
  }

  if (ext === '.doc') {
    return convertLegacyDocToDocx(file.buffer, cleanName)
  }

  return {
    buffer: file.buffer,
    mimeType: rule.normalizedMimeType,
    filename: cleanName,
    convertedFromDoc: false,
  }
}

function deriveTemplateSummary(profile) {
  const headings = Array.isArray(profile?.headings) ? profile.headings : []
  const requiredElements = Array.isArray(profile?.requiredElements) ? profile.requiredElements : []
  const sectionLabels = [
    ...requiredElements.filter((el) => el.required).map((el) => el.label),
    ...headings.filter((h) => h.required !== false).map((h) => h.text),
  ]
  const uniqueSections = [...new Set(sectionLabels.map((s) => String(s).trim()).filter(Boolean))].slice(0, 50)
  const minWordCount = Number(profile?.limits?.statedMinWords ?? 0) || 0
  const maxWordCount = profile?.limits?.statedMaxWords != null
    ? Number(profile.limits.statedMaxWords)
    : null
  return {
    requiredSections: uniqueSections,
    minWordCount,
    maxWordCount,
  }
}

async function storeTemplateFile(storageKey, buffer) {
  await mkdir(TEMPLATE_STORAGE_ROOT, { recursive: true })
  const targetPath = path.resolve(TEMPLATE_STORAGE_ROOT, storageKey)
  const handle = await open(targetPath, 'wx', 0o600)
  try {
    await handle.writeFile(buffer)
  } finally {
    await handle.close()
  }
  return targetPath
}

async function removeTemplateFileIfExists(storageKey) {
  if (!storageKey || !UUID_REGEX.test(storageKey)) return
  try {
    await unlink(path.resolve(TEMPLATE_STORAGE_ROOT, storageKey))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

export async function listTemplates(query, actor) {
  const departmentId = await resolveDepartmentHeadScope(actor, query.departmentId)
  return repository.listTemplates(pool, departmentId, query.category ?? null)
}

export async function uploadTemplate(data, file, actor) {
  const departmentId = await resolveDepartmentHeadScope(actor, data.departmentId)
  const prepared = await prepareUploadedTemplateFile(file)
  const storageKey = randomUUID()
  const id = randomUUID()

  await storeTemplateFile(storageKey, prepared.buffer)

  let extracted
  try {
    extracted = await extractTemplateProfile({
      filename: prepared.filename,
      contentBase64: prepared.buffer.toString('base64'),
      documentCategory: data.documentCategory,
    })
  } catch (error) {
    await removeTemplateFileIfExists(storageKey)
    throw error
  }

  const profile = extracted?.profile ?? {}
  const derived = deriveTemplateSummary(profile)

  try {
    await withTransaction(pool, async (connection) => {
      const version = await repository.getNextTemplateVersion(
        connection,
        departmentId,
        data.documentCategory,
      )
      await repository.insertUploadedTemplate(connection, {
        id,
        departmentId,
        documentCategory: data.documentCategory,
        version,
        title: data.title,
        description: data.description || null,
        originalFilename: prepared.filename,
        mimeType: prepared.mimeType,
        sizeBytes: prepared.buffer.length,
        storageKey,
        requiredSections: derived.requiredSections,
        minWordCount: derived.minWordCount,
        maxWordCount: derived.maxWordCount,
        allowedExtensions: ['pdf', 'docx'],
        requireHeadings: true,
        extractedProfile: profile,
        createdBy: actor.id,
      })

      await recordAudit(connection, {
        userId: actor.id,
        action: 'document_templates.upload',
        targetType: 'document_template',
        targetId: id,
        remoteAddress: actor.remoteAddress,
        metadata: {
          departmentId,
          documentCategory: data.documentCategory,
          version,
          title: data.title,
          originalFilename: prepared.filename,
          convertedFromDoc: prepared.convertedFromDoc,
        },
      })
    })
  } catch (error) {
    await removeTemplateFileIfExists(storageKey)
    throw error
  }

  return repository.findTemplateById(pool, id)
}

export async function confirmTemplateProfile(templateId, payload, actor) {
  if (actor.role !== 'department_head') {
    throw new HttpError(403, 'Only a Department Head may confirm template rules')
  }
  const existing = await repository.findTemplateById(pool, templateId)
  if (!existing) throw new HttpError(404, 'Document template not found')
  await resolveDepartmentHeadScope(actor, existing.departmentId)

  const minWords = payload.confirmedProfile?.limits?.statedMinWords
  const maxWords = payload.confirmedProfile?.limits?.statedMaxWords
  if (minWords != null && maxWords != null && maxWords < minWords) {
    throw new HttpError(400, 'Maximum word limit must be greater than or equal to minimum word limit')
  }
  const minPages = payload.confirmedProfile?.limits?.statedMinPages
  const maxPages = payload.confirmedProfile?.limits?.statedMaxPages
  if (minPages != null && maxPages != null && maxPages < minPages) {
    throw new HttpError(400, 'Maximum page limit must be greater than or equal to minimum page limit')
  }

  const derived = deriveTemplateSummary(payload.confirmedProfile)
  await withTransaction(pool, async (connection) => {
    await repository.confirmTemplateProfile(connection, templateId, {
      title: payload.title,
      description: payload.description,
      confirmedProfile: payload.confirmedProfile,
      confirmedBy: actor.id,
      ...derived,
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'document_templates.confirm_profile',
      targetType: 'document_template',
      targetId: templateId,
      remoteAddress: actor.remoteAddress,
      metadata: {
        departmentId: existing.departmentId,
        documentCategory: existing.documentCategory,
        version: existing.version,
        headingCount: payload.confirmedProfile.headings.length,
        requiredElementsCount: payload.confirmedProfile.requiredElements.filter((e) => e.required).length,
      },
    })
  })

  return repository.findTemplateById(pool, templateId)
}

export async function activateTemplate(templateId, actor) {
  if (actor.role !== 'department_head') {
    throw new HttpError(403, 'Only a Department Head may activate department templates')
  }
  const existing = await repository.findTemplateById(pool, templateId)
  if (!existing) throw new HttpError(404, 'Document template not found')
  await resolveDepartmentHeadScope(actor, existing.departmentId)

  if (!existing.confirmedProfile) {
    throw new HttpError(
      400,
      'Review and confirm the extracted template rules before activating this version',
    )
  }

  await withTransaction(pool, async (connection) => {
    await repository.activateTemplateVersion(connection, {
      templateId,
      departmentId: existing.departmentId,
      documentCategory: existing.documentCategory,
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'document_templates.activate',
      targetType: 'document_template',
      targetId: templateId,
      remoteAddress: actor.remoteAddress,
      metadata: {
        departmentId: existing.departmentId,
        documentCategory: existing.documentCategory,
        version: existing.version,
        title: existing.title,
      },
    })
  })

  return repository.findTemplateById(pool, templateId)
}

export async function listActiveTemplateFiles(query, actor) {
  let departmentId = null
  if (actor.role === 'student') {
    const [rows] = await pool.execute(
      'SELECT department_id AS departmentId FROM student_profiles WHERE user_id = ? LIMIT 1',
      [actor.id],
    )
    departmentId = rows[0]?.departmentId ?? null
    if (!departmentId) return []
    if (query.departmentId && query.departmentId !== departmentId) {
      throw new HttpError(403, 'You may only view active templates for your own department')
    }
  } else if (actor.role === 'department_head' || actor.role === 'academic_advisor') {
    const depts = Array.isArray(actor.departments) ? actor.departments : []
    if (query.departmentId) {
      if (!depts.some((d) => d.id === query.departmentId)) {
        throw new HttpError(403, 'You may only view templates for your assigned departments')
      }
      departmentId = query.departmentId
    } else if (depts.length > 0) {
      departmentId = depts[0].id
    } else {
      return []
    }
  } else {
    throw new HttpError(403, 'Access denied')
  }

  return repository.listActiveTemplateFiles(pool, departmentId)
}

export async function downloadTemplateFile(templateId, actor) {
  if (!['department_head', 'student', 'academic_advisor'].includes(actor.role)) {
    throw new HttpError(403, 'Access denied')
  }
  const existing = await repository.findTemplateById(pool, templateId)
  if (!existing) throw new HttpError(404, 'Document template not found')

  if (actor.role === 'department_head') {
    await resolveDepartmentHeadScope(actor, existing.departmentId)
  } else {
    if (!existing.isActive || existing.status !== 'active') {
      throw new HttpError(403, 'Only active department template files may be downloaded')
    }
    if (actor.role === 'student') {
      const [rows] = await pool.execute(
        'SELECT department_id AS departmentId FROM student_profiles WHERE user_id = ? LIMIT 1',
        [actor.id],
      )
      if (!rows[0]?.departmentId || rows[0].departmentId !== existing.departmentId) {
        throw new HttpError(403, 'You may only download active templates for your own department')
      }
    } else {
      const depts = Array.isArray(actor.departments) ? actor.departments : []
      if (!depts.some((d) => d.id === existing.departmentId)) {
        throw new HttpError(403, 'You may only download active templates for your assigned departments')
      }
    }
  }

  if (!existing.storageKey || !UUID_REGEX.test(existing.storageKey)) {
    throw new HttpError(404, 'No uploaded template file is attached to this record')
  }

  const filePath = path.resolve(TEMPLATE_STORAGE_ROOT, existing.storageKey)
  if (!filePath.startsWith(TEMPLATE_STORAGE_ROOT + path.sep)) {
    throw new HttpError(400, 'Invalid template storage key')
  }
  const buffer = await readFile(filePath).catch(() => {
    throw new HttpError(404, 'Template file could not be found in protected storage')
  })

  return {
    buffer,
    filename: existing.originalFilename || `${existing.title}.docx`,
    mimeType: existing.mimeType || 'application/octet-stream',
  }
}

export async function deleteTemplate(templateId, actor) {
  if (actor.role !== 'department_head') {
    throw new HttpError(403, 'Only a Department Head may delete document templates')
  }
  const existing = await repository.findTemplateById(pool, templateId)
  if (!existing) throw new HttpError(404, 'Document template not found')
  await resolveDepartmentHeadScope(actor, existing.departmentId)
  if (existing.isActive) {
    throw new HttpError(409, 'Activate another version before deleting the currently active template')
  }

  await withTransaction(pool, async (connection) => {
    await repository.deleteTemplate(connection, templateId)
    await recordAudit(connection, {
      userId: actor.id,
      action: 'document_templates.delete',
      targetType: 'document_template',
      targetId: templateId,
      remoteAddress: actor.remoteAddress,
      metadata: {
        departmentId: existing.departmentId,
        documentCategory: existing.documentCategory,
        version: existing.version,
        title: existing.title,
      },
    })
  })

  await removeTemplateFileIfExists(existing.storageKey)
  return { deleted: true, templateId }
}
