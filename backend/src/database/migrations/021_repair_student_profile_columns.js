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

export async function up(connection) {
  await ensureColumn(
    connection,
    'student_profiles',
    'program',
    'ALTER TABLE student_profiles ADD COLUMN program VARCHAR(120) NULL AFTER department_id',
  )
  await ensureColumn(
    connection,
    'student_profiles',
    'cohort',
    'ALTER TABLE student_profiles ADD COLUMN cohort VARCHAR(32) NULL AFTER program',
  )
  await ensureColumn(
    connection,
    'student_profiles',
    'year_level',
    'ALTER TABLE student_profiles ADD COLUMN year_level TINYINT UNSIGNED NULL AFTER cohort',
  )
  await ensureColumn(
    connection,
    'student_profiles',
    'phone',
    'ALTER TABLE student_profiles ADD COLUMN phone VARCHAR(32) NULL AFTER year_level',
  )
}
