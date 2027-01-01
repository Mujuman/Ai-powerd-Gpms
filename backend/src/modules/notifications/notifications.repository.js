export async function insertNotification(connection, notification) {
  await connection.execute(
    `INSERT INTO notifications (id, user_id, category, title, message, link)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      notification.id,
      notification.userId,
      notification.category,
      notification.title,
      notification.message,
      notification.link ?? null,
    ],
  )
}

export async function listNotificationsForUser(databasePool, userId, { limit = 30, unreadOnly = false } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30))
  const unreadClause = unreadOnly ? 'AND is_read = FALSE' : ''
  const [rows] = await databasePool.execute(
    `SELECT id, category, title, message, link, is_read AS isRead,
            read_at AS readAt, created_at AS createdAt
       FROM notifications
      WHERE user_id = ? ${unreadClause}
      ORDER BY created_at DESC, id DESC
      LIMIT ?`,
    [userId, safeLimit],
  )
  return rows.map((row) => ({
    ...row,
    isRead: Boolean(row.isRead),
  }))
}

export async function countUnreadForUser(databasePool, userId) {
  const [rows] = await databasePool.execute(
    `SELECT COUNT(*) AS unreadCount
       FROM notifications
      WHERE user_id = ? AND is_read = FALSE`,
    [userId],
  )
  return Number(rows[0]?.unreadCount ?? 0)
}

export async function markNotificationRead(databasePool, notificationId, userId) {
  const [result] = await databasePool.execute(
    `UPDATE notifications
        SET is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP(3))
      WHERE id = ? AND user_id = ?`,
    [notificationId, userId],
  )
  return result.affectedRows > 0
}

export async function markAllNotificationsRead(databasePool, userId) {
  await databasePool.execute(
    `UPDATE notifications
        SET is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP(3))
      WHERE user_id = ? AND is_read = FALSE`,
    [userId],
  )
}

export async function deleteNotificationForUser(databasePool, notificationId, userId) {
  const [result] = await databasePool.execute(
    'DELETE FROM notifications WHERE id = ? AND user_id = ?',
    [notificationId, userId],
  )
  return result.affectedRows > 0
}

export async function deleteAllNotificationsForUser(databasePool, userId) {
  const [result] = await databasePool.execute(
    'DELETE FROM notifications WHERE user_id = ?',
    [userId],
  )
  return Number(result.affectedRows ?? 0)
}

export async function listDepartmentHeadIds(connection, departmentId) {
  const [rows] = await connection.execute(
    `SELECT u.id AS userId
       FROM user_department_assignments uda
       JOIN users u ON u.id = uda.user_id
       JOIN roles r ON r.id = u.role_id
      WHERE uda.department_id = ? AND uda.is_active = TRUE
        AND u.is_active = TRUE AND r.code = 'department_head'`,
    [departmentId],
  )
  return rows.map((row) => row.userId)
}

export async function listActiveGroupMemberIds(connection, groupId) {
  const [rows] = await connection.execute(
    `SELECT student_user_id AS userId
       FROM student_group_members
      WHERE group_id = ? AND is_active = TRUE`,
    [groupId],
  )
  return rows.map((row) => row.userId)
}
