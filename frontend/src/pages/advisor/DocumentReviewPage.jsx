import { Download, FileCheck2, GitCompare, Sparkles, SpellCheck } from 'lucide-react'
import { Link } from 'react-router-dom'
import api from '../../lib/api'
import { publishToast } from '../../lib/toastBus'
import { ProjectCollaborationPanel } from '../../components/projects/ProjectCollaborationPanel'
import { EmptyState, LoadingSkeleton, PageHeader, StatusBadge } from '../../components/ui/SharedUi'
import {
  AdvisorDocumentSubnav,
  AdvisorWorkspaceGuard,
  useAdvisorDocumentWorkspace,
} from './AdvisorDocumentSubnav'

const TOOL_CARDS = [
  {
    path: '/advisor/documents/template-check',
    title: 'Template compliance check',
    description: 'Check margins, fonts, required elements, and semantic headings against the confirmed department template.',
    icon: FileCheck2,
  },
  {
    path: '/advisor/documents/grammar-check',
    title: 'English grammar check',
    description: 'Run LanguageTool grammar and spelling review with sentence evidence, rule IDs, and page locations.',
    icon: SpellCheck,
  },
  {
    path: '/advisor/documents/summary',
    title: 'AI abstract summary',
    description: 'Generate an advisory ~20-line abstract across 10 representative document sections using Llama 3.2.',
    icon: Sparkles,
  },
  {
    path: '/advisor/documents/compare',
    title: 'Compare document versions',
    description: 'Inspect line additions, removals, word delta, and semantic similarity between two uploads.',
    icon: GitCompare,
  },
]

export default function AdvisorDocumentReviewPage() {
  const ws = useAdvisorDocumentWorkspace()

  async function downloadDocument(doc) {
    try {
      const response = await api.get(`/projects/documents/${doc.id}/download`, { responseType: 'blob' })
      const url = URL.createObjectURL(response.data)
      const link = window.document.createElement('a')
      link.href = url
      link.download = doc.fileName
      window.document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      publishToast({
        type: 'error',
        message: error?.response?.data?.message ?? 'Could not download the document',
      })
    }
  }

  return (
    <div className="page-content">
      <PageHeader
        title="Advisor document workspace"
        subtitle="Inspect uploaded project versions, launch individual AI analysis tools, and track student feedback items."
      />

      <AdvisorWorkspaceGuard projectsQuery={ws.projectsQuery} projects={ws.projects}>
        {ws.activeProject && (
          <>
            <AdvisorDocumentSubnav
              projects={ws.projects}
              activeProject={ws.activeProject}
              groupId={ws.groupId}
              onSelectGroup={ws.setGroupId}
              showBack={false}
            />

            <section className="academic-card">
              <div className="page-header">
                <div>
                  <h2 className="section-title">Uploaded versions & stages</h2>
                  <p className="page-subtitle">
                    {ws.activeProject.title ?? 'Proposal not submitted yet'} · {ws.documents.length} uploaded file(s)
                  </p>
                </div>
              </div>

              {ws.documentsQuery.isLoading && <LoadingSkeleton rows={3} />}
              {!ws.documentsQuery.isLoading && ws.documents.length === 0 && (
                <EmptyState
                  title="No student documents uploaded yet"
                  description="Once students upload a proposal, research paper, or final report, each version will appear here."
                />
              )}

              {ws.documents.length > 0 && (
                <div className="stacked-card-list">
                  {ws.documents.map((doc) => (
                    <article key={doc.id} className="stacked-card-item">
                      <div className="page-header">
                        <div>
                          <strong>{doc.fileName}</strong>
                          <p className="muted-copy">
                            {doc.documentCategory.replaceAll('_', ' ')} · Version {doc.version} · Uploaded by {doc.uploaderName} on{' '}
                            {new Date(doc.uploadedAt).toLocaleString()}
                          </p>
                        </div>
                        <div className="action-row">
                          <StatusBadge
                            status={doc.templateCheckStatus ?? 'not_checked'}
                            label={`Template: ${(doc.templateCheckStatus ?? 'not_checked').replaceAll('_', ' ')}`}
                          />
                        </div>
                      </div>
                      <div className="action-row wrap-actions">
                        <button type="button" className="btn-secondary" onClick={() => downloadDocument(doc)}>
                          <Download size={14} /> Download
                        </button>
                        <Link className="btn-secondary" to={ws.toolUrl('/advisor/documents/template-check', doc.id)}>
                          <FileCheck2 size={14} /> Template check
                        </Link>
                        <Link className="btn-secondary" to={ws.toolUrl('/advisor/documents/grammar-check', doc.id)}>
                          <SpellCheck size={14} /> Grammar check
                        </Link>
                        <Link className="btn-primary" to={ws.toolUrl('/advisor/documents/summary', doc.id)}>
                          <Sparkles size={14} /> AI summary
                        </Link>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>

            <section className="academic-card">
              <h2 className="section-title">Document AI tools</h2>
              <div className="advisor-tool-grid">
                {TOOL_CARDS.map(({ path, title, description, icon: Icon }) => (
                  <Link key={path} to={ws.toolUrl(path)} className="advisor-tool-card">
                    <div className="advisor-tool-card-icon" aria-hidden="true">
                      <Icon size={20} />
                    </div>
                    <div>
                      <strong>{title}</strong>
                      <p className="muted-copy">{description}</p>
                    </div>
                  </Link>
                ))}
              </div>
            </section>

            <ProjectCollaborationPanel
              groupId={ws.groupId}
              role="academic_advisor"
              mode="feedback"
            />
          </>
        )}
      </AdvisorWorkspaceGuard>
    </div>
  )
}
