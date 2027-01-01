async function ensureColumn(connection, tableName, columnName, alterSql) {
  const [rows] = await connection.execute(
    `SELECT COUNT(*) AS columnCount
       FROM information_schema.columns
      WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
    [tableName, columnName],
  )
  if (Number(rows[0]?.columnCount ?? 0) === 0) {
    await connection.query(alterSql)
  }
}

async function ensureIndex(connection, tableName, indexName, createSql) {
  const [rows] = await connection.execute(
    `SELECT COUNT(*) AS idxCount
       FROM information_schema.statistics
      WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?`,
    [tableName, indexName],
  )
  if (Number(rows[0]?.idxCount ?? 0) === 0) {
    await connection.query(createSql)
  }
}

async function ensureConstraint(connection, tableName, constraintName, alterSql) {
  const [rows] = await connection.execute(
    `SELECT COUNT(*) AS fkCount
       FROM information_schema.table_constraints
      WHERE table_schema = DATABASE() AND table_name = ? AND constraint_name = ?`,
    [tableName, constraintName],
  )
  if (Number(rows[0]?.fkCount ?? 0) === 0) {
    await connection.query(alterSql)
  }
}

export async function up(connection) {
  await ensureColumn(
    connection,
    'document_templates',
    'version',
    'ALTER TABLE document_templates ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1 AFTER document_category',
  )
  await ensureColumn(
    connection,
    'document_templates',
    'original_filename',
    'ALTER TABLE document_templates ADD COLUMN original_filename VARCHAR(255) NULL AFTER description',
  )
  await ensureColumn(
    connection,
    'document_templates',
    'mime_type',
    'ALTER TABLE document_templates ADD COLUMN mime_type VARCHAR(160) NULL AFTER original_filename',
  )
  await ensureColumn(
    connection,
    'document_templates',
    'size_bytes',
    'ALTER TABLE document_templates ADD COLUMN size_bytes BIGINT UNSIGNED NULL AFTER mime_type',
  )
  await ensureColumn(
    connection,
    'document_templates',
    'storage_key',
    'ALTER TABLE document_templates ADD COLUMN storage_key VARCHAR(255) NULL AFTER size_bytes',
  )
  await ensureColumn(
    connection,
    'document_templates',
    'status',
    "ALTER TABLE document_templates ADD COLUMN status ENUM('draft', 'confirmed', 'active', 'archived') NOT NULL DEFAULT 'draft' AFTER is_active",
  )
  await ensureColumn(
    connection,
    'document_templates',
    'extracted_profile_json',
    'ALTER TABLE document_templates ADD COLUMN extracted_profile_json JSON NULL AFTER status',
  )
  await ensureColumn(
    connection,
    'document_templates',
    'confirmed_profile_json',
    'ALTER TABLE document_templates ADD COLUMN confirmed_profile_json JSON NULL AFTER extracted_profile_json',
  )
  await ensureColumn(
    connection,
    'document_templates',
    'confirmed_by',
    'ALTER TABLE document_templates ADD COLUMN confirmed_by CHAR(36) NULL AFTER created_by',
  )
  await ensureColumn(
    connection,
    'document_templates',
    'confirmed_at',
    'ALTER TABLE document_templates ADD COLUMN confirmed_at DATETIME(3) NULL AFTER confirmed_by',
  )

  await ensureIndex(
    connection,
    'document_templates',
    'idx_document_templates_dept_cat_ver',
    'CREATE INDEX idx_document_templates_dept_cat_ver ON document_templates (department_id, document_category, version)',
  )
  await ensureConstraint(
    connection,
    'document_templates',
    'fk_document_templates_confirmer',
    'ALTER TABLE document_templates ADD CONSTRAINT fk_document_templates_confirmer FOREIGN KEY (confirmed_by) REFERENCES users (id) ON UPDATE RESTRICT ON DELETE SET NULL',
  )

  await connection.query(
    `UPDATE document_templates
        SET status = 'archived',
            is_active = FALSE
      WHERE storage_key IS NULL`,
  )

  await connection.query(
    `ALTER TABLE document_ai_jobs
       MODIFY COLUMN job_type ENUM('summarize', 'grammar_check', 'template_check', 'version_compare') NOT NULL`,
  )

  await ensureColumn(
    connection,
    'document_ai_jobs',
    'secondary_document_id',
    'ALTER TABLE document_ai_jobs ADD COLUMN secondary_document_id CHAR(36) NULL AFTER document_id',
  )
  await ensureColumn(
    connection,
    'document_ai_jobs',
    'template_id',
    'ALTER TABLE document_ai_jobs ADD COLUMN template_id CHAR(36) NULL AFTER group_id',
  )
  await ensureConstraint(
    connection,
    'document_ai_jobs',
    'fk_document_ai_jobs_secondary_document',
    'ALTER TABLE document_ai_jobs ADD CONSTRAINT fk_document_ai_jobs_secondary_document FOREIGN KEY (secondary_document_id) REFERENCES project_documents (id) ON UPDATE RESTRICT ON DELETE SET NULL',
  )
  await ensureConstraint(
    connection,
    'document_ai_jobs',
    'fk_document_ai_jobs_template',
    'ALTER TABLE document_ai_jobs ADD CONSTRAINT fk_document_ai_jobs_template FOREIGN KEY (template_id) REFERENCES document_templates (id) ON UPDATE RESTRICT ON DELETE SET NULL',
  )
}
