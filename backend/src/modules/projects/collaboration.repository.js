function parseJson(value, fallback) {
  if (typeof value !== 'string') return value ?? fallback
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

export async function findActiveGroup(connection, groupId) {
  const [rows] = await connection.execute(
    `SELECT id, department_id AS departmentId, name
       FROM student_groups
      WHERE id = ? AND is_active = TRUE
      LIMIT 1`,
    [groupId],
  )
  return rows[0] ?? null
}

export async function isActiveStudentMember(connection, groupId, studentUserId) {
  const [rows] = await connection.execute(
    `SELECT 1
       FROM student_group_members
      WHERE group_id = ? AND student_user_id = ? AND is_active = TRUE
      LIMIT 1`,
    [groupId, studentUserId],
  )
  return Boolean(rows[0])
}

export async function isAssignedAdvisor(connection, groupId, advisorUserId) {
  const [rows] = await connection.execute(
    `SELECT 1
       FROM project_advisor_assignments
      WHERE group_id = ? AND advisor_user_id = ? AND is_active = TRUE
      LIMIT 1`,
    [groupId, advisorUserId],
  )
  return Boolean(rows[0])
}

export async function getActiveAdvisorId(connection, groupId) {
  const [rows] = await connection.execute(
    `SELECT advisor_user_id AS advisorUserId
       FROM project_advisor_assignments
      WHERE group_id = ? AND is_active = TRUE
      LIMIT 1`,
    [groupId],
  )
  return rows[0]?.advisorUserId ?? null
}

export async function isAssignedExaminer(connection, groupId, examinerUserId) {
  const [rows] = await connection.execute(
    `SELECT 1
       FROM defense_schedule_examiners de
       JOIN defense_schedules ds ON ds.id = de.schedule_id
      WHERE ds.group_id = ? AND de.examiner_user_id = ? AND de.is_active = TRUE
        AND ds.status = 'scheduled'
      LIMIT 1`,
    [groupId, examinerUserId],
  )
  return Boolean(rows[0])
}

export async function hasActiveAdvisor(connection, groupId) {
  const [rows] = await connection.execute(
    `SELECT 1
       FROM project_advisor_assignments
      WHERE group_id = ? AND is_active = TRUE
      LIMIT 1`,
    [groupId],
  )
  return Boolean(rows[0])
}

export async function hasRevisionRequiredAssessment(connection, groupId) {
  const [rows] = await connection.execute(
    `SELECT 1
       FROM defense_schedules ds
       JOIN defense_assessments da ON da.schedule_id = ds.id
      WHERE ds.group_id = ? AND da.outcome = 'revision_required'
      LIMIT 1`,
    [groupId],
  )
  return Boolean(rows[0])
}

export async function hasApprovedDefenseCorrection(connection, groupId) {
  const [rows] = await connection.execute(
    `SELECT review_status
       FROM project_documents
      WHERE group_id = ? AND document_type = 'defense_correction'
      ORDER BY uploaded_at DESC, id DESC
      LIMIT 1`,
    [groupId],
  )
  return rows[0]?.review_status === 'approved'
}

export async function listTitlesForComparison(connection, departmentId, excludeGroupId) {
  const [rows] = await connection.execute(
    `SELECT ps.id, ps.title, ps.description
       FROM project_submissions ps
       JOIN student_groups g ON g.id = ps.group_id
      WHERE g.department_id = ? AND g.is_active = TRUE
        AND (ps.is_reference_sample = TRUE OR g.id <> ?)
        AND ps.status = 'approved'
        AND (
          ps.is_reference_sample = TRUE
          OR ps.version = (
            SELECT MAX(latest.version)
              FROM project_submissions latest
             WHERE latest.group_id = ps.group_id
               AND latest.is_reference_sample = FALSE
          )
        )
      ORDER BY ps.reviewed_at DESC, ps.submitted_at DESC
      LIMIT 100`,
    [departmentId, excludeGroupId],
  )
  return rows
}

export async function createMessage(connection, message) {
  await connection.execute(
    `INSERT INTO project_messages (id, group_id, sender_user_id, body)
     VALUES (?, ?, ?, ?)`,
    [message.id, message.groupId, message.senderUserId, message.body],
  )
}

export async function listMessages(connection, groupId) {
  const [rows] = await connection.execute(
    `SELECT pm.id, pm.sender_user_id AS senderUserId, u.full_name AS senderName,
            r.code AS senderRole, pm.body AS message, pm.created_at AS sentAt
       FROM project_messages pm
       JOIN users u ON u.id = pm.sender_user_id
       JOIN roles r ON r.id = u.role_id
      WHERE pm.group_id = ?
      ORDER BY pm.created_at DESC, pm.id DESC
      LIMIT 200`,
    [groupId],
  )
  return rows.reverse()
}

export async function nextDocumentVersion(connection, groupId, documentCategory) {
  const [rows] = await connection.execute(
    `SELECT COALESCE(MAX(version), 0) + 1 AS nextVersion
       FROM project_documents
      WHERE group_id = ? AND document_category = ?`,
    [groupId, documentCategory],
  )
  return Number(rows[0]?.nextVersion ?? 1)
}

export async function createDocument(connection, document) {
  await connection.execute(
    `INSERT INTO project_documents
       (id, group_id, document_type, document_category, version, template_id,
        template_check_status, template_report_json, word_count,
        original_filename, mime_type, size_bytes, storage_key, uploaded_by, review_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      document.id,
      document.groupId,
      document.documentType,
      document.documentCategory ?? document.documentType,
      document.version ?? 1,
      document.templateId ?? null,
      document.templateCheckStatus ?? 'not_checked',
      document.templateReport ? JSON.stringify(document.templateReport) : null,
      document.wordCount ?? null,
      document.originalFilename,
      document.mimeType,
      document.sizeBytes,
      document.storageKey,
      document.uploadedBy,
      document.reviewStatus,
    ],
  )
}

function mapDocumentRow(row) {
  if (!row) return null
  return {
    ...row,
    templateReport: parseJson(row.templateReport, null),
    grammarReport: parseJson(row.grammarReport, null),
  }
}

export async function listDocuments(connection, groupId) {
  const [rows] = await connection.execute(
    `SELECT pd.id, pd.document_type AS documentType,
            pd.document_category AS documentCategory, pd.version,
            pd.template_id AS templateId, pd.template_check_status AS templateCheckStatus,
            pd.template_report_json AS templateReport, pd.grammar_report_json AS grammarReport,
            pd.word_count AS wordCount,
            pd.original_filename AS fileName, pd.mime_type AS mimeType,
            pd.size_bytes AS sizeBytes, pd.uploaded_by AS uploadedBy,
            u.full_name AS uploaderName, pd.uploaded_at AS uploadedAt,
            pd.review_status AS reviewStatus, pd.review_note AS reviewNote,
            pd.reviewed_at AS reviewedAt, reviewer.full_name AS reviewerName
       FROM project_documents pd
       JOIN users u ON u.id = pd.uploaded_by
       LEFT JOIN users reviewer ON reviewer.id = pd.reviewed_by
      WHERE pd.group_id = ?
      ORDER BY pd.uploaded_at DESC, pd.id DESC`,
    [groupId],
  )
  return rows.map(mapDocumentRow)
}

export async function updateCorrectionReview(connection, documentId, review) {
  await connection.execute(
    `UPDATE project_documents
        SET review_status = ?, review_note = ?, reviewed_by = ?,
            reviewed_at = CURRENT_TIMESTAMP(3)
      WHERE id = ? AND document_type = 'defense_correction'`,
    [review.decision, review.note || null, review.reviewerUserId, documentId],
  )
}

export async function findDocument(connection, documentId) {
  const [rows] = await connection.execute(
    `SELECT id, group_id AS groupId, document_type AS documentType,
            document_category AS documentCategory, version,
            template_id AS templateId, template_check_status AS templateCheckStatus,
            template_report_json AS templateReport, grammar_report_json AS grammarReport,
            word_count AS wordCount,
            original_filename AS fileName, mime_type AS mimeType,
            size_bytes AS sizeBytes, storage_key AS storageKey,
            uploaded_by AS uploadedBy, uploaded_at AS uploadedAt,
            review_status AS reviewStatus, review_note AS reviewNote,
            reviewed_by AS reviewedBy, reviewed_at AS reviewedAt
       FROM project_documents
      WHERE id = ?
      LIMIT 1`,
    [documentId],
  )
  return mapDocumentRow(rows[0])
}

export async function deleteDocument(connection, documentId) {
  await connection.execute('DELETE FROM project_documents WHERE id = ?', [documentId])
}

export async function updateDocumentTemplateReport(connection, documentId, data) {
  await connection.execute(
    `UPDATE project_documents
        SET template_id = ?, template_check_status = ?, template_report_json = ?, word_count = ?
      WHERE id = ?`,
    [
      data.templateId ?? null,
      data.templateCheckStatus,
      JSON.stringify(data.templateReport),
      data.wordCount ?? null,
      documentId,
    ],
  )
}

export async function updateDocumentGrammarReport(connection, documentId, report) {
  await connection.execute(
    `UPDATE project_documents
        SET grammar_report_json = ?
      WHERE id = ?`,
    [JSON.stringify(report), documentId],
  )
}

export async function createAiJob(connection, job) {
  await connection.execute(
    `INSERT INTO document_ai_jobs
       (id, document_id, secondary_document_id, group_id, template_id, job_type,
        ai_task_id, status, attempts, result_json, error_message, requested_by, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      job.id,
      job.documentId,
      job.secondaryDocumentId ?? null,
      job.groupId,
      job.templateId ?? null,
      job.jobType,
      job.aiTaskId ?? null,
      job.status ?? 'Pending',
      job.attempts ?? 0,
      job.result ? JSON.stringify(job.result) : null,
      job.errorMessage ?? null,
      job.requestedBy ?? null,
      job.completedAt ?? null,
    ],
  )
}

export async function updateAiJob(connection, jobId, changes) {
  const columns = []
  const params = []
  if (changes.status !== undefined) { columns.push('status = ?'); params.push(changes.status) }
  if (changes.aiTaskId !== undefined) { columns.push('ai_task_id = ?'); params.push(changes.aiTaskId) }
  if (changes.attempts !== undefined) { columns.push('attempts = ?'); params.push(changes.attempts) }
  if (changes.templateId !== undefined) { columns.push('template_id = ?'); params.push(changes.templateId ?? null) }
  if (changes.result !== undefined) {
    columns.push('result_json = ?')
    params.push(changes.result ? JSON.stringify(changes.result) : null)
  }
  if (changes.errorMessage !== undefined) {
    columns.push('error_message = ?')
    params.push(changes.errorMessage ?? null)
  }
  if (changes.completedAt !== undefined) {
    columns.push('completed_at = ?')
    params.push(changes.completedAt)
  }
  if (!columns.length) return
  params.push(jobId)
  await connection.execute(`UPDATE document_ai_jobs SET ${columns.join(', ')} WHERE id = ?`, params)
}

function mapAiJobRow(row) {
  if (!row) return null
  return {
    ...row,
    result: parseJson(row.result, null),
  }
}

export async function findAiJob(connection, jobId) {
  const [rows] = await connection.execute(
    `SELECT j.id, j.document_id AS documentId,
            j.secondary_document_id AS secondaryDocumentId,
            j.group_id AS groupId, j.template_id AS templateId,
            j.job_type AS jobType, j.ai_task_id AS aiTaskId, j.status,
            j.attempts, j.result_json AS result, j.error_message AS errorMessage,
            j.requested_by AS requestedBy, j.created_at AS createdAt,
            j.updated_at AS updatedAt, j.completed_at AS completedAt,
            pd.original_filename AS fileName,
            pd.version AS primaryVersion,
            pd.document_category AS documentCategory,
            spd.original_filename AS secondaryFileName,
            spd.version AS secondaryVersion
       FROM document_ai_jobs j
       JOIN project_documents pd ON pd.id = j.document_id
       LEFT JOIN project_documents spd ON spd.id = j.secondary_document_id
      WHERE j.id = ?
      LIMIT 1`,
    [jobId],
  )
  return mapAiJobRow(rows[0])
}

export async function listGroupAiJobs(connection, groupId, options = {}) {
  const clauses = ['j.group_id = ?']
  const params = [groupId]
  if (options.jobType) {
    clauses.push('j.job_type = ?')
    params.push(options.jobType)
  }
  const [rows] = await connection.execute(
    `SELECT j.id, j.document_id AS documentId,
            j.secondary_document_id AS secondaryDocumentId,
            j.group_id AS groupId, j.template_id AS templateId,
            j.job_type AS jobType, j.ai_task_id AS aiTaskId, j.status,
            j.attempts, j.result_json AS result, j.error_message AS errorMessage,
            j.requested_by AS requestedBy, u.full_name AS requestedByName,
            j.created_at AS createdAt, j.updated_at AS updatedAt,
            j.completed_at AS completedAt,
            pd.original_filename AS fileName,
            pd.version AS primaryVersion,
            pd.document_category AS documentCategory,
            spd.original_filename AS secondaryFileName,
            spd.version AS secondaryVersion
       FROM document_ai_jobs j
       JOIN project_documents pd ON pd.id = j.document_id
       LEFT JOIN project_documents spd ON spd.id = j.secondary_document_id
       LEFT JOIN users u ON u.id = j.requested_by
      WHERE ${clauses.join(' AND ')}
      ORDER BY j.created_at DESC
      LIMIT 100`,
    params,
  )
  return rows.map(mapAiJobRow)
}

export async function createFeedbackItem(connection, item) {
  await connection.execute(
    `INSERT INTO document_feedback_items
       (id, group_id, document_id, created_by, title, details, status)
     VALUES (?, ?, ?, ?, ?, ?, 'open')`,
    [item.id, item.groupId, item.documentId ?? null, item.createdBy, item.title, item.details],
  )
}

export async function findFeedbackItem(connection, feedbackId) {
  const [rows] = await connection.execute(
    `SELECT fi.id, fi.group_id AS groupId, fi.document_id AS documentId,
            fi.created_by AS createdBy, creator.full_name AS createdByName,
            fi.title, fi.details, fi.status, fi.student_response AS studentResponse,
            fi.addressed_by AS addressedBy, addresser.full_name AS addressedByName,
            fi.addressed_at AS addressedAt,
            fi.accepted_by AS acceptedBy, accepter.full_name AS acceptedByName,
            fi.accepted_at AS acceptedAt,
            fi.created_at AS createdAt, fi.updated_at AS updatedAt,
            pd.original_filename AS documentName
       FROM document_feedback_items fi
       JOIN users creator ON creator.id = fi.created_by
       LEFT JOIN users addresser ON addresser.id = fi.addressed_by
       LEFT JOIN users accepter ON accepter.id = fi.accepted_by
       LEFT JOIN project_documents pd ON pd.id = fi.document_id
      WHERE fi.id = ?
      LIMIT 1`,
    [feedbackId],
  )
  return rows[0] ?? null
}

export async function listGroupFeedbackItems(connection, groupId) {
  const [rows] = await connection.execute(
    `SELECT fi.id, fi.group_id AS groupId, fi.document_id AS documentId,
            fi.created_by AS createdBy, creator.full_name AS createdByName,
            fi.title, fi.details, fi.status, fi.student_response AS studentResponse,
            fi.addressed_by AS addressedBy, addresser.full_name AS addressedByName,
            fi.addressed_at AS addressedAt,
            fi.accepted_by AS acceptedBy, accepter.full_name AS acceptedByName,
            fi.accepted_at AS acceptedAt,
            fi.created_at AS createdAt, fi.updated_at AS updatedAt,
            pd.original_filename AS documentName
       FROM document_feedback_items fi
       JOIN users creator ON creator.id = fi.created_by
       LEFT JOIN users addresser ON addresser.id = fi.addressed_by
       LEFT JOIN users accepter ON accepter.id = fi.accepted_by
       LEFT JOIN project_documents pd ON pd.id = fi.document_id
      WHERE fi.group_id = ?
      ORDER BY FIELD(fi.status, 'open', 'addressed', 'accepted'), fi.created_at DESC`,
    [groupId],
  )
  return rows
}

export async function addressFeedbackItem(connection, feedbackId, studentUserId, studentResponse) {
  await connection.execute(
    `UPDATE document_feedback_items
        SET status = 'addressed',
            student_response = ?,
            addressed_by = ?,
            addressed_at = CURRENT_TIMESTAMP(3)
      WHERE id = ?`,
    [studentResponse, studentUserId, feedbackId],
  )
}

export async function resolveFeedbackItem(connection, feedbackId, advisorUserId, decision, note) {
  if (decision === 'accepted') {
    await connection.execute(
      `UPDATE document_feedback_items
          SET status = 'accepted',
              accepted_by = ?,
              accepted_at = CURRENT_TIMESTAMP(3)
        WHERE id = ?`,
      [advisorUserId, feedbackId],
    )
    return
  }
  await connection.execute(
    `UPDATE document_feedback_items
        SET status = 'open',
            details = CASE WHEN ? <> '' THEN CONCAT(details, '\n\n[Reopened]: ', ?) ELSE details END,
            accepted_by = NULL,
            accepted_at = NULL
      WHERE id = ?`,
    [note ?? '', note ?? '', feedbackId],
  )
}

export async function listStudentDefenseSchedules(connection, groupIds, studentUserId) {
  if (!groupIds.length) return []
  const placeholders = groupIds.map(() => '?').join(', ')
  const [schedules] = await connection.execute(
    `SELECT ds.id, ds.group_id AS groupId, ds.defense_type AS defenseType,
            ds.scheduled_at AS scheduledAt, ds.venue, ds.chairperson_name AS chairpersonName,
            ds.status, g.name AS groupName
       FROM defense_schedules ds
       JOIN student_groups g ON g.id = ds.group_id
      WHERE ds.group_id IN (${placeholders})
      ORDER BY ds.scheduled_at DESC`,
    groupIds,
  )
  if (!schedules.length) return schedules

  const scheduleIds = schedules.map((schedule) => schedule.id)
  const schedulePlaceholders = scheduleIds.map(() => '?').join(', ')
  const [examiners] = await connection.execute(
    `SELECT de.schedule_id AS scheduleId, u.id AS userId, u.full_name AS fullName,
            de.assignment_method AS assignmentMethod, de.is_chairperson AS isChairperson
       FROM defense_schedule_examiners de
       JOIN users u ON u.id = de.examiner_user_id
      WHERE de.schedule_id IN (${schedulePlaceholders}) AND de.is_active = TRUE
      ORDER BY u.full_name`,
    scheduleIds,
  )
  const [assessments] = await connection.execute(
    `SELECT da.id, da.schedule_id AS scheduleId, da.examiner_user_id AS examinerUserId,
            u.full_name AS examinerName, da.outcome, da.rubric_json AS rubric,
            da.comments, da.student_grades_json AS studentGrades,
            da.submitted_at AS submittedAt
       FROM defense_assessments da
       JOIN users u ON u.id = da.examiner_user_id
      WHERE da.schedule_id IN (${schedulePlaceholders})
      ORDER BY da.submitted_at DESC`,
    scheduleIds,
  )

  const examinersBySchedule = new Map(scheduleIds.map((id) => [id, []]))
  const resultsBySchedule = new Map(scheduleIds.map((id) => [id, []]))
  for (const examiner of examiners) examinersBySchedule.get(examiner.scheduleId).push(examiner)
  for (const assessment of assessments) {
    resultsBySchedule.get(assessment.scheduleId).push({
      ...assessment,
      rubric: parseJson(assessment.rubric, null),
      studentGrades: parseJson(assessment.studentGrades, []),
    })
  }
  return schedules.map((schedule) => ({
    ...schedule,
    examiners: examinersBySchedule.get(schedule.id),
    results: resultsBySchedule.get(schedule.id).map((result) => ({
      ...result,
      studentGrades: result.studentGrades.filter((grade) => grade.studentUserId === studentUserId),
    })),
  }))
}
