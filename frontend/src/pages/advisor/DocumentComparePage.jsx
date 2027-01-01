import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { GitCompare, RefreshCw } from 'lucide-react'
import api from '../../lib/api'
import { publishToast } from '../../lib/toastBus'
import { EmptyState, LoadingSkeleton, PageHeader, StatusBadge } from '../../components/ui/SharedUi'
import {
  AdvisorDocumentSubnav,
  AdvisorWorkspaceGuard,
  JobDurationLabel,
  useAdvisorDocumentWorkspace,
} from './AdvisorDocumentSubnav'

export default function DocumentComparePage() {
  const ws = useAdvisorDocumentWorkspace()
  const queryClient = useQueryClient()
  const [leftId, setLeftId] = useState('')
  const [rightId, setRightId] = useState('')

  const jobsQuery = useQuery({
    queryKey: ['project-ai-jobs', ws.groupId, 'version_compare'],
    enabled: Boolean(ws.groupId),
    queryFn: async () => (await api.get(`/projects/groups/${ws.groupId}/ai-jobs`, {
      params: { jobType: 'version_compare' },
    })).data.data,
    refetchInterval: (query) => {
      const jobs = query.state.data ?? []
      return jobs.some((j) => j.status === 'Pending' || j.status === 'Processing') ? 3000 : false
    },
  })

  const jobs = jobsQuery.data ?? []
  const latestJob = jobs[0] ?? null

  const runMutation = useMutation({
    mutationFn: async () =>
      (await api.post(`/projects/groups/${ws.groupId}/documents/compare`, {
        leftId,
        rightId,
      })).data.data,
    onSuccess: () => {
      publishToast({ type: 'success', message: 'Version comparison job queued.' })
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', ws.groupId, 'version_compare'] })
    },
  })

  const retryMutation = useMutation({
    mutationFn: async (jobId) =>
      (await api.post(`/projects/ai-jobs/${jobId}/retry`)).data.data,
    onSuccess: () => {
      publishToast({ type: 'success', message: 'Version comparison re-queued.' })
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', ws.groupId, 'version_compare'] })
    },
  })

  const result = latestJob?.status === 'Completed' ? latestJob.result : null

  return (
    <div className="page-content">
      <PageHeader
        title="Compare document versions"
        subtitle="Select an earlier baseline version and a revised version to inspect added lines, removed lines, word count change, and similarity."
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
              {ws.documents.length < 2 ? (
                <EmptyState
                  icon={GitCompare}
                  title="At least two document uploads required"
                  description="Upload or wait for a second document version in this project group before running a version comparison."
                />
              ) : (
                <>
                  <div className="rules-grid">
                    <label className="form-field">
                      <span className="form-label">Baseline (older) version</span>
                      <select
                        className="form-input"
                        value={leftId}
                        onChange={(e) => setLeftId(e.target.value)}
                      >
                        <option value="">Choose baseline version</option>
                        {ws.documents.map((doc) => (
                          <option key={doc.id} value={doc.id}>
                            {doc.fileName} ({doc.documentCategory.replaceAll('_', ' ')} v{doc.version})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="form-field">
                      <span className="form-label">Revised (newer) version</span>
                      <select
                        className="form-input"
                        value={rightId}
                        onChange={(e) => setRightId(e.target.value)}
                      >
                        <option value="">Choose comparison version</option>
                        {ws.documents.map((doc) => (
                          <option key={doc.id} value={doc.id}>
                            {doc.fileName} ({doc.documentCategory.replaceAll('_', ' ')} v{doc.version})
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="action-row wrap-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={
                        !leftId
                        || !rightId
                        || leftId === rightId
                        || runMutation.isPending
                        || latestJob?.status === 'Pending'
                        || latestJob?.status === 'Processing'
                      }
                      onClick={() => runMutation.mutate()}
                    >
                      <GitCompare size={16} />
                      {runMutation.isPending ? 'Queueing…' : 'Compare versions'}
                    </button>
                  </div>
                </>
              )}

              {(runMutation.error || retryMutation.error || jobsQuery.error) && (
                <div className="table-error" role="alert">
                  {(runMutation.error || retryMutation.error || jobsQuery.error)?.response?.data?.message
                    ?? 'Comparison request failed'}
                </div>
              )}
            </section>

            <section className="academic-card">
              <div className="page-header">
                <div>
                  <h2 className="section-title">Latest comparison job</h2>
                  {latestJob && (
                    <p className="page-subtitle">
                      {latestJob.secondaryFileName || 'Baseline'} → {latestJob.fileName} · <JobDurationLabel job={latestJob} />
                    </p>
                  )}
                </div>
                {latestJob && <StatusBadge status={latestJob.status} />}
              </div>

              {jobsQuery.isLoading && <LoadingSkeleton rows={3} />}

              {!jobsQuery.isLoading && !latestJob && (
                <EmptyState
                  icon={GitCompare}
                  title="No version comparison run yet"
                  description="Select two document versions above and click Compare versions."
                />
              )}

              {latestJob && (latestJob.status === 'Pending' || latestJob.status === 'Processing') && (
                <div className="table-warning" role="status">
                  Version comparison job is <strong>{latestJob.status}</strong> (<JobDurationLabel job={latestJob} />). Checking automatically for results…
                </div>
              )}

              {latestJob?.status === 'Failed' && (
                <div className="table-error" role="alert">
                  <p>Comparison failed: {latestJob.errorMessage || 'Unknown error'}</p>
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
                      <span className="muted-copy">Similarity</span>
                      <strong>
                        {result.similarityPercent ?? (result.similarityScore != null ? Math.round(result.similarityScore * 100) : 0)}%
                      </strong>
                    </div>
                    <div className="template-format-chip">
                      <span className="muted-copy">Word delta</span>
                      <strong>
                        {result.wordCountDelta >= 0 ? `+${result.wordCountDelta}` : result.wordCountDelta} words
                      </strong>
                    </div>
                    <div className="template-format-chip">
                      <span className="muted-copy">Added lines</span>
                      <strong>{result.totalAddedCount ?? result.addedCount ?? result.addedLines?.length ?? 0}</strong>
                    </div>
                    <div className="template-format-chip">
                      <span className="muted-copy">Removed lines</span>
                      <strong>{result.totalRemovedCount ?? result.removedCount ?? result.removedLines?.length ?? 0}</strong>
                    </div>
                  </div>

                  <div className="diff-columns">
                    <article className="diff-column diff-removed">
                      <strong>Removed lines ({result.totalRemovedCount ?? result.removedCount ?? result.removedLines?.length ?? 0})</strong>
                      <ul>
                        {(result.removedLines ?? []).slice(0, 30).map((line, i) => (
                          <li key={i}>- {line}</li>
                        ))}
                        {(result.removedLines ?? []).length === 0 && <li>No lines removed.</li>}
                      </ul>
                    </article>
                    <article className="diff-column diff-added">
                      <strong>Added lines ({result.totalAddedCount ?? result.addedCount ?? result.addedLines?.length ?? 0})</strong>
                      <ul>
                        {(result.addedLines ?? []).slice(0, 30).map((line, i) => (
                          <li key={i}>+ {line}</li>
                        ))}
                        {(result.addedLines ?? []).length === 0 && <li>No lines added.</li>}
                      </ul>
                    </article>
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
