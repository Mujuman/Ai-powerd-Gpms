import { useQuery } from '@tanstack/react-query'
import { ProjectCollaborationPanel } from '../../components/projects/ProjectCollaborationPanel'
import api from '../../lib/api'

function message(error, fallback) {
  return error?.response?.data?.message ?? fallback
}

export default function ProjectDocumentsPage() {
  const projectsQuery = useQuery({
    queryKey: ['student-projects'],
    queryFn: async () => (await api.get('/projects/mine')).data.data,
  })
  const defensesQuery = useQuery({
    queryKey: ['student-defenses'],
    queryFn: async () => (await api.get('/projects/mine/defenses')).data.data,
    refetchInterval: 15000,
  })
  const projects = projectsQuery.data ?? []

  return (
    <div className="page-content">
      <div className="page-header">
        <div>
          <h1 className="page-title">Project documents</h1>
          <p className="page-subtitle">
            Upload proposals, research documents, progress reports, and final reports, and respond to advisor feedback items.
          </p>
        </div>
      </div>
      {projectsQuery.isError && <div className="table-error" role="alert">
        {message(projectsQuery.error, 'Could not load your project groups')}
      </div>}
      {defensesQuery.isError && <div className="table-error" role="alert">
        {message(defensesQuery.error, 'Could not check defense correction requirements')}
      </div>}

      {projectsQuery.isLoading && <div className="table-loading" aria-busy="true">Loading project groups…</div>}
      {projects.map((project) => (
        <section className="academic-card" key={project.groupId}>
          <h2 className="section-title">{project.groupName}</h2>
          <ProjectCollaborationPanel
            groupId={project.groupId}
            role="student"
            mode="documents"
            correctionAllowed={defensesQuery.data?.some((schedule) =>
              schedule.groupId === project.groupId
              && schedule.results?.some((result) => result.outcome === 'revision_required')) === true}
          />
        </section>
      ))}
      {!projectsQuery.isLoading && projects.length === 0 && (
        <section className="academic-card">
          <p className="muted-copy">Your active project group documents will appear here once a group is created.</p>
        </section>
      )}
    </div>
  )
}
