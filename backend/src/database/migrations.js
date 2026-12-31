import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { pool } from './pool.js'

const migrationDirectory = path.join(import.meta.dirname, 'migrations')
const migrationLockName = 'ai_gpms_schema_migrations'

const RECREATABLE_001_TABLES = new Set([
  'audit_logs',
  'login_attempts',
  'refresh_tokens',
  'password_reset_tokens',
  'user_department_assignments',
  'users',
  'departments',
  'roles',
])

const RECREATABLE_002_TABLES = new Set([
  'student_profiles',
  'advisor_profiles',
  'examiner_profiles',
])

function quoteId(name) {
  return `\`${String(name).replace(/`/g, '``')}\``
}

async function listBrokenEngineTables(connection) {
  const [tableRows] = await connection.query('SHOW TABLES')
  const key = Object.keys(tableRows[0] ?? {})[0]
  const tables = key ? tableRows.map((row) => row[key]) : []
  const broken = []

  for (const table of tables) {
    try {
      await connection.query(`SELECT 1 FROM ${quoteId(table)} LIMIT 1`)
    } catch (error) {
      if (error.errno === 1932) {
        broken.push(table)
      } else {
        throw error
      }
    }
  }
  return broken
}

async function loadMigrationModule(filename) {
  return import(pathToFileURL(path.join(migrationDirectory, filename)).href)
}

async function repairBrokenEngineTables(connection) {
  const broken = await listBrokenEngineTables(connection)
  if (!broken.length) return

  console.warn(`[DB] Detected broken InnoDB table(s) (errno 1932): ${broken.join(', ')}`)

  const canAutoRepair = broken.every(
    (name) => RECREATABLE_001_TABLES.has(name) || RECREATABLE_002_TABLES.has(name),
  )
  if (!canAutoRepair) {
    throw new Error(
      `InnoDB dictionary mismatch on tables (${broken.join(', ')}). Run: node --env-file-if-exists=.env src/scripts/fix-innodb-tables.js --recreate-db`,
    )
  }

  await connection.query('SET FOREIGN_KEY_CHECKS = 0')
  try {
    for (const table of broken) {
      await connection.query(`DROP TABLE IF EXISTS ${quoteId(table)}`)
    }
    if (broken.some((t) => RECREATABLE_001_TABLES.has(t))) {
      const m001 = await loadMigrationModule('001_auth_schema.js')
      await m001.up(connection)
    }
    if (broken.some((t) => RECREATABLE_002_TABLES.has(t))) {
      const m002 = await loadMigrationModule('002_users_extended.js')
      await m002.up(connection)
      if (broken.includes('student_profiles')) {
        const m021 = await loadMigrationModule('021_repair_student_profile_columns.js')
        await m021.up(connection)
        const m014 = await loadMigrationModule('014_optional_student_academic_period.js')
        await m014.up(connection)
      }
      if (broken.includes('advisor_profiles') || broken.includes('examiner_profiles')) {
        const m009 = await loadMigrationModule('009_staff_interests.js')
        await m009.up(connection)
      }
    }
  } finally {
    await connection.query('SET FOREIGN_KEY_CHECKS = 1')
  }

  const remaining = await listBrokenEngineTables(connection)
  if (remaining.length > 0) {
    throw new Error(
      `Could not repair InnoDB tables (${remaining.join(', ')}). Run: node --env-file-if-exists=.env src/scripts/fix-innodb-tables.js --recreate-db`,
    )
  }
  console.log(`[DB] Repaired broken table(s): ${broken.join(', ')}`)
}

export async function runMigrations(databasePool = pool) {
  const connection = await databasePool.getConnection()
  let lockAcquired = false

  try {
    const [lockRows] = await connection.query('SELECT GET_LOCK(?, 30) AS acquired', [migrationLockName])
    if (lockRows[0]?.acquired !== 1) {
      throw new Error('Could not acquire the database migration lock')
    }
    lockAcquired = true

    await connection.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename VARCHAR(190) NOT NULL,
        applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        PRIMARY KEY (filename)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `)

    const files = (await readdir(migrationDirectory))
      .filter((file) => /^\d+_[a-z0-9_-]+\.js$/.test(file))
      .sort()

    const [appliedRows] = await connection.execute('SELECT filename FROM schema_migrations')
    const applied = new Set(appliedRows.map((row) => row.filename))

    for (const filename of files) {
      if (applied.has(filename)) continue
      const migration = await loadMigrationModule(filename)
      if (typeof migration.up !== 'function') {
        throw new Error(`Migration ${filename} must export an up(connection) function`)
      }

      await migration.up(connection)
      await connection.execute('INSERT INTO schema_migrations (filename) VALUES (?)', [filename])
      console.log(`Applied migration ${filename}`)
    }

    await repairBrokenEngineTables(connection)
  } finally {
    try {
      if (lockAcquired) {
        await connection.query('SELECT RELEASE_LOCK(?)', [migrationLockName])
      }
    } finally {
      connection.release()
    }
  }
}
