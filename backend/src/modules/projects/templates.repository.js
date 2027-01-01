function parseJson(value, fallback) {
  if (typeof value !== 'string') return value ?? fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function mapTemplateRow(row) {
  if (!row) return null
  return {
    ...row,
    version: Number(row.version ?? 1),
    sizeBytes: row.sizeBytes != null ? Number(row.sizeBytes) : null,
    requireHeadings: Boolean(row.requireHeadings),
    isActive: Boolean(row.isActive),
    requiredSections: parseJson(row.requiredSections, []),
    allowedExtensions: parseJson(row.allowedExtensions, ['pdf', 'docx']),
    extractedProfile: parseJson(row.extractedProfile, null),
    confirmedProfile: parseJson(row.confirmedProfile, null),
  }
}

const TEMPLATE_SELECT = `
  t.id, t.department_id AS departmentId, t.document_category AS documentCategory,
  t.version, t.title, t.description,
  t.original_filename AS originalFilename, t.mime_type AS mimeType,
  t.size_bytes AS sizeBytes, t.storage_key AS storageKey,
  t.required_sections_json AS requiredSections,
  t.min_word_count AS minWordCount, t.max_word_count AS maxWordCount,
  t.allowed_extensions_json AS allowedExtensions,
  t.require_headings AS requireHeadings, t.is_active AS isActive, t.status,
  t.extracted_profile_json AS extractedProfile,
  t.confirmed_profile_json AS confirmedProfile,
  t.created_by AS createdBy, creator.full_name AS createdByName,
  t.confirmed_by AS confirmedBy, confirmer.full_name AS confirmedByName,
  t.confirmed_at AS confirmedAt,
  t.created_at AS createdAt, t.updated_at AS updatedAt
`

export async function listTemplates(connection, departmentId, category = null) {
  const clauses = ['t.department_id = ?']
  const params = [departmentId]
  if (category) {
    clauses.push('t.document_category = ?')
    params.push(category)
  }
  const [rows] = await connection.execute(
    `SELECT ${TEMPLATE_SELECT}
       FROM document_templates t
       LEFT JOIN users creator ON creator.id = t.created_by
       LEFT JOIN users confirmer ON confirmer.id = t.confirmed_by
      WHERE ${clauses.join(' AND ')}
      ORDER BY t.document_category ASC, t.is_active DESC, t.version DESC, t.updated_at DESC`,
    params,
  )
  return rows.map(mapTemplateRow)
}

export async function listActiveTemplateFiles(connection, departmentId) {
  const [rows] = await connection.execute(
    `SELECT t.id, t.department_id AS departmentId, t.document_category AS documentCategory,
            t.version, t.title, t.description,
            t.original_filename AS originalFilename, t.mime_type AS mimeType,
            t.size_bytes AS sizeBytes, t.updated_at AS updatedAt
       FROM document_templates t
      WHERE t.department_id = ?
        AND t.is_active = TRUE
        AND t.status = 'active'
        AND t.storage_key IS NOT NULL
      ORDER BY t.document_category ASC, t.updated_at DESC`,
    [departmentId],
  )
  return rows.map((row) => ({
    ...row,
    version: Number(row.version ?? 1),
    sizeBytes: row.sizeBytes != null ? Number(row.sizeBytes) : null,
  }))
}

export async function findTemplateById(connection, templateId) {
  const [rows] = await connection.execute(
    `SELECT ${TEMPLATE_SELECT}
       FROM document_templates t
       LEFT JOIN users creator ON creator.id = t.created_by
       LEFT JOIN users confirmer ON confirmer.id = t.confirmed_by
      WHERE t.id = ?
      LIMIT 1`,
    [templateId],
  )
  return mapTemplateRow(rows[0])
}

export async function findActiveTemplateForCategory(connection, departmentId, category) {
  const [rows] = await connection.execute(
    `SELECT ${TEMPLATE_SELECT}
       FROM document_templates t
       LEFT JOIN users creator ON creator.id = t.created_by
       LEFT JOIN users confirmer ON confirmer.id = t.confirmed_by
      WHERE t.department_id = ?
        AND t.document_category = ?
        AND t.is_active = TRUE
        AND t.status = 'active'
      ORDER BY t.version DESC, t.updated_at DESC
      LIMIT 1`,
    [departmentId, category],
  )
  return mapTemplateRow(rows[0])
}

export async function getNextTemplateVersion(connection, departmentId, documentCategory) {
  const [rows] = await connection.execute(
    `SELECT COALESCE(MAX(version), 0) + 1 AS nextVersion
       FROM document_templates
      WHERE department_id = ? AND document_category = ?`,
    [departmentId, documentCategory],
  )
  return Number(rows[0]?.nextVersion ?? 1)
}

export async function insertUploadedTemplate(connection, template) {
  await connection.execute(
    `INSERT INTO document_templates
       (id, department_id, document_category, version, title, description,
        original_filename, mime_type, size_bytes, storage_key,
        required_sections_json, min_word_count, max_word_count,
        allowed_extensions_json, require_headings, is_active, status,
        extracted_profile_json, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE, 'draft', ?, ?)`,
    [
      template.id,
      template.departmentId,
      template.documentCategory,
      template.version,
      template.title,
      template.description || null,
      template.originalFilename,
      template.mimeType,
      template.sizeBytes,
      template.storageKey,
      JSON.stringify(template.requiredSections ?? []),
      template.minWordCount ?? 0,
      template.maxWordCount ?? null,
      JSON.stringify(template.allowedExtensions ?? ['pdf', 'docx']),
      template.requireHeadings ?? true,
      JSON.stringify(template.extractedProfile),
      template.createdBy,
    ],
  )
}

export async function confirmTemplateProfile(connection, templateId, payload) {
  const assignments = [
    'confirmed_profile_json = ?',
    'confirmed_by = ?',
    'confirmed_at = CURRENT_TIMESTAMP(3)',
    "status = CASE WHEN is_active = TRUE THEN 'active' ELSE 'confirmed' END",
    'required_sections_json = ?',
    'min_word_count = ?',
    'max_word_count = ?',
  ]
  const params = [
    JSON.stringify(payload.confirmedProfile),
    payload.confirmedBy,
    JSON.stringify(payload.requiredSections ?? []),
    payload.minWordCount ?? 0,
    payload.maxWordCount ?? null,
  ]
  if (payload.title !== undefined) {
    assignments.push('title = ?')
    params.push(payload.title)
  }
  if (payload.description !== undefined) {
    assignments.push('description = ?')
    params.push(payload.description)
  }
  params.push(templateId)

  await connection.execute(
    `UPDATE document_templates
        SET ${assignments.join(', ')}
      WHERE id = ?`,
    params,
  )
}

export async function activateTemplateVersion(connection, { templateId, departmentId, documentCategory }) {
  await connection.execute(
    `UPDATE document_templates
        SET is_active = FALSE,
            status = CASE WHEN confirmed_profile_json IS NOT NULL THEN 'confirmed' ELSE 'archived' END
      WHERE department_id = ?
        AND document_category = ?
        AND id <> ?
        AND is_active = TRUE`,
    [departmentId, documentCategory, templateId],
  )
  await connection.execute(
    `UPDATE document_templates
        SET is_active = TRUE,
            status = 'active'
      WHERE id = ?`,
    [templateId],
  )
}

export async function deleteTemplate(connection, templateId) {
  await connection.execute('DELETE FROM document_templates WHERE id = ?', [templateId])
}
