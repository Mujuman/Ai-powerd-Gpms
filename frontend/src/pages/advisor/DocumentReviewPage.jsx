import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ProjectCollaborationPanel } from '../../components/projects/ProjectCollaborationPanel'
import { EmptyState, LoadingSkeleton, PageHeader, StatusBadge } from '../../components/ui/SharedUi'
import api from '../../lib/api'

export default function AdvisorDocumentReviewPage() {
  const [selectedGroupId, setSelectedGroupId] = useState('')
  const projectsQuery = useQuery({
    queryKey: ['advisor-projects'],
    queryFn: async () => (await api.get('/projects/advisor/projects')).data.data,
  })
  const projects = projectsQuery.data ?? []
  const activeProject = projects.find((p) => p.groupId === selectedGroupId) ?? projects[0]

  return (
    <div className="page-content">
      <PageHeader
        title="Document review & AI workspace"
        subtitle="Inspect template compliance reports, run grammar checks, generate AI abstracts, compare document versions, and manage feedback items."
      />

      {projectsQuery.isError && (
        <div className="table-error" role="alert">
          {projectsQuery.error?.response?.data?.message ?? 'Could not load assigned projects'}
        </div>
      )}

      {projectsQuery.isLoading && <LoadingSkeleton rows={4} />}

      {!projectsQuery.isLoading && projects.length === 0 && (
        <section className="academic-card">
          <EmptyState
            title="No assigned project groups"
            description="Once a Department Head assigns a project group to you, its uploaded documents and review tools will appear here."
          />
        </section>
      )}

      {activeProject && (
        <>
          {projects.length > 1 && (
            <label className="form-field department-select">
              <span className="form-label">Select project group</span>
              <select
                className="form-input"
                value={activeProject.groupId}
                onChange={(event) => setSelectedGroupId(event.target.value)}
              >
                {projects.map((project) => (
                  <option key={project.groupId} value={project.groupId}>
                    {project.groupName} — {project.title ?? 'Proposal pending'}
                  </option>
                ))}
              </select>
            </label>
          )}

          <section className="academic-card">
            <div className="page-header">
              <div>
                <h2 className="section-title">{activeProject.groupName}</h2>
                <p className="page-subtitle">
                  {activeProject.title ?? 'Proposal not submitted yet'} · {activeProject.departmentName}
                </p>
              </div>
              <StatusBadge status={activeProject.assignmentStatus ?? 'accepted'} />
            </div>
            <ProjectCollaborationPanel
              groupId={activeProject.groupId}
              role="academic_advisor"
              mode="documents"
            />
          </section>
        </>
      )}
    </div>
  )
}
