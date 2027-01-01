export async function up(connection) {
  await connection.query(`
    ALTER TABLE document_templates
      MODIFY COLUMN document_category ENUM(
        'proposal',
        'research',
        'documentation',
        'progress',
        'implementation',
        'final_report',
        'advisor_document',
        'defense_correction'
      ) NOT NULL
  `)

  await connection.query(`
    ALTER TABLE project_documents
      MODIFY COLUMN document_category ENUM(
        'proposal',
        'research',
        'documentation',
        'progress',
        'implementation',
        'final_report',
        'advisor_document',
        'defense_correction'
      ) NOT NULL DEFAULT 'advisor_document'
  `)
}
