export async function up(connection) {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS document_templates (
      id CHAR(36) NOT NULL,
      department_id CHAR(36) NOT NULL,
      document_category ENUM(
        'proposal',
        'research',
        'progress',
        'implementation',
        'final_report',
        'advisor_document',
        'defense_correction'
      ) NOT NULL,
      title VARCHAR(160) NOT NULL,
      description TEXT NULL,
      required_sections_json JSON NOT NULL,
      min_word_count INT UNSIGNED NOT NULL DEFAULT 0,
      max_word_count INT UNSIGNED NULL,
      allowed_extensions_json JSON NOT NULL,
      require_headings BOOLEAN NOT NULL DEFAULT TRUE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by CHAR(36) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
        ON UPDATE CURRENT_TIMESTAMP(3),
      PRIMARY KEY (id),
      KEY idx_document_templates_dept_cat (department_id, document_category, is_active),
      CONSTRAINT fk_document_templates_department FOREIGN KEY (department_id)
        REFERENCES departments (id) ON UPDATE RESTRICT ON DELETE CASCADE,
      CONSTRAINT fk_document_templates_creator FOREIGN KEY (created_by)
        REFERENCES users (id) ON UPDATE RESTRICT ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `)

  await connection.query(`
    ALTER TABLE project_documents
      ADD COLUMN document_category ENUM(
        'proposal',
        'research',
        'progress',
        'implementation',
        'final_report',
        'advisor_document',
        'defense_correction'
      ) NOT NULL DEFAULT 'advisor_document' AFTER document_type,
      ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1 AFTER document_category,
      ADD COLUMN template_id CHAR(36) NULL AFTER version,
      ADD COLUMN template_check_status ENUM('not_checked', 'passed', 'warnings', 'failed')
        NOT NULL DEFAULT 'not_checked' AFTER template_id,
      ADD COLUMN template_report_json JSON NULL AFTER template_check_status,
      ADD COLUMN grammar_report_json JSON NULL AFTER template_report_json,
      ADD COLUMN word_count INT UNSIGNED NULL AFTER grammar_report_json,
      ADD CONSTRAINT fk_project_documents_template FOREIGN KEY (template_id)
        REFERENCES document_templates (id) ON UPDATE RESTRICT ON DELETE SET NULL
  `)

  await connection.query(`
    UPDATE project_documents
       SET document_category = CASE
         WHEN document_type = 'defense_correction' THEN 'defense_correction'
         ELSE 'advisor_document'
       END
  `)

  await connection.query(`
    CREATE TABLE IF NOT EXISTS document_ai_jobs (
      id CHAR(36) NOT NULL,
      document_id CHAR(36) NOT NULL,
      group_id CHAR(36) NOT NULL,
      job_type ENUM('summarize', 'grammar_check', 'template_check') NOT NULL,
      ai_task_id VARCHAR(120) NULL,
      status ENUM('Pending', 'Processing', 'Completed', 'Failed') NOT NULL DEFAULT 'Pending',
      attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
      result_json JSON NULL,
      error_message TEXT NULL,
      requested_by CHAR(36) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
        ON UPDATE CURRENT_TIMESTAMP(3),
      completed_at DATETIME(3) NULL,
      PRIMARY KEY (id),
      KEY idx_document_ai_jobs_doc (document_id, job_type, created_at),
      KEY idx_document_ai_jobs_group (group_id, status),
      CONSTRAINT fk_document_ai_jobs_document FOREIGN KEY (document_id)
        REFERENCES project_documents (id) ON UPDATE RESTRICT ON DELETE CASCADE,
      CONSTRAINT fk_document_ai_jobs_group FOREIGN KEY (group_id)
        REFERENCES student_groups (id) ON UPDATE RESTRICT ON DELETE CASCADE,
      CONSTRAINT fk_document_ai_jobs_requester FOREIGN KEY (requested_by)
        REFERENCES users (id) ON UPDATE RESTRICT ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `)

  await connection.query(`
    CREATE TABLE IF NOT EXISTS document_feedback_items (
      id CHAR(36) NOT NULL,
      group_id CHAR(36) NOT NULL,
      document_id CHAR(36) NULL,
      created_by CHAR(36) NOT NULL,
      title VARCHAR(200) NOT NULL,
      details TEXT NOT NULL,
      status ENUM('open', 'addressed', 'accepted') NOT NULL DEFAULT 'open',
      student_response TEXT NULL,
      addressed_by CHAR(36) NULL,
      addressed_at DATETIME(3) NULL,
      accepted_by CHAR(36) NULL,
      accepted_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
        ON UPDATE CURRENT_TIMESTAMP(3),
      PRIMARY KEY (id),
      KEY idx_feedback_items_group_status (group_id, status, created_at),
      KEY idx_feedback_items_doc (document_id, status),
      CONSTRAINT fk_feedback_items_group FOREIGN KEY (group_id)
        REFERENCES student_groups (id) ON UPDATE RESTRICT ON DELETE CASCADE,
      CONSTRAINT fk_feedback_items_document FOREIGN KEY (document_id)
        REFERENCES project_documents (id) ON UPDATE RESTRICT ON DELETE SET NULL,
      CONSTRAINT fk_feedback_items_creator FOREIGN KEY (created_by)
        REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_feedback_items_addresser FOREIGN KEY (addressed_by)
        REFERENCES users (id) ON UPDATE RESTRICT ON DELETE SET NULL,
      CONSTRAINT fk_feedback_items_accepter FOREIGN KEY (accepted_by)
        REFERENCES users (id) ON UPDATE RESTRICT ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `)
}
