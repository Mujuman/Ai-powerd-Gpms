import test from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { requireRoles } from '../src/middleware/require-roles.js'
import {
  prepareUploadedTemplateFile,
  confirmTemplateProfile,
  activateTemplate,
  uploadTemplate,
} from '../src/modules/projects/templates.service.js'
import {
  runDocumentTemplateCheck,
  runDocumentGrammarCheck,
  requestDocumentSummarization,
  startDocumentVersionComparison,
  retryAiJob,
  listGroupAiJobs,
  compareGroupDocuments,
  deleteStudentDocument,
} from '../src/modules/projects/collaboration.service.js'
import {
  listSubmissions,
  listStudentGroups,
  listDepartmentGroups,
  deleteDefenseSchedule,
} from '../src/modules/projects/projects.repository.js'
import {
  deleteNotificationForUser,
  deleteAllNotificationsForUser,
} from '../src/modules/notifications/notifications.repository.js'
import { pool } from '../src/database/pool.js'
import { up as auditTriggerMigration } from '../src/database/migrations/023_append_only_audit_logs.js'

function runRoleMiddleware(roles, role) {
  const mw = requireRoles(...roles)
  let nextErr = null
  mw({ user: { id: 'user-1', role } }, {}, (err) => {
    nextErr = err ?? null
  })
  return nextErr
}

test('role enforcement rejects students, examiners, and admins on advisor AI document tools and template endpoints', async () => {
  const advisorOnlyRoles = ['academic_advisor']
  for (const deniedRole of ['student', 'examiner', 'system_administrator', 'department_head']) {
    const err = runRoleMiddleware(advisorOnlyRoles, deniedRole)
    assert.ok(err, `Expected 403 error for ${deniedRole}`)
    assert.equal(err.status, 403)
  }
  assert.equal(runRoleMiddleware(advisorOnlyRoles, 'academic_advisor'), null)

  for (const deniedRole of ['student', 'academic_advisor', 'examiner', 'system_administrator']) {
    const err = runRoleMiddleware(['department_head'], deniedRole)
    assert.ok(err, `Expected 403 error for ${deniedRole} on head template routes`)
    assert.equal(err.status, 403)
  }

  for (const deniedRole of ['student', 'examiner', 'system_administrator', 'department_head']) {
    await assert.rejects(
      () => runDocumentTemplateCheck('doc-1', null, { id: 'u1', role: deniedRole }),
      (err) => err.status === 403,
    )
    await assert.rejects(
      () => runDocumentGrammarCheck('doc-1', 'en-US', { id: 'u1', role: deniedRole }),
      (err) => err.status === 403,
    )
    await assert.rejects(
      () => requestDocumentSummarization('doc-1', { id: 'u1', role: deniedRole }),
      (err) => err.status === 403,
    )
    await assert.rejects(
      () => startDocumentVersionComparison('grp-1', 'doc-1', 'doc-2', { id: 'u1', role: deniedRole }),
      (err) => err.status === 403,
    )
    await assert.rejects(
      () => compareGroupDocuments('grp-1', 'doc-1', 'doc-2', { id: 'u1', role: deniedRole }),
      (err) => err.status === 403,
    )
    await assert.rejects(
      () => retryAiJob('job-1', { id: 'u1', role: deniedRole }),
      (err) => err.status === 403,
    )
  }

  for (const deniedRole of ['student', 'examiner', 'system_administrator']) {
    await assert.rejects(
      () => listGroupAiJobs('grp-1', { id: 'u1', role: deniedRole }),
      (err) => err.status === 403,
    )
  }
})

test('template management services enforce department_head role and valid file signatures', async () => {
  await assert.rejects(
    () => uploadTemplate({ documentCategory: 'proposal', title: 'Test' }, null, {
      id: 'u-stu',
      role: 'student',
    }),
    (err) => err.status === 403,
  )
  await assert.rejects(
    () => confirmTemplateProfile('tpl-1', { confirmedProfile: {} }, {
      id: 'u-adv',
      role: 'academic_advisor',
    }),
    (err) => err.status === 403,
  )
  await assert.rejects(
    () => activateTemplate('tpl-1', { id: 'u-stu', role: 'student' }),
    (err) => err.status === 403,
  )

  // Magic-byte rejection for spoofed PDF extension
  await assert.rejects(
    () => prepareUploadedTemplateFile({
      originalname: 'fake.pdf',
      mimetype: 'application/pdf',
      buffer: Buffer.from('not-a-real-pdf-stream'),
    }),
    (err) => err.status === 400 && /valid \.pdf/i.test(err.message),
  )

  // Valid PDF signature accepted cleanly
  const preparedPdf = await prepareUploadedTemplateFile({
    originalname: 'department-template.pdf',
    mimetype: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n...'),
  })
  assert.equal(preparedPdf.mimeType, 'application/pdf')
  assert.equal(preparedPdf.convertedFromDoc, false)

  // Legacy .doc file without LibreOffice converter rejects with clear actionable message
  const origLibre = process.env.LIBREOFFICE_PATH
  process.env.LIBREOFFICE_PATH = 'C:\\nonexistent\\soffice.exe'
  try {
    await assert.rejects(
      () => prepareUploadedTemplateFile({
        originalname: 'legacy.doc',
        mimetype: 'application/msword',
        buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00]),
      }),
      (err) => err.status === 400 && /LibreOffice|\.docx or \.pdf/i.test(err.message),
    )
  } finally {
    if (origLibre === undefined) delete process.env.LIBREOFFICE_PATH
    else process.env.LIBREOFFICE_PATH = origLibre
  }
})

test('advisor cannot activate unconfirmed templates; confirmed profile required before activation', async () => {
  const originalExecute = pool.execute.bind(pool)
  pool.execute = async (sql) => {
    if (sql.includes('FROM document_templates')) {
      return [[{
        id: 'tpl-unconfirmed',
        departmentId: '11111111-1111-4111-8111-111111111111',
        documentCategory: 'proposal',
        version: 1,
        title: 'Proposal Draft',
        isActive: 0,
        status: 'draft',
        confirmedProfile: null,
        extractedProfile: { sourceFormat: 'docx', headings: [] },
      }]]
    }
    return [[]]
  }

  try {
    await assert.rejects(
      () => activateTemplate('tpl-unconfirmed', {
        id: 'head-1',
        role: 'department_head',
        departments: [{ id: '11111111-1111-4111-8111-111111111111' }],
      }),
      (err) => err.status === 400 && /confirm/i.test(err.message),
    )
  } finally {
    pool.execute = originalExecute
  }
})

test('audit_logs append-only migration defines UPDATE and DELETE blocking triggers and codebase has zero UPDATE/DELETE queries on audit_logs', async () => {
  const executedSql = []
  const fakeConnection = {
    query: async (sql) => {
      executedSql.push(sql)
      return [[]]
    },
  }
  await auditTriggerMigration(fakeConnection)

  assert.ok(executedSql.some((s) => /DROP TRIGGER IF EXISTS trg_audit_logs_prevent_update/i.test(s)))
  assert.ok(executedSql.some((s) => /CREATE TRIGGER trg_audit_logs_prevent_update[\s\S]*BEFORE UPDATE ON audit_logs[\s\S]*SIGNAL SQLSTATE '45000'/i.test(s)))
  assert.ok(executedSql.some((s) => /DROP TRIGGER IF EXISTS trg_audit_logs_prevent_delete/i.test(s)))
  assert.ok(executedSql.some((s) => /CREATE TRIGGER trg_audit_logs_prevent_delete[\s\S]*BEFORE DELETE ON audit_logs[\s\S]*SIGNAL SQLSTATE '45000'/i.test(s)))

  // Simulate SQL engine behavior against those triggers: any UPDATE/DELETE on audit_logs fails with SQLSTATE 45000
  const simulatedEngine = {
    triggers: executedSql.filter((s) => /CREATE TRIGGER/i.test(s)),
    exec(statement) {
      if (/^\s*UPDATE\s+audit_logs\b/i.test(statement) && this.triggers.some((t) => /BEFORE UPDATE ON audit_logs/i.test(t))) {
        const err = new Error('audit_logs is append-only: UPDATE is prohibited')
        err.sqlState = '45000'
        throw err
      }
      if (/^\s*DELETE\s+FROM\s+audit_logs\b/i.test(statement) && this.triggers.some((t) => /BEFORE DELETE ON audit_logs/i.test(t))) {
        const err = new Error('audit_logs is append-only: DELETE is prohibited')
        err.sqlState = '45000'
        throw err
      }
    },
  }
  assert.throws(() => simulatedEngine.exec('UPDATE audit_logs SET action = "tampered"'), (e) => e.sqlState === '45000')
  assert.throws(() => simulatedEngine.exec('DELETE FROM audit_logs WHERE id = "1"'), (e) => e.sqlState === '45000')

  // Verify no JS file in backend/src issues UPDATE or DELETE against audit_logs
  const srcRoot = path.resolve(import.meta.dirname, '../src')
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true })
    const files = []
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) files.push(...(await walk(full)))
      else if (entry.name.endsWith('.js')) files.push(full)
    }
    return files
  }
  const sourceFiles = await walk(srcRoot)
  for (const file of sourceFiles) {
    const content = await readFile(file, 'utf8')
    assert.equal(
      /\bUPDATE\s+audit_logs\b/i.test(content),
      false,
      `Forbidden UPDATE audit_logs statement found in ${file}`,
    )
    assert.equal(
      /\bDELETE\s+FROM\s+audit_logs\b/i.test(content),
      false,
      `Forbidden DELETE FROM audit_logs statement found in ${file}`,
    )
  }
})

test('student document deletion enforces student role, defense schedule delete removes examiners+schedule, and withdrawn/rejected titles are suppressed', async () => {
  for (const deniedRole of ['academic_advisor', 'examiner', 'department_head', 'system_administrator']) {
    await assert.rejects(
      () => deleteStudentDocument('doc-1', { id: 'u1', role: deniedRole }),
      (err) => err.status === 403,
    )
  }

  const deletedQueries = []
  const fakeConnection = {
    async execute(sql) {
      deletedQueries.push(sql)
      return [[]]
    },
  }
  await deleteDefenseSchedule(fakeConnection, 'sched-1')
  assert.equal(deletedQueries.length, 2)
  assert.match(deletedQueries[0], /DELETE FROM defense_schedule_examiners/)
  assert.match(deletedQueries[1], /DELETE FROM defense_schedules/)

  const repoQueries = []
  const spyConn = {
    async execute(sql) {
      repoQueries.push(sql)
      return [[]]
    },
  }
  await listSubmissions(spyConn, 'dept-1')
  assert.match(repoQueries[0], /ps\.status NOT IN \('rejected', 'withdrawn'\)/)
  assert.match(repoQueries[0], /CASE WHEN ps\.status IN \('withdrawn', 'rejected'\) THEN NULL ELSE ps\.title END/)
  assert.match(repoQueries[0], /CASE WHEN ps\.status IN \('withdrawn', 'rejected'\) THEN NULL ELSE ps\.description END/)

  await listStudentGroups(spyConn, 'stu-1')
  assert.match(repoQueries[1], /CASE WHEN ps\.status IN \('withdrawn', 'rejected'\) THEN NULL ELSE ps\.title END/)
  assert.match(repoQueries[1], /CASE WHEN ps\.status IN \('withdrawn', 'rejected'\) THEN NULL ELSE ps\.description END/)

  await listDepartmentGroups(spyConn, 'dept-1')
  assert.match(repoQueries[2], /CASE WHEN ps\.status IN \('withdrawn', 'rejected'\) THEN NULL ELSE ps\.title END/)
  assert.match(repoQueries[2], /CASE WHEN ps\.status IN \('withdrawn', 'rejected'\) THEN NULL ELSE ps\.description END/)

  const notifQueries = []
  const notifPool = {
    async execute(sql, params) {
      notifQueries.push({ sql, params })
      return [{ affectedRows: 1 }]
    },
  }
  assert.equal(await deleteNotificationForUser(notifPool, 'n-1', 'u-1'), true)
  assert.match(notifQueries[0].sql, /DELETE FROM notifications WHERE id = \? AND user_id = \?/)
  assert.deepEqual(notifQueries[0].params, ['n-1', 'u-1'])

  assert.equal(await deleteAllNotificationsForUser(notifPool, 'u-1'), 1)
  assert.match(notifQueries[1].sql, /DELETE FROM notifications WHERE user_id = \?/)
  assert.deepEqual(notifQueries[1].params, ['u-1'])
})
