import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronUp, FileCheck2, RefreshCw } from 'lucide-react'
import api from '../../lib/api'
import { publishToast } from '../../lib/toastBus'
import { EmptyState, LoadingSkeleton, PageHeader, StatusBadge } from '../../components/ui/SharedUi'
import {
  AdvisorDocumentSubnav,
  AdvisorWorkspaceGuard,
  JobDurationLabel,
  useAdvisorDocumentWorkspace,
} from './AdvisorDocumentSubnav'

export default function DocumentTemplateCheckPage() {
  const ws = useAdvisorDocumentWorkspace()
  const queryClient = useQueryClient()
  const [statusFilter, setStatusFilter] = useState('all')
  const [expandedId, setExpandedId] = useState(null)

  const jobsQuery = useQuery({
    queryKey: ['project-ai-jobs', ws.groupId, 'template_check'],
    enabled: Boolean(ws.groupId),
    queryFn: async () => (await api.get(`/projects/groups/${ws.groupId}/ai-jobs`, {
      params: { jobType: 'template_check' },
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
      (await api.post(`/projects/documents/${activeDocId}/template-check`, {})).data.data,
    onSuccess: () => {
      publishToast({ type: 'success', message: 'Template compliance check queued.' })
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', ws.groupId, 'template_check'] })
    },
  })

  const retryMutation = useMutation({
    mutationFn: async (jobId) =>
      (await api.post(`/projects/ai-jobs/${jobId}/retry`)).data.data,
    onSuccess: () => {
      publishToast({ type: 'success', message: 'Template check re-queued.' })
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', ws.groupId, 'template_check'] })
    },
  })

  const result = latestJob?.status === 'Completed' ? latestJob.result : null
  const items = (result?.items ?? []).filter((item) =>
    statusFilter === 'all' ? true : item.status === statusFilter,
  )

  return (
    <div className="page-content">
      <PageHeader
        title="Template compliance check"
        subtitle="Compare the uploaded document against the confirmed department template rules. Deterministic rules decide pass/fail; Llama 3.2 only suggests fixes."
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
                    onChange={(e) => ws.setDocumentId(e.target.value)}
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
                    <FileCheck2 size={16} />
                    {runMutation.isPending ? 'Queueing…' : 'Run template check'}
                  </button>
                </div>
              </div>

              {(runMutation.error || retryMutation.error || jobsQuery.error) && (
                <div className="table-error" role="alert">
                  {(runMutation.error || retryMutation.error || jobsQuery.error)?.response?.data?.message
                    ?? 'Template check request failed'}
                </div>
              )}
            </section>

            <section className="academic-card">
              <div className="page-header">
                <div>
                  <h2 className="section-title">Latest template check job</h2>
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
                  icon={FileCheck2}
                  title="No template check run yet"
                  description="Select a student document above and click Run template check to evaluate it against the active confirmed department template."
                />
              )}

              {latestJob && (latestJob.status === 'Pending' || latestJob.status === 'Processing') && (
                <div className="table-warning" role="status">
                  Template compliance job is <strong>{latestJob.status}</strong> (<JobDurationLabel job={latestJob} />). This page checks automatically every 3 seconds without blocking navigation.
                </div>
              )}

              {latestJob?.status === 'Failed' && (
                <div className="table-error" role="alert">
                  <p>Job failed: {latestJob.errorMessage || 'Unknown processing error'}</p>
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
                      <span className="muted-copy">Overall status</span>
                      <StatusBadge status={result.overallStatus} />
                    </div>
                    <div className="template-format-chip">
                      <span className="muted-copy">Passed</span>
                      <strong>{result.summary?.passCount ?? 0}</strong>
                    </div>
                    <div className="template-format-chip">
                      <span className="muted-copy">Warnings</span>
                      <strong>{result.summary?.warningCount ?? 0}</strong>
                    </div>
                    <div className="template-format-chip">
                      <span className="muted-copy">Failed</span>
                      <strong>{result.summary?.failCount ?? 0}</strong>
                    </div>
                    <div className="template-format-chip">
                      <span className="muted-copy">Words / Pages</span>
                      <strong>{result.summary?.wordCount ?? 0} / {result.summary?.pageCount ?? '—'}</strong>
                    </div>
                  </div>

                  <div className="student-page-tabs" role="tablist" aria-label="Filter template check items">
                    {[
                      ['all', `All (${result.items?.length ?? 0})`],
                      ['fail', `Failed (${result.summary?.failCount ?? 0})`],
                      ['warning', `Warnings (${result.summary?.warningCount ?? 0})`],
                      ['pass', `Passed (${result.summary?.passCount ?? 0})`],
                    ].map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        className={`student-page-tab${statusFilter === val ? ' active' : ''}`}
                        onClick={() => setStatusFilter(val)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="stacked-card-list">
                    {items.map((item) => {
                      const isOpen = expandedId === item.id
                      return (
                        <article key={item.id} className="stacked-card-item">
                          <div className="page-header">
                            <div>
                              <strong>{item.title}</strong>
                              <p className="muted-copy">
                                {item.category} · Confidence: {item.confidence || 'high'}
                                {item.location ? ` · Location: ${item.location}` : ''}
                              </p>
                            </div>
                            <div className="action-row">
                              <StatusBadge status={item.status} />
                              <button
                                type="button"
                                className="btn-secondary"
                                aria-expanded={isOpen}
                                onClick={() => setExpandedId(isOpen ? null : item.id)}
                              >
                                {isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                                {isOpen ? 'Less' : 'Details'}
                              </button>
                            </div>
                          </div>
                          {item.suggestion && (
                            <p className="muted-copy">
                              <strong>Suggested fix:</strong> {item.suggestion}
                            </p>
                          )}
                          {isOpen && (
                            <div className="doc-report-drawer">
                              <p className="muted-copy"><strong>Expected:</strong> {String(item.expected ?? '—')}</p>
                              <p className="muted-copy"><strong>Found:</strong> {String(item.found ?? '—')}</p>
                              {item.score != null && (
                                <p className="muted-copy"><strong>Semantic match score:</strong> {Math.round(Number(item.score) * 100)}%</p>
                              )}
                            </div>
                          )}
                        </article>
                      )
                    })}
                    {items.length === 0 && (
                      <p className="muted-copy">No check items match the selected filter.</p>
                    )}
                  </div>
                </>
              )}
            </section>
          </>
        )}
      </AdvisorWorkspaceGuard>
    </div>
  )
}
