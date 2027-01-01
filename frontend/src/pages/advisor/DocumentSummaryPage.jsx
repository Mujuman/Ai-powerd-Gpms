import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronUp, RefreshCw, Sparkles } from 'lucide-react'
import api from '../../lib/api'
import { publishToast } from '../../lib/toastBus'
import { EmptyState, LoadingSkeleton, PageHeader, StatusBadge } from '../../components/ui/SharedUi'
import {
  AdvisorDocumentSubnav,
  AdvisorWorkspaceGuard,
  useAdvisorDocumentWorkspace,
} from './AdvisorDocumentSubnav'

export default function DocumentSummaryPage() {
  const ws = useAdvisorDocumentWorkspace()
  const queryClient = useQueryClient()
  const [showEvidence, setShowEvidence] = useState(false)

  const jobsQuery = useQuery({
    queryKey: ['project-ai-jobs', ws.groupId, 'summarize'],
    enabled: Boolean(ws.groupId),
    queryFn: async () => (await api.get(`/projects/groups/${ws.groupId}/ai-jobs`, {
      params: { jobType: 'summarize' },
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
      (await api.post(`/projects/documents/${activeDocId}/summarize`)).data.data,
    onSuccess: () => {
      publishToast({ type: 'success', message: 'AI summarization job queued.' })
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', ws.groupId, 'summarize'] })
    },
  })

  const retryMutation = useMutation({
    mutationFn: async (jobId) =>
      (await api.post(`/projects/ai-jobs/${jobId}/retry`)).data.data,
    onSuccess: () => {
      publishToast({ type: 'success', message: 'Summarization job re-queued.' })
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', ws.groupId, 'summarize'] })
    },
  })

  const result = latestJob?.status === 'Completed' ? latestJob.result : null

  return (
    <div className="page-content">
      <PageHeader
        title="AI document summary"
        subtitle="Extract ~10 representative 300-word sections via MiniLM embeddings and generate an advisory ~20-line abstract with Llama 3.2."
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
                    <Sparkles size={16} />
                    {runMutation.isPending ? 'Queueing…' : 'Summarize document'}
                  </button>
                </div>
              </div>

              {(runMutation.error || retryMutation.error || jobsQuery.error) && (
                <div className="table-error" role="alert">
                  {(runMutation.error || retryMutation.error || jobsQuery.error)?.response?.data?.message
                    ?? 'Summarization request failed'}
                </div>
              )}
            </section>

            <section className="academic-card">
              <div className="page-header">
                <div>
                  <h2 className="section-title">Summary job & abstract</h2>
                  {latestJob && (
                    <p className="page-subtitle">
                      File: {latestJob.fileName} · Attempt {latestJob.attempts} · Updated {new Date(latestJob.updatedAt).toLocaleString()}
                    </p>
                  )}
                </div>
                {latestJob && <StatusBadge status={latestJob.status} />}
              </div>

              {jobsQuery.isLoading && <LoadingSkeleton rows={3} />}

              {!jobsQuery.isLoading && !latestJob && (
                <EmptyState
                  icon={Sparkles}
                  title="No AI summary generated yet"
                  description="Select a student document above and click Summarize document to create an advisory abstract."
                />
              )}

              {latestJob && (latestJob.status === 'Pending' || latestJob.status === 'Processing') && (
                <div className="table-warning" role="status">
                  Summarization job is <strong>{latestJob.status}</strong>. This page refreshes automatically without blocking other work.
                </div>
              )}

              {latestJob?.status === 'Failed' && (
                <div className="table-error" role="alert">
                  <p>Summarization failed: {latestJob.errorMessage || 'Unknown error'}</p>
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
                  <div className="table-warning" role="note">
                    <strong>AI-generated advisory summary — advisor review required.</strong>{' '}
                    {result.disclaimer || 'Verify claims against the full student document before making assessment decisions.'}
                  </div>

                  <div className="template-format-summary">
                    <div className="template-format-chip">
                      <span className="muted-copy">LLM model</span>
                      <strong>{result.modelName || 'llama3.2'}</strong>
                    </div>
                    <div className="template-format-chip">
                      <span className="muted-copy">Document size</span>
                      <strong>{result.wordCount ?? 0} words · {result.totalChunks ?? 0} chunks</strong>
                    </div>
                    <div className="template-format-chip">
                      <span className="muted-copy">Evidence bands</span>
                      <strong>{result.selectedChunks?.length ?? 0} representative sections</strong>
                    </div>
                  </div>

                  <article className="stacked-card-item">
                    <h3 className="section-title">Structured abstract</h3>
                    <p className="doc-summary-text">{result.summary}</p>
                  </article>

                  {result.selectedChunks?.length > 0 && (
                    <div>
                      <button
                        type="button"
                        className="btn-secondary"
                        aria-expanded={showEvidence}
                        onClick={() => setShowEvidence((v) => !v)}
                      >
                        {showEvidence ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                        {showEvidence ? 'Hide source evidence chunks' : `Show ${result.selectedChunks.length} source evidence chunks`}
                      </button>

                      {showEvidence && (
                        <div className="stacked-card-list" style={{ marginTop: '0.75rem' }}>
                          {result.selectedChunks.map((chunk) => (
                            <article key={chunk.band ?? chunk.chunkIndex} className="stacked-card-item">
                              <strong>
                                Band {chunk.band} (Chunk #{chunk.chunkIndex}, similarity {chunk.centroidSimilarity})
                              </strong>
                              <p className="muted-copy">{chunk.excerpt || chunk.text}</p>
                            </article>
                          ))}
                        </div>
                      )}
                    </div>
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
