import { randomUUID } from 'node:crypto'
import { pool } from '../../database/pool.js'
import { HttpError } from '../../utils/http-error.js'
import * as repository from './notifications.repository.js'

export async function notifyUsers(connection, userIds, { category, title, message, link = null }) {
  const uniqueIds = [...new Set((userIds ?? []).filter(Boolean))]
  for (const userId of uniqueIds) {
    await repository.insertNotification(connection, {
      id: randomUUID(),
      userId,
      category,
      title: String(title).slice(0, 180),
      message: String(message),
      link,
    })
  }
}

export async function notifyGroupStudents(connection, groupId, payload, excludeUserId = null) {
  const memberIds = await repository.listActiveGroupMemberIds(connection, groupId)
  const targetIds = excludeUserId
    ? memberIds.filter((id) => id !== excludeUserId)
    : memberIds
  await notifyUsers(connection, targetIds, payload)
}

export async function notifyDepartmentHeads(connection, departmentId, payload, excludeUserId = null) {
  const headIds = await repository.listDepartmentHeadIds(connection, departmentId)
  const targetIds = excludeUserId
    ? headIds.filter((id) => id !== excludeUserId)
    : headIds
  await notifyUsers(connection, targetIds, payload)
}

export async function listMyNotifications(userId, query = {}) {
  const [items, unreadCount] = await Promise.all([
    repository.listNotificationsForUser(pool, userId, query),
    repository.countUnreadForUser(pool, userId),
  ])
  return { items, unreadCount }
}

export async function markAsRead(notificationId, userId) {
  const updated = await repository.markNotificationRead(pool, notificationId, userId)
  if (!updated) throw new HttpError(404, 'Notification not found')
  return { id: notificationId, isRead: true }
}

export async function markAllAsRead(userId) {
  await repository.markAllNotificationsRead(pool, userId)
  return { unreadCount: 0 }
}

export async function deleteNotification(notificationId, userId) {
  const deleted = await repository.deleteNotificationForUser(pool, notificationId, userId)
  if (!deleted) throw new HttpError(404, 'Notification not found')
  return { deleted: true, id: notificationId }
}

export async function clearAllNotifications(userId) {
  const deletedCount = await repository.deleteAllNotificationsForUser(pool, userId)
  return { cleared: true, deletedCount }
}
