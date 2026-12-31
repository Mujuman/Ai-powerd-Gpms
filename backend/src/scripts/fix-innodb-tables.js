import mysql from 'mysql2/promise'
import { config } from '../config/env.js'
import { runMigrations } from '../database/migrations.js'
import { seedRoles } from '../database/seed-roles.js'
import { seedDepartments } from '../database/seed-departments.js'
import { up as up001 } from '../database/migrations/001_auth_schema.js'
import { up as up002 } from '../database/migrations/002_users_extended.js'

const recreateDb = process.argv.includes('--recreate-db')
const dbName = config.database.database

function quoteId(name) {
  return `\`${String(name).replace(/`/g, '``')}\``
}

const serverPool = mysql.createPool({
  host: config.database.host,
  port: config.database.port,
  user: config.database.user,
  password: config.database.password,
  waitForConnections: true,
  connectionLimit: 4,
  timezone: 'Z',
})

try {
  const [vars] = await serverPool.query("SELECT @@datadir AS datadir, @@innodb_force_recovery AS forceRecovery")
  const datadir = vars[0]?.datadir ?? 'C:\\xampp\\mysql\\data\\'
  const forceRecovery = Number(vars[0]?.forceRecovery ?? 0)
  console.log(`Connected to MySQL/MariaDB. Database: "${dbName}", datadir: ${datadir}`)

  if (forceRecovery > 0) {
    console.error(`ERROR: innodb_force_recovery is currently set to ${forceRecovery} in my.ini!`)
    console.error('InnoDB is READ-ONLY while innodb_force_recovery > 0.')
    console.error('Remove innodb_force_recovery from C:\\xampp\\mysql\\bin\\my.ini and restart MySQL in XAMPP.')
    process.exitCode = 1
    process.exit()
  }

  if (recreateDb) {
    console.log(`Recreating database "${dbName}"...`)
    await serverPool.query('SET FOREIGN_KEY_CHECKS = 0')
    try {
      await serverPool.query(`DROP DATABASE IF EXISTS ${quoteId(dbName)}`)
    } catch (dropError) {
      console.error(`DROP DATABASE failed: ${dropError.sqlMessage || dropError.message}`)
      console.error(`Stop MySQL in XAMPP, delete the folder "${datadir}${dbName}", start MySQL, then re-run this script with --recreate-db.`)
      process.exitCode = 1
      process.exit()
    }
    await serverPool.query(
      `CREATE DATABASE ${quoteId(dbName)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    )
    await serverPool.query('SET FOREIGN_KEY_CHECKS = 1')
  }

  const dbPool = mysql.createPool({
    ...config.database,
    timezone: 'Z',
  })

  try {
    const [tableRows] = await dbPool.query('SHOW TABLES')
    const key = Object.keys(tableRows[0] ?? {})[0]
    const tables = key ? tableRows.map((row) => row[key]) : []

    const broken = []
    for (const table of tables) {
      try {
        await dbPool.query(`SELECT 1 FROM ${quoteId(table)} LIMIT 1`)
      } catch (error) {
        broken.push({ table, errno: error.errno, message: error.sqlMessage || error.message })
      }
    }

    if (broken.length > 0) {
      console.log(`Found ${broken.length} broken table(s): ${broken.map((b) => b.table).join(', ')}`)
      const conn = await dbPool.getConnection()
      try {
        await conn.query('SET FOREIGN_KEY_CHECKS = 0')
        for (const item of broken) {
          console.log(`  Dropping broken table "${item.table}" (${item.message})...`)
          await conn.query(`DROP TABLE IF EXISTS ${quoteId(item.table)}`)
        }
        await conn.query('SET FOREIGN_KEY_CHECKS = 1')

        // Recreate 001/002 tables if any of them were dropped (001 & 002 use CREATE TABLE IF NOT EXISTS)
        await up001(conn)
        await up002(conn)
      } finally {
        conn.release()
      }
    }

    await runMigrations(dbPool)
    await seedRoles(dbPool)
    await seedDepartments(dbPool)

    // Final verification pass across all expected + present tables
    const expectedCoreTables = [
      'roles', 'departments', 'users', 'user_department_assignments',
      'refresh_tokens', 'password_reset_tokens', 'login_attempts', 'audit_logs',
      'student_profiles', 'advisor_profiles', 'examiner_profiles',
      'academic_years', 'semesters', 'academic_rules', 'student_groups',
      'student_group_members', 'project_submissions', 'project_documents',
      'defense_schedules', 'defense_assessments', 'notifications',
      'document_templates', 'document_ai_jobs', 'document_feedback_items',
      'project_final_results',
    ]
    const [afterRows] = await dbPool.query('SHOW TABLES')
    const afterKey = Object.keys(afterRows[0] ?? {})[0]
    const afterTables = afterKey ? afterRows.map((row) => row[afterKey]) : []
    const afterSet = new Set(afterTables)
    const missingCore = expectedCoreTables.filter((t) => !afterSet.has(t))
    const stillBroken = []
    for (const table of afterTables) {
      try {
        await dbPool.query(`SELECT 1 FROM ${quoteId(table)} LIMIT 1`)
      } catch (error) {
        stillBroken.push({ table, message: error.sqlMessage || error.message })
      }
    }

    if (stillBroken.length > 0 || missingCore.length > 0) {
      if (missingCore.length > 0) {
        console.error(`\nMissing required tables: ${missingCore.join(', ')}`)
      }
      if (stillBroken.length > 0) {
        console.error('\nSome tables are still broken:')
        for (const item of stillBroken) {
          console.error(`  ${item.table}: ${item.message}`)
        }
      }
      console.error('\nRun the full clean rebuild:')
      console.error('  node --env-file-if-exists=.env src/scripts/fix-innodb-tables.js --recreate-db')
      process.exitCode = 1
    } else {
      console.log(`\nSUCCESS: All ${afterTables.length} tables in "${dbName}" are healthy and ready.`)
    }
  } finally {
    await dbPool.end()
  }
} finally {
  await serverPool.end()
}
