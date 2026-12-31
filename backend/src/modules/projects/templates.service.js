import { randomUUID } from 'node:crypto'
import { pool } from '../../database/pool.js'
import { withTransaction } from '../../database/transaction.js'
import { HttpError } from '../../utils/http-error.js'
import { recordAudit } from '../audit/audit.repository.js'
import * as repository from './templates.repository.js'

async function resolveTemplateDepartment(actor, requestedDepartmentId) {
  if (actor.role === 'department_head') {
    const depts = Array.isArray(actor.departments) ? actor.departments : []
    if (requestedDepartmentId) {
      if (!depts.some((d) => d.id === requestedDepartmentId)) {
        throw new HttpError(403, 'You may only manage templates for your assigned departments')
      }
      return requestedDepartmentId
    }
    if (depts.length !== 1) throw new HttpError(400, 'Select one of your assigned departments')
    return depts[0].id
  }

  if (actor.role === 'student') {
    const [rows] = await pool.execute(
      'SELECT department_id AS departmentId FROM student_profiles WHERE user_id = ? LIMIT 1',
      [actor.id],
    )
    const deptId = requestedDepartmentId || rows[0]?.departmentId
    if (!deptId) throw new HttpError(404, 'Department not found for student')
    return deptId
  }

  if (actor.role === 'academic_advisor' || actor.role === 'examiner') {
    const depts = Array.isArray(actor.departments) ? actor.departments : []
    if (requestedDepartmentId) {
      if (!depts.some((d) => d.id === requestedDepartmentId)) {
        throw new HttpError(403, 'You may only view templates in your assigned departments')
      }
      return requestedDepartmentId
    }
    if (depts.length >= 1) return depts[0].id
    throw new HttpError(400, 'departmentId is required')
  }

  throw new HttpError(403, 'Access denied')
}

export async function listTemplates(query, actor) {
  const departmentId = await resolveTemplateDepartment(actor, query.departmentId)
  const activeOnly = actor.role !== 'department_head'
  return repository.listTemplates(pool, departmentId, query.category ?? null, activeOnly)
}

export async function createTemplate(data, actor) {
  if (actor.role !== 'department_head') {
    throw new HttpError(403, 'Only a Department Head may create document templates')
  }
  const departmentId = await resolveTemplateDepartment(actor, data.departmentId)
  const id = randomUUID()
  await withTransaction(pool, async (connection) => {
    await repository.insertTemplate(connection, {
      ...data,
      id,
      departmentId,
      createdBy: actor.id,
    })
    await recordAudit(connection, {
      userId: actor.id,
      action: 'document_templates.create',
      targetType: 'document_template',
      targetId: id,
      remoteAddress: actor.remoteAddress,
      metadata: { departmentId, documentCategory: data.documentCategory, title: data.title },
    })
  })
  return repository.findTemplateById(pool, id)
}

export async function updateTemplate(templateId, changes, actor) {
  if (actor.role !== 'department_head') {
    throw new HttpError(403, 'Only a Department Head may update document templates')
  }
  const existing = await repository.findTemplateById(pool, templateId)
  if (!existing) throw new HttpError(404, 'Document template not found')
  await resolveTemplateDepartment(actor, existing.departmentId)

  const nextMin = changes.minWordCount ?? existing.minWordCount
  const nextMax = changes.maxWordCount !== undefined ? changes.maxWordCount : existing.maxWordCount
  if (nextMax != null && nextMax < nextMin) {
    throw new HttpError(400, 'Maximum word count must be greater than or equal to minimum word count')
  }

  await withTransaction(pool, async (connection) => {
    await repository.updateTemplate(connection, templateId, changes)
    await recordAudit(connection, {
      userId: actor.id,
      action: 'document_templates.update',
      targetType: 'document_template',
      targetId: templateId,
      remoteAddress: actor.remoteAddress,
      metadata: { changedFields: Object.keys(changes) },
    })
  })
  return repository.findTemplateById(pool, templateId)
}

export async function deleteTemplate(templateId, actor) {
  if (actor.role !== 'department_head') {
    throw new HttpError(403, 'Only a Department Head may delete document templates')
  }
  const existing = await repository.findTemplateById(pool, templateId)
  if (!existing) throw new HttpError(404, 'Document template not found')
  await resolveTemplateDepartment(actor, existing.departmentId)

  await withTransaction(pool, async (connection) => {
    await repository.deleteTemplate(connection, templateId)
    await recordAudit(connection, {
      userId: actor.id,
      action: 'document_templates.delete',
      targetType: 'document_template',
      targetId: templateId,
      remoteAddress: actor.remoteAddress,
      metadata: { departmentId: existing.departmentId, title: existing.title },
    })
  })
  return { id: templateId, deleted: true }
}
