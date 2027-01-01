import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, RefreshCw, SpellCheck } from 'lucide-react'
import api from '../../lib/api'
import { publishToast } from '../../lib/toastBus'
import { EmptyState, LoadingSkeleton, PageHeader, StatusBadge } from '../../components/ui/SharedUi'
import {
  AdvisorDocumentSubnav,
  AdvisorWorkspaceGuard,
  JobDurationLabel,
  useAdvisorDocumentWorkspace,
} from './AdvisorDocumentSubnav'

const ISSUES_PER_PAGE = 10

export default function DocumentGrammarCheckPage() {
  const ws = useAdvisorDocumentWorkspace()
  const queryClient = useQueryClient()
  const [page, setPage] = useState(1)
  const [expandedIdx, setExpandedIdx] = useState(null)

  const jobsQuery = useQuery({
    queryKey: ['project-ai-jobs', ws.groupId, 'grammar_check'],
    enabled: Boolean(ws.groupId),
    queryFn: async () => (await api.get(`/projects/groups/${ws.groupId}/ai-jobs`, {
      params: { jobType: 'grammar_check' },
    })).data.data,
    refetchInterval: (query) => {
      const jobs = query.state.data ?? []
      return jobs.some((j) => j.status === 'Pending' || j.status === 'Processing') ? 3000 : false
    },
  })

  const activeDocId = ws.selectedDocument?.id || ''
  const jobs = jobsQuery.data ?? []
  const latestJob = jobs.find((j) => j.documentId === activeDocId) ?? jobs[0] ?? null

  const runMutation = useMutation({
    mutationFn: async () =>
      (await api.post(`/projects/documents/${activeDocId}/grammar-check`, { language: 'en-US' })).data.data,
    onSuccess: () => {
      setPage(1)
      publishToast({ type: 'success', message: 'Grammar check job queued.' })
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', ws.groupId, 'grammar_check'] })
    },
  })

  const retryMutation = useMutation({
    mutationFn: async (jobId) =>
      (await api.post(`/projects/ai-jobs/${jobId}/retry`)).data.data,
    onSuccess: () => {
      setPage(1)
      publishToast({ type: 'success', message: 'Grammar check re-queued.' })
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', ws.groupId, 'grammar_check'] })
    },
  })

  const result = latestJob?.status === 'Completed' ? latestJob.result : null
  const issues = result?.issues ?? []
  const totalPages = Math.max(1, Math.ceil(issues.length / ISSUES_PER_PAGE))
  const currentPage = Math.min(page, totalPages)
  const pageItems = issues.slice((currentPage - 1) * ISSUES_PER_PAGE, currentPage * ISSUES_PER_PAGE)

  return (
    <div className="page-content">
      <PageHeader
        title="English grammar check"
        subtitle="Advisory LanguageTool review showing sentence context, grammar rules, suggestions, and page/section locations without altering student files."
      />

      <AdvisorWorkspaceGuard projectsQuery={ws.projectsQuery} projects={ws.projects}>
        {ws.activeProject && (
          <>
            <AdvisorDocumentSubnav
              projects={ws.projects}
              activeProject={ws.activeProject}
              groupId={ws.groupId}
              onSelectGroup={ws.setGroupId}
            />

            <section className="academic-card">
              <div className="rules-grid">
                <label className="form-field">
                  <span className="form-label">Select student document</span>
                  <select
                    className="form-input"
                    value={activeDocId}
                    onChange={(e) => {
                      setPage(1)
                      ws.setDocumentId(e.target.value)
                    }}
                  >
                    {ws.documents.map((doc) => (
                      <option key={doc.id} value={doc.id}>
                        {doc.fileName} ({doc.documentCategory.replaceAll('_', ' ')} v{doc.version})
                      </option>
                    ))}
                  </select>
                </label>

                <div className="action-row wrap-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={
                      !activeDocId
                      || runMutation.isPending
                      || latestJob?.status === 'Pending'
                      || latestJob?.status === 'Processing'
                    }
                    onClick={() => runMutation.mutate()}
                  >
                    <SpellCheck size={16} />
                    {runMutation.isPending ? 'Queueing…' : 'Run grammar check'}
                  </button>
                </div>
              </div>

              {(runMutation.error || retryMutation.error || jobsQuery.error) && (
                <div className="table-error" role="alert">
                  {(runMutation.error || retryMutation.error || jobsQuery.error)?.response?.data?.message
                    ?? 'Grammar check request failed'}
                </div>
              )}
            </section>

            <section className="academic-card">
              <div className="page-header">
                <div>
                  <h2 className="section-title">Grammar check job</h2>
                  {latestJob && (
                    <p className="page-subtitle">
                      File: {latestJob.fileName} · Attempt {latestJob.attempts} · <JobDurationLabel job={latestJob} />
                    </p>
                  )}
                </div>
                {latestJob && <StatusBadge status={latestJob.status} />}
              </div>

              {jobsQuery.isLoading && <LoadingSkeleton rows={3} />}

              {!jobsQuery.isLoading && !latestJob && (
                <EmptyState
                  icon={SpellCheck}
                  title="No grammar check run yet"
                  description="Choose a document above and click Run grammar check to inspect spelling and grammar issues."
                />
              )}

              {latestJob && (latestJob.status === 'Pending' || latestJob.status === 'Processing') && (
                <div className="table-warning" role="status">
                  Grammar check job is <strong>{latestJob.status}</strong> (<JobDurationLabel job={latestJob} />). Results appear automatically once LanguageTool finishes.
                </div>
              )}

              {latestJob?.status === 'Failed' && (
                <div className="table-error" role="alert">
                  <p>Grammar check failed: {latestJob.errorMessage || 'Unknown error'}</p>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={retryMutation.isPending}
                    onClick={() => retryMutation.mutate(latestJob.id)}
                  >
                    <RefreshCw size={14} /> Retry job
                  </button>
                </div>
              )}

              {result && (
                <>
                  <div className="template-format-summary">
                    <div className="template-format-chip">
                      <span className="muted-copy">Engine</span>
                      <strong>{result.engine || 'language_tool_python'}</strong>
                    </div>
                    <div className="template-format-chip">
                      <span className="muted-copy">Issues found</span>
                      <strong>{result.issueCount ?? issues.length}</strong>
                    </div>
                    <div className="template-format-chip">
                      <span className="muted-copy">Advisory note</span>
                      <strong>Manual advisor review only</strong>
                    </div>
                  </div>

                  {result.notice && <p className="muted-copy">{result.notice}</p>}

                  {issues.length === 0 ? (
                    <EmptyState
                      icon={SpellCheck}
                      title="No grammar issues detected"
                      description="LanguageTool found no flagged grammar or spelling issues in this document."
                    />
                  ) : (
                    <>
                      <div className="stacked-card-list">
                        {pageItems.map((issue, idx) => {
                          const globalIdx = (currentPage - 1) * ISSUES_PER_PAGE + idx
                          const isOpen = expandedIdx === globalIdx
                          return (
                            <article key={globalIdx} className="stacked-card-item">
                              <div className="page-header">
                                <div>
                                  <strong>{issue.message}</strong>
                                  <p className="muted-copy">
                                    Rule: {issue.ruleId || issue.rule || 'Grammar'}
                                    {issue.location ? ` · Location: ${issue.location}` : ''}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  className="btn-secondary"
                                  aria-expanded={isOpen}
                                  onClick={() => setExpandedIdx(isOpen ? null : globalIdx)}
                                >
                                  {isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                  {isOpen ? 'Less' : 'Sentence'}
                                </button>
                              </div>
                              {issue.suggestions?.length > 0 && (
                                <p className="muted-copy">
                                  <strong>Suggestions:</strong> {issue.suggestions.join(', ')}
                                </p>
                              )}
                              {isOpen && (
                                <div className="doc-report-drawer">
                                  <p className="muted-copy">
                                    <strong>Sentence:</strong> {issue.sentence || issue.context || '—'}
                                  </p>
                                </div>
                              )}
                            </article>
                          )
                        })}
                      </div>

                      {totalPages > 1 && (
                        <div className="pagination-bar">
                          <span className="pagination-info">
                            Page {currentPage} of {totalPages} ({issues.length} total issues)
                          </span>
                          <div className="action-row">
                            <button
                              type="button"
                              className="btn-secondary"
                              disabled={currentPage <= 1}
                              onClick={() => setPage((p) => Math.max(1, p - 1))}
                            >
                              <ChevronLeft size={14} /> Previous
                            </button>
                            <button
                              type="button"
                              className="btn-secondary"
                              disabled={currentPage >= totalPages}
                              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                            >
                              Next <ChevronRight size={14} />
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
            </section>
          </>
        )}
      </AdvisorWorkspaceGuard>
    </div>
  )
}
