import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, FileCheck2, FileText, GitCompare, Sparkles, SpellCheck } from 'lucide-react'
import { Link, NavLink, useSearchParams } from 'react-router-dom'
import api from '../../lib/api'
import { EmptyState, LoadingSkeleton, StatusBadge } from '../../components/ui/SharedUi'

const TOOL_TABS = [
  { to: '/advisor/documents', label: 'Overview', icon: FileText, end: true },
  { to: '/advisor/documents/template-check', label: 'Template check', icon: FileCheck2 },
  { to: '/advisor/documents/grammar-check', label: 'Grammar check', icon: SpellCheck },
  { to: '/advisor/documents/summary', label: 'AI summary', icon: Sparkles },
  { to: '/advisor/documents/compare', label: 'Version compare', icon: GitCompare },
]

export function useAdvisorDocumentWorkspace() {
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedGroupId = searchParams.get('groupId') || ''
  const requestedDocumentId = searchParams.get('documentId') || ''

  const projectsQuery = useQuery({
    queryKey: ['advisor-projects'],
    queryFn: async () => (await api.get('/projects/advisor/projects')).data.data,
  })

  const projects = projectsQuery.data ?? []
  const activeProject = useMemo(
    () => projects.find((p) => p.groupId === requestedGroupId) ?? projects[0] ?? null,
    [projects, requestedGroupId],
  )
  const groupId = activeProject?.groupId || ''

  const documentsQuery = useQuery({
    queryKey: ['project-documents', groupId],
    enabled: Boolean(groupId),
    queryFn: async () => (await api.get(`/projects/groups/${groupId}/documents`)).data.data,
  })

  const documents = documentsQuery.data ?? []
  const selectedDocument = useMemo(
    () => documents.find((d) => d.id === requestedDocumentId) ?? documents[0] ?? null,
    [documents, requestedDocumentId],
  )

  function setGroupId(nextGroupId) {
    const next = new URLSearchParams(searchParams)
    if (nextGroupId) next.set('groupId', nextGroupId)
    else next.delete('groupId')
    next.delete('documentId')
    setSearchParams(next, { replace: true })
  }

  function setDocumentId(nextDocId) {
    const next = new URLSearchParams(searchParams)
    if (groupId) next.set('groupId', groupId)
    if (nextDocId) next.set('documentId', nextDocId)
    else next.delete('documentId')
    setSearchParams(next, { replace: true })
  }

  function toolUrl(path, extraDocId = null) {
    const params = new URLSearchParams()
    if (groupId) params.set('groupId', groupId)
    const docId = extraDocId || selectedDocument?.id
    if (docId) params.set('documentId', docId)
    const qs = params.toString()
    return qs ? `${path}?${qs}` : path
  }

  return {
    projectsQuery,
    projects,
    activeProject,
    groupId,
    setGroupId,
    documentsQuery,
    documents,
    selectedDocument,
    setDocumentId,
    toolUrl,
  }
}

export function AdvisorDocumentSubnav({
  projects,
  activeProject,
  onSelectGroup,
  groupId,
  showBack = true,
}) {
  const querySuffix = groupId ? `?groupId=${encodeURIComponent(groupId)}` : ''

  return (
    <div className="advisor-doc-subnav-wrap">
      <div className="advisor-subnav-top">
        {showBack ? (
          <Link className="btn-secondary advisor-back-link" to={`/advisor/documents${querySuffix}`}>
            <ArrowLeft size={15} /> Back to document overview
          </Link>
        ) : (
          <span className="muted-copy">
            {activeProject
              ? `${activeProject.groupName} · ${activeProject.departmentName}`
              : 'Advisor document workspace'}
          </span>
        )}
        {activeProject && <StatusBadge status={activeProject.assignmentStatus ?? 'accepted'} />}
      </div>

      {projects.length > 1 && (
        <label className="form-field department-select">
          <span className="form-label">Project group</span>
          <select
            className="form-input"
            value={groupId}
            onChange={(e) => onSelectGroup(e.target.value)}
          >
            {projects.map((p) => (
              <option key={p.groupId} value={p.groupId}>
                {p.groupName} — {p.title ?? 'Proposal pending'}
              </option>
            ))}
          </select>
        </label>
      )}

      <nav className="advisor-tool-tabs" aria-label="Advisor document review tools">
        {TOOL_TABS.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={`${to}${querySuffix}`}
            end={end}
            className={({ isActive }) => `advisor-tool-tab${isActive ? ' active' : ''}`}
          >
            <Icon size={15} aria-hidden="true" />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  )
}

export function JobDurationLabel({ job }) {
  const isRunning = job?.status === 'Pending' || job?.status === 'Processing'
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (!isRunning) return undefined
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isRunning, job?.id, job?.updatedAt])

  if (!job?.createdAt) return null

  const createdMs = new Date(job.createdAt).getTime()
  const updatedMs = new Date(job.updatedAt || job.createdAt).getTime()
  const completedMs = job.completedAt ? new Date(job.completedAt).getTime() : updatedMs

  // If a job was retried later (updatedAt jumped past an earlier run while running), anchor live timer cleanly
  const startMs = createdMs
  const endMs = isRunning ? Math.max(nowMs, startMs) : Math.max(completedMs, updatedMs, startMs)
  const totalSeconds = Math.max(0, Math.round((endMs - startMs) / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  const formatted = `${minutes}m ${String(seconds).padStart(2, '0')}s`

  if (isRunning) return <>Elapsed: {formatted}</>
  if (job.status === 'Failed') return <>Failed after {formatted}</>
  return <>Completed in {formatted}</>
}

export function AdvisorWorkspaceGuard({ projectsQuery, projects, children }) {
  if (projectsQuery.isError) {
    return (
      <div className="table-error" role="alert">
        {projectsQuery.error?.response?.data?.message ?? 'Could not load assigned projects'}
      </div>
    )
  }
  if (projectsQuery.isLoading) return <LoadingSkeleton rows={4} />
  if (projects.length === 0) {
    return (
      <section className="academic-card">
        <EmptyState
          title="No assigned project groups"
          description="Once a Department Head assigns a project group to you, its documents and AI review tools will appear here."
        />
      </section>
    )
  }
  return children
}
