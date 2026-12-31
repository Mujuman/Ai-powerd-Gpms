function parseJson(value) {
  if (typeof value !== 'string') return value ?? null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

export async function recordAudit(connection, event) {
  await connection.execute(
    `INSERT INTO audit_logs
       (user_id, action, target_type, target_id, remote_address, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      event.userId ?? null,
      event.action,
      event.targetType ?? null,
      event.targetId ?? null,
      event.remoteAddress ?? null,
      event.metadata ? JSON.stringify(event.metadata) : null,
    ],
  )
}

export async function listAuditLogs(databasePool, filters = {}) {
  const { page = 1, limit = 30, action, targetType, userId, search, fromDate, toDate } = filters
  const offset = (page - 1) * limit
  const clauses = []
  const params = []

  if (action) {
    clauses.push('al.action = ?')
    params.push(action)
  }
  if (targetType) {
    clauses.push('al.target_type = ?')
    params.push(targetType)
  }
  if (userId) {
    clauses.push('al.user_id = ?')
    params.push(userId)
  }
  if (fromDate) {
    clauses.push('al.created_at >= ?')
    params.push(`${fromDate} 00:00:00.000`)
  }
  if (toDate) {
    clauses.push('al.created_at <= ?')
    params.push(`${toDate} 23:59:59.999`)
  }
  if (search) {
    clauses.push('(al.action LIKE ? OR al.target_id LIKE ? OR u.full_name LIKE ? OR u.email LIKE ?)')
    const pattern = `%${search}%`
    params.push(pattern, pattern, pattern, pattern)
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const [countRows] = await databasePool.execute(
    `SELECT COUNT(*) AS total
       FROM audit_logs al
       LEFT JOIN users u ON u.id = al.user_id
      ${where}`,
    params,
  )
  const total = Number(countRows[0]?.total ?? 0)

  const [rows] = await databasePool.execute(
    `SELECT al.id, al.user_id AS userId, u.full_name AS actorName, u.email AS actorEmail,
            r.code AS actorRole, al.action, al.target_type AS targetType,
            al.target_id AS targetId, al.remote_address AS remoteAddress,
            al.metadata_json AS metadata, al.created_at AS createdAt
       FROM audit_logs al
       LEFT JOIN users u ON u.id = al.user_id
       LEFT JOIN roles r ON r.id = u.role_id
      ${where}
      ORDER BY al.created_at DESC, al.id DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  )

  return {
    data: rows.map((row) => ({ ...row, metadata: parseJson(row.metadata) })),
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  }
}

export async function listAuditActions(databasePool) {
  const [rows] = await databasePool.execute(
    'SELECT DISTINCT action FROM audit_logs ORDER BY action ASC',
  )
  return rows.map((row) => row.action)
}
