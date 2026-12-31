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
    requireHeadings: Boolean(row.requireHeadings),
    isActive: Boolean(row.isActive),
    requiredSections: parseJson(row.requiredSections, []),
    allowedExtensions: parseJson(row.allowedExtensions, ['pdf', 'docx']),
  }
}

export async function listTemplates(connection, departmentId, category = null, activeOnly = false) {
  const clauses = ['department_id = ?']
  const params = [departmentId]
  if (category) {
    clauses.push('document_category = ?')
    params.push(category)
  }
  if (activeOnly) {
    clauses.push('is_active = TRUE')
  }
  const [rows] = await connection.execute(
    `SELECT id, department_id AS departmentId, document_category AS documentCategory,
            title, description, required_sections_json AS requiredSections,
            min_word_count AS minWordCount, max_word_count AS maxWordCount,
            allowed_extensions_json AS allowedExtensions,
            require_headings AS requireHeadings, is_active AS isActive,
            created_at AS createdAt, updated_at AS updatedAt
       FROM document_templates
      WHERE ${clauses.join(' AND ')}
      ORDER BY is_active DESC, document_category ASC, updated_at DESC`,
    params,
  )
  return rows.map(mapTemplateRow)
}

export async function findTemplateById(connection, templateId) {
  const [rows] = await connection.execute(
    `SELECT id, department_id AS departmentId, document_category AS documentCategory,
            title, description, required_sections_json AS requiredSections,
            min_word_count AS minWordCount, max_word_count AS maxWordCount,
            allowed_extensions_json AS allowedExtensions,
            require_headings AS requireHeadings, is_active AS isActive
       FROM document_templates
      WHERE id = ?
      LIMIT 1`,
    [templateId],
  )
  return mapTemplateRow(rows[0])
}

export async function findActiveTemplateForCategory(connection, departmentId, category) {
  const [rows] = await connection.execute(
    `SELECT id, department_id AS departmentId, document_category AS documentCategory,
            title, description, required_sections_json AS requiredSections,
            min_word_count AS minWordCount, max_word_count AS maxWordCount,
            allowed_extensions_json AS allowedExtensions,
            require_headings AS requireHeadings, is_active AS isActive
       FROM document_templates
      WHERE department_id = ? AND document_category = ? AND is_active = TRUE
      ORDER BY updated_at DESC
      LIMIT 1`,
    [departmentId, category],
  )
  return mapTemplateRow(rows[0])
}

export async function insertTemplate(connection, template) {
  await connection.execute(
    `INSERT INTO document_templates
       (id, department_id, document_category, title, description,
        required_sections_json, min_word_count, max_word_count,
        allowed_extensions_json, require_headings, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      template.id,
      template.departmentId,
      template.documentCategory,
      template.title,
      template.description || null,
      JSON.stringify(template.requiredSections),
      template.minWordCount,
      template.maxWordCount ?? null,
      JSON.stringify(template.allowedExtensions),
      template.requireHeadings,
      template.createdBy,
    ],
  )
}

export async function updateTemplate(connection, templateId, changes) {
  const columns = []
  const params = []
  const fieldMap = {
    title: ['title', (v) => v],
    description: ['description', (v) => v || null],
    requiredSections: ['required_sections_json', (v) => JSON.stringify(v)],
    minWordCount: ['min_word_count', (v) => v],
    maxWordCount: ['max_word_count', (v) => v ?? null],
    allowedExtensions: ['allowed_extensions_json', (v) => JSON.stringify(v)],
    requireHeadings: ['require_headings', (v) => Boolean(v)],
    isActive: ['is_active', (v) => Boolean(v)],
  }
  for (const [key, [column, transform]] of Object.entries(fieldMap)) {
    if (changes[key] !== undefined) {
      columns.push(`${column} = ?`)
      params.push(transform(changes[key]))
    }
  }
  if (!columns.length) return
  params.push(templateId)
  await connection.execute(
    `UPDATE document_templates SET ${columns.join(', ')} WHERE id = ?`,
    params,
  )
}

export async function deleteTemplate(connection, templateId) {
  const [result] = await connection.execute(
    'DELETE FROM document_templates WHERE id = ?',
    [templateId],
  )
  return result.affectedRows > 0
}
