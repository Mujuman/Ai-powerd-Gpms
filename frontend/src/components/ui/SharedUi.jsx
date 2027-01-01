import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bell,
  Check,
  CheckCheck,
  ChevronRight,
  FolderOpen,
  Trash2,
} from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import api from '../../lib/api'

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="page-header">
      <div>
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="action-row">{actions}</div>}
    </div>
  )
}

export function Card({ id, title, subtitle, actions, children, className = '' }) {
  return (
    <section id={id} className={`academic-card ${className}`.trim()}>
      {(title || subtitle || actions) && (
        <div className="page-header">
          <div>
            {title && <h2 className="section-title">{title}</h2>}
            {subtitle && <p className="page-subtitle">{subtitle}</p>}
          </div>
          {actions && <div className="action-row">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  )
}

const STATUS_TONES = {
  approved: 'status-active',
  accepted: 'status-active',
  passed: 'status-active',
  pass: 'status-active',
  confirmed: 'status-info',
  draft: 'status-warning',
  archived: 'dept-chip',
  completed: 'status-active',
  locked: 'status-active',
  active: 'status-active',
  low: 'status-active',
  open: 'status-warning',
  pending: 'status-warning',
  processing: 'status-warning',
  warnings: 'status-warning',
  warning: 'status-warning',
  medium: 'status-info',
  potential: 'status-warning',
  addressed: 'status-info',
  submitted: 'status-info',
  scheduled: 'status-info',
  ready: 'status-info',
  rejected: 'status-inactive',
  failed: 'status-inactive',
  fail: 'status-inactive',
  high: 'status-inactive',
  cancelled: 'status-inactive',
  withdrawn: 'status-inactive',
  inactive: 'status-inactive',
  not_checked: 'dept-chip',
}

export function StatusBadge({ status, label }) {
  const key = String(status ?? '').toLowerCase()
  const cls = STATUS_TONES[key] ?? 'dept-chip'
  const text = label ?? String(status ?? '—').replaceAll('_', ' ')
  return <span className={cls}>{text}</span>
}

export function EmptyState({ icon: Icon = FolderOpen, title, description, action }) {
  return (
    <div className="ui-empty-state" role="status">
      <div className="ui-empty-icon" aria-hidden="true">
        <Icon size={24} />
      </div>
      <h3 className="ui-empty-title">{title}</h3>
      {description && <p className="muted-copy">{description}</p>}
      {action && <div className="ui-empty-action">{action}</div>}
    </div>
  )
}

export function LoadingSkeleton({ rows = 3 }) {
  return (
    <div className="ui-skeleton-stack" aria-busy="true" aria-label="Loading content">
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="ui-skeleton-line" />
      ))}
    </div>
  )
}

const SEGMENT_LABELS = {
  admin: 'Admin',
  head: 'Department Head',
  advisor: 'Advisor',
  examiner: 'Examiner',
  student: 'Student',
  dashboard: 'Dashboard',
  users: 'Department Heads',
  departments: 'Departments',
  academics: 'Academic Calendar',
  'audit-logs': 'Audit Logs',
  students: 'Students',
  groups: 'Project Groups',
  staff: 'Advisors & Examiners',
  projects: 'Projects',
  'advisor-assignments': 'Advisor Assignments',
  'examiner-assignments': 'Examiner Assignments',
  results: 'Final Results',
  defenses: 'Defenses',
  templates: 'Document Templates',
  rules: 'Department Rules',
  documents: 'Document Review',
  'template-check': 'Template Check',
  'grammar-check': 'Grammar Check',
  summary: 'AI Summary',
  compare: 'Version Compare',
  chat: 'Project Chat',
  project: 'Project Group',
  'title-ideas': 'Title Ideas',
  proposal: 'Proposal',
  'advisor-chat': 'Advisor Chat',
  defense: 'Defense & Results',
  'academic-record': 'Academic Record',
  account: 'Account',
  'change-password': 'Change Password',
}

export function Breadcrumbs() {
  const { pathname } = useLocation()
  const segments = pathname.split('/').filter(Boolean)
  if (!segments.length) return null

  return (
    <nav className="ui-breadcrumbs" aria-label="Breadcrumb">
      <ol>
        {segments.map((segment, index) => {
          const to = `/${segments.slice(0, index + 1).join('/')}`
          const label = SEGMENT_LABELS[segment] ?? segment.replaceAll('-', ' ')
          const isLast = index === segments.length - 1
          return (
            <li key={to}>
              {index > 0 && <ChevronRight size={14} aria-hidden="true" className="ui-breadcrumb-sep" />}
              {isLast ? (
                <span aria-current="page" className="ui-breadcrumb-current">{label}</span>
              ) : (
                <Link to={to} className="ui-breadcrumb-link">{label}</Link>
              )}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

export function NotificationBell() {
  const [open, setOpen] = useState(false)
  const containerRef = useRef(null)
  const queryClient = useQueryClient()

  useEffect(() => {
    function onPointerDown(event) {
      if (!containerRef.current?.contains(event.target)) setOpen(false)
    }
    function onKeyDown(event) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  const notificationsQuery = useQuery({
    queryKey: ['my-notifications'],
    queryFn: async () => (await api.get('/notifications', { params: { limit: 20 } })).data.data,
    refetchInterval: 20000,
  })

  const markReadMutation = useMutation({
    meta: { toast: false },
    mutationFn: async (id) => (await api.patch(`/notifications/${id}/read`)).data.data,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['my-notifications'] }),
  })

  const markAllMutation = useMutation({
    meta: { toast: false },
    mutationFn: async () => (await api.post('/notifications/read-all')).data.data,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['my-notifications'] }),
  })

  const deleteNotificationMutation = useMutation({
    meta: { toast: false },
    mutationFn: async (id) => (await api.delete(`/notifications/${id}`)).data.data,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['my-notifications'] }),
  })

  const clearAllMutation = useMutation({
    meta: { toast: false },
    mutationFn: async () => (await api.delete('/notifications')).data.data,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['my-notifications'] }),
  })

  const items = notificationsQuery.data?.items ?? []
  const unreadCount = notificationsQuery.data?.unreadCount ?? 0

  return (
    <div className="ui-notif-wrapper" ref={containerRef}>
      <button
        type="button"
        className="btn-icon ui-notif-trigger"
        aria-label={`Notifications (${unreadCount} unread)`}
        aria-expanded={open}
        title="Notifications"
        onClick={() => setOpen((current) => !current)}
      >
        <Bell size={18} />
        {unreadCount > 0 && (
          <span className="ui-notif-badge" aria-hidden="true">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="ui-notif-popover" role="region" aria-label="Notifications panel">
          <div className="ui-notif-header">
            <strong>Notifications</strong>
            <div className="ui-notif-header-actions">
              {unreadCount > 0 && (
                <button
                  type="button"
                  className="ui-notif-markall"
                  disabled={markAllMutation.isPending}
                  onClick={() => markAllMutation.mutate()}
                >
                  <CheckCheck size={14} /> Mark all read
                </button>
              )}
              {items.length > 0 && (
                <button
                  type="button"
                  className="ui-notif-clearall"
                  disabled={clearAllMutation.isPending}
                  onClick={() => clearAllMutation.mutate()}
                >
                  <Trash2 size={13} /> Clear all
                </button>
              )}
            </div>
          </div>
          <div className="ui-notif-list">
            {items.length === 0 ? (
              <p className="muted-copy ui-notif-empty">You are all caught up.</p>
            ) : items.map((item) => (
              <div
                key={item.id}
                className={`ui-notif-item${item.isRead ? '' : ' is-unread'}`}
              >
                <div className="ui-notif-item-top">
                  <strong>{item.title}</strong>
                  <div className="ui-notif-item-actions">
                    {!item.isRead && (
                      <button
                        type="button"
                        className="ui-notif-read-btn"
                        aria-label="Mark notification as read"
                        title="Mark as read"
                        onClick={() => markReadMutation.mutate(item.id)}
                      >
                        <Check size={14} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="ui-notif-delete-btn"
                      aria-label="Delete notification"
                      title="Delete notification"
                      disabled={deleteNotificationMutation.isPending}
                      onClick={() => deleteNotificationMutation.mutate(item.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
                <p>{item.message}</p>
                <div className="ui-notif-item-meta">
                  <span>{new Date(item.createdAt).toLocaleString()}</span>
                  {item.link && (
                    <Link to={item.link} onClick={() => setOpen(false)}>
                      Open
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function StudentProgressStepper({ project, documents = [], defenses = [] }) {
  const hasGroup = Boolean(project)
  const hasTitle = Boolean(project?.submissionId) && project?.submissionStatus !== 'withdrawn'
  const titleApproved = project?.submissionStatus === 'approved'
  const hasAdvisor = Boolean(project?.advisorName)
  const hasDocuments = documents.length > 0
  const hasDefense = defenses.length > 0
  const hasFinalResult = defenses.some((d) =>
    Array.isArray(d.results) && d.results.some((r) => r.studentGrades?.length > 0))

  const steps = [
    { key: 'group', label: 'Group', done: hasGroup, to: '/student/project' },
    { key: 'title', label: 'Title', done: titleApproved, active: hasGroup && !titleApproved, to: '/student/project/title-ideas' },
    { key: 'advisor', label: 'Advisor', done: hasAdvisor, active: titleApproved && !hasAdvisor, to: '/student/project/advisor-chat' },
    { key: 'proposal', label: 'Proposal & Docs', done: titleApproved && hasDocuments, active: hasAdvisor && !hasDocuments, to: '/student/project/documents' },
    { key: 'defense', label: 'Defense', done: hasDefense, active: hasDocuments && !hasDefense, to: '/student/project/defense' },
    { key: 'result', label: 'Result', done: hasFinalResult, active: hasDefense && !hasFinalResult, to: '/student/project/defense' },
  ]

  return (
    <section className="academic-card ui-stepper-card" aria-label="Graduation project progress">
      <div className="ui-stepper-header">
        <h2 className="section-title">Project milestone tracker</h2>
        <span className="muted-copy">
          {steps.filter((s) => s.done).length} of {steps.length} milestones completed
        </span>
      </div>
      <ol className="ui-stepper-list">
        {steps.map((step, index) => (
          <li
            key={step.key}
            className={`ui-stepper-step${step.done ? ' is-done' : step.active ? ' is-active' : ''}`}
          >
            <Link to={step.to} className="ui-stepper-link">
              <span className="ui-stepper-dot" aria-hidden="true">
                {step.done ? <Check size={14} /> : index + 1}
              </span>
              <span className="ui-stepper-label">{step.label}</span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  )
}
