import { pool } from '../database/pool.js'
import { config } from '../config/env.js'

function quoteId(name) {
  return `\`${String(name).replace(/`/g, '``')}\``
}

try {
  const [tableRows] = await pool.query('SHOW TABLES')
  const key = Object.keys(tableRows[0] ?? {})[0]
  const tables = key ? tableRows.map((row) => row[key]) : []

  console.log(`Checking ${tables.length} table(s) in database "${config.database.database}"...`)
  const broken = []

  for (const table of tables) {
    try {
      const [countRows] = await pool.query(`SELECT COUNT(*) AS rowCount FROM ${quoteId(table)}`)
      console.log(`  OK      ${table} (${countRows[0].rowCount} rows)`)
    } catch (error) {
      broken.push({ table, errno: error.errno, message: error.sqlMessage || error.message })
      console.log(`  BROKEN  ${table} -> [${error.errno ?? error.code}] ${error.sqlMessage || error.message}`)
    }
  }

  if (broken.length === 0) {
    console.log('\nAll tables are readable by InnoDB.')
  } else {
    console.log(`\nFound ${broken.length} broken table(s) in InnoDB.`)
    console.log('To cleanly recreate the schema (dev reset):')
    console.log(`  DROP DATABASE \`${config.database.database}\`;`)
    console.log(`  CREATE DATABASE \`${config.database.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`)
    console.log('Then run:')
    console.log('  npm --prefix backend run db:setup')
    console.log('  npm --prefix backend run db:bootstrap-admin')
    process.exitCode = 1
  }
} finally {
  await pool.end()
}
