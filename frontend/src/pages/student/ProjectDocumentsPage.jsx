import { useQuery } from '@tanstack/react-query'
import { Download, FileText } from 'lucide-react'
import { ProjectCollaborationPanel } from '../../components/projects/ProjectCollaborationPanel'
import { StatusBadge } from '../../components/ui/SharedUi'
import api from '../../lib/api'
import { publishToast } from '../../lib/toastBus'

function message(error, fallback) {
  return error?.response?.data?.message ?? fallback
}

const STAGE_LABELS = {
  proposal: 'Proposal',
  research: 'Research paper',
  documentation: 'Documentation',
  final_report: 'Final report',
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
  const activeTemplatesQuery = useQuery({
    queryKey: ['student-active-template-files'],
    queryFn: async () => (await api.get('/projects/templates/active')).data.data,
  })

  const projects = projectsQuery.data ?? []
  const activeTemplates = activeTemplatesQuery.data ?? []

  async function downloadTemplate(tpl) {
    try {
      const response = await api.get(`/projects/templates/${tpl.id}/download`, {
        responseType: 'blob',
      })
      const url = URL.createObjectURL(response.data)
      const link = window.document.createElement('a')
      link.href = url
      link.download = tpl.originalFilename || `${tpl.title}.docx`
      window.document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      publishToast({ type: 'success', message: `Downloaded ${tpl.originalFilename || tpl.title}.` })
    } catch (error) {
      publishToast({
        type: 'error',
        message: message(error, 'Could not download the department template file'),
      })
    }
  }

  return (
    <div className="page-content">
      <div className="page-header">
        <div>
          <h1 className="page-title">Project documents</h1>
          <p className="page-subtitle">
            Download official department templates, upload project stage documents, and respond to advisor feedback items.
          </p>
        </div>
      </div>

      {projectsQuery.isError && <div className="table-error" role="alert">
        {message(projectsQuery.error, 'Could not load your project groups')}
      </div>}
      {defensesQuery.isError && <div className="table-error" role="alert">
        {message(defensesQuery.error, 'Could not check defense correction requirements')}
      </div>}

      {activeTemplates.length > 0 && (
        <section className="academic-card">
          <div className="page-header">
            <div>
              <h2 className="section-title">Department document templates</h2>
              <p className="page-subtitle">
                Download your department’s official formatting template before writing and uploading each document stage.
              </p>
            </div>
          </div>
          <div className="stacked-card-list">
            {activeTemplates.map((tpl) => (
              <article key={tpl.id} className="stacked-card-item">
                <div className="page-header">
                  <div>
                    <strong>
                      <FileText size={15} style={{ verticalAlign: 'text-bottom', marginRight: '0.35rem' }} />
                      {tpl.title}
                    </strong>
                    <p className="muted-copy">
                      {STAGE_LABELS[tpl.documentCategory] ?? tpl.documentCategory.replaceAll('_', ' ')}
                      {' · '}Version {tpl.version}
                      {tpl.originalFilename ? ` · ${tpl.originalFilename}` : ''}
                      {tpl.sizeBytes ? ` (${Math.max(1, Math.round(tpl.sizeBytes / 1024))} KB)` : ''}
                    </p>
                    {tpl.description && <p className="muted-copy">{tpl.description}</p>}
                  </div>
                  <div className="action-row">
                    <StatusBadge status="active" label="Active template" />
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => downloadTemplate(tpl)}
                    >
                      <Download size={14} /> Download template
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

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
