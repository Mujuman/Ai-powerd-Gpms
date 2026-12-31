import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle2,
  Download,
  FileCheck2,
  GitCompare,
  MessageSquarePlus,
  RefreshCw,
  Sparkles,
  SpellCheck,
} from 'lucide-react'
import api from '../../lib/api'
import { publishToast } from '../../lib/toastBus'
import { StatusBadge } from '../ui/SharedUi'

function message(error, fallback) {
  return error?.response?.data?.message ?? fallback
}

function formatDate(value) {
  return value ? new Date(value).toLocaleString() : '—'
}

const CATEGORY_LABELS = {
  proposal: 'Proposal',
  research: 'Research document',
  progress: 'Progress report',
  implementation: 'Implementation document',
  final_report: 'Final report',
  advisor_document: 'General advisor document',
  defense_correction: 'Defense correction',
}

export function ProjectCollaborationPanel({
  groupId,
  role,
  mode = 'all',
  advisorAssigned = true,
  correctionAllowed = false,
}) {
  const queryClient = useQueryClient()
  const [messageText, setMessageText] = useState('')
  const [file, setFile] = useState(null)
  const [documentType, setDocumentType] = useState('advisor_document')
  const [documentCategory, setDocumentCategory] = useState('proposal')
  const [reviewNotes, setReviewNotes] = useState({})
  const [expandedReportId, setExpandedReportId] = useState(null)
  const [compareLeftId, setCompareLeftId] = useState('')
  const [compareRightId, setCompareRightId] = useState('')
  const [comparisonResult, setComparisonResult] = useState(null)
  const [feedbackForm, setFeedbackForm] = useState({ title: '', details: '', documentId: '' })
  const [studentResponses, setStudentResponses] = useState({})

  const messagesQuery = useQuery({
    queryKey: ['project-messages', groupId],
    queryFn: async () => (await api.get(`/projects/groups/${groupId}/messages`)).data.data,
    refetchInterval: 5000,
    enabled: role !== 'examiner' && mode !== 'documents',
  })

  const documentsQuery = useQuery({
    queryKey: ['project-documents', groupId],
    queryFn: async () => (await api.get(`/projects/groups/${groupId}/documents`)).data.data,
    refetchInterval: 15000,
    enabled: mode !== 'messages',
  })

  const aiJobsQuery = useQuery({
    queryKey: ['project-ai-jobs', groupId],
    queryFn: async () => (await api.get(`/projects/groups/${groupId}/ai-jobs`)).data.data,
    enabled: mode !== 'messages' && role !== 'examiner',
    refetchInterval: (query) => {
      const jobs = query.state.data ?? []
      return jobs.some((job) => job.status === 'Pending' || job.status === 'Processing') ? 3000 : 20000
    },
  })

  const feedbackQuery = useQuery({
    queryKey: ['project-feedback', groupId],
    queryFn: async () => (await api.get(`/projects/groups/${groupId}/feedback`)).data.data,
    enabled: mode !== 'messages' && role !== 'examiner',
  })

  const sendMutation = useMutation({
    mutationFn: async () => (await api.post(`/projects/groups/${groupId}/messages`, {
      message: messageText,
    })).data.data,
    onSuccess: () => {
      setMessageText('')
      void queryClient.invalidateQueries({ queryKey: ['project-messages', groupId] })
    },
  })

  const uploadMutation = useMutation({
    mutationFn: async () => {
      const effectiveCategory = documentType === 'defense_correction'
        ? 'defense_correction'
        : documentCategory
      const body = new FormData()
      body.append('documentType', documentType)
      body.append('documentCategory', effectiveCategory)
      body.append('document', file)
      return (await api.post(`/projects/groups/${groupId}/documents`, body)).data.data
    },
    onSuccess: (uploaded) => {
      setFile(null)
      setExpandedReportId(uploaded.id)
      void queryClient.invalidateQueries({ queryKey: ['project-documents', groupId] })
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', groupId] })
    },
  })

  const reviewMutation = useMutation({
    mutationFn: async ({ documentId, decision }) =>
      (await api.patch(`/projects/documents/${documentId}/review`, {
        decision,
        note: reviewNotes[documentId] ?? '',
      })).data.data,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['project-documents', groupId] }),
  })

  const templateCheckMutation = useMutation({
    mutationFn: async (documentId) =>
      (await api.post(`/projects/documents/${documentId}/template-check`, {})).data.data,
    onSuccess: (_data, documentId) => {
      setExpandedReportId(documentId)
      void queryClient.invalidateQueries({ queryKey: ['project-documents', groupId] })
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', groupId] })
    },
  })

  const grammarCheckMutation = useMutation({
    mutationFn: async (documentId) =>
      (await api.post(`/projects/documents/${documentId}/grammar-check`, { language: 'en-US' })).data.data,
    onSuccess: (_data, documentId) => {
      setExpandedReportId(documentId)
      void queryClient.invalidateQueries({ queryKey: ['project-documents', groupId] })
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', groupId] })
    },
  })

  const summarizeMutation = useMutation({
    mutationFn: async (documentId) =>
      (await api.post(`/projects/documents/${documentId}/summarize`)).data.data,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', groupId] })
    },
  })

  const retrySummarizeMutation = useMutation({
    mutationFn: async ({ documentId, jobId }) =>
      (await api.post(`/projects/documents/${documentId}/summarize/${jobId}/retry`)).data.data,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-ai-jobs', groupId] })
    },
  })

  const compareMutation = useMutation({
    meta: { toast: false },
    mutationFn: async () => (await api.get(`/projects/groups/${groupId}/documents/compare`, {
      params: { leftId: compareLeftId, rightId: compareRightId },
    })).data.data,
    onSuccess: setComparisonResult,
  })

  const createFeedbackMutation = useMutation({
    mutationFn: async () => (await api.post(`/projects/groups/${groupId}/feedback`, {
      title: feedbackForm.title,
      details: feedbackForm.details,
      ...(feedbackForm.documentId ? { documentId: feedbackForm.documentId } : {}),
    })).data.data,
    onSuccess: () => {
      setFeedbackForm({ title: '', details: '', documentId: '' })
      void queryClient.invalidateQueries({ queryKey: ['project-feedback', groupId] })
    },
  })

  const addressFeedbackMutation = useMutation({
    mutationFn: async (feedbackId) => (await api.patch(`/projects/feedback/${feedbackId}/address`, {
      studentResponse: studentResponses[feedbackId] ?? '',
    })).data.data,
    onSuccess: (_data, feedbackId) => {
      setStudentResponses((current) => ({ ...current, [feedbackId]: '' }))
      void queryClient.invalidateQueries({ queryKey: ['project-feedback', groupId] })
    },
  })

  const resolveFeedbackMutation = useMutation({
    mutationFn: async ({ feedbackId, decision, note = '' }) =>
      (await api.patch(`/projects/feedback/${feedbackId}/resolve`, { decision, note })).data.data,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['project-feedback', groupId] }),
  })

  async function downloadDocument(document) {
    try {
      const response = await api.get(`/projects/documents/${document.id}/download`, {
        responseType: 'blob',
      })
      const url = URL.createObjectURL(response.data)
      const link = window.document.createElement('a')
      link.href = url
      link.download = document.fileName
      window.document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      publishToast({ type: 'success', message: 'Document downloaded successfully.' })
    } catch (error) {
      publishToast({ type: 'error', message: message(error, 'Could not download the project document') })
    }
  }

  const canSend = role === 'academic_advisor' || advisorAssigned
  const documents = documentsQuery.data ?? []
  const jobs = aiJobsQuery.data ?? []
  const feedbackItems = feedbackQuery.data ?? []

  return (
    <div className="collaboration-stack">
      {role !== 'examiner' && mode !== 'documents' && (
        <section className="academic-card">
          <h3 className="section-title">Advisor messages</h3>
          <p className="page-subtitle">Messages refresh automatically every five seconds.</p>
          {messagesQuery.error && <div className="table-error" role="alert">
            {message(messagesQuery.error, 'Could not load messages')}
          </div>}
          <div className="project-message-list" aria-live="polite">
            {(messagesQuery.data ?? []).map((item) => (
              <article className="project-message" key={item.id}>
                <div className="action-row">
                  <strong>{item.senderName}</strong>
                  <span className="muted-copy">{formatDate(item.sentAt)}</span>
                </div>
                <p>{item.message}</p>
              </article>
            ))}
            {messagesQuery.data?.length === 0 && (
              <p className="muted-copy">No messages yet.</p>
            )}
          </div>
          {canSend ? (
            <form className="import-form" onSubmit={(e) => { e.preventDefault(); sendMutation.mutate() }}>
              <label className="form-field">
                <span className="form-label">Message</span>
                <textarea className="form-input" required minLength={1} maxLength={5000} rows={3}
                  value={messageText} onChange={(event) => setMessageText(event.target.value)} />
              </label>
              <button className="btn-primary" disabled={sendMutation.isPending || !messageText.trim()}>
                {sendMutation.isPending ? 'Sending…' : 'Send message'}
              </button>
            </form>
          ) : (
            <p className="muted-copy">Messaging becomes available after an advisor is assigned.</p>
          )}
        </section>
      )}

      {mode !== 'messages' && (
        <>
          <section className="academic-card">
            <h3 className="section-title">
              {role === 'examiner' ? 'Defense corrections & project files' : 'Project documents & checks'}
            </h3>
            {documentsQuery.error && <div className="table-error" role="alert">
              {message(documentsQuery.error, 'Could not load project documents')}
            </div>}
            <div className="table-wrapper">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Document</th>
                    <th>Stage / version</th>
                    <th>Checks & review</th>
                    <th>Uploaded</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {documents.map((doc) => {
                    const summaryJob = jobs.find(
                      (j) => j.documentId === doc.id && j.jobType === 'summarize',
                    )
                    const isExpanded = expandedReportId === doc.id
                    return (
                      <tr key={doc.id}>
                        <td>
                          <strong>{doc.fileName}</strong>
                          <div className="muted-copy">
                            {doc.wordCount != null ? `${doc.wordCount} words` : `${Math.round((doc.sizeBytes ?? 0) / 1024)} KB`}
                          </div>
                        </td>
                        <td>
                          <span className="dept-chip">
                            {CATEGORY_LABELS[doc.documentCategory] ?? doc.documentCategory} · v{doc.version ?? 1}
                          </span>
                        </td>
                        <td>
                          <div className="doc-status-row">
                            <StatusBadge
                              status={doc.templateCheckStatus ?? 'not_checked'}
                              label={`Template: ${(doc.templateCheckStatus ?? 'not_checked').replaceAll('_', ' ')}`}
                            />
                            {doc.grammarReport && (
                              <StatusBadge
                                status={doc.grammarReport.issueCount > 0 ? 'warnings' : 'passed'}
                                label={`Grammar: ${doc.grammarReport.issueCount} issue(s)`}
                              />
                            )}
                            {summaryJob && (
                              <StatusBadge
                                status={summaryJob.status}
                                label={`Summary: ${summaryJob.status}`}
                              />
                            )}
                          </div>
                          {doc.reviewStatus && (
                            <p className="muted-copy">
                              Correction: <strong>{doc.reviewStatus}</strong>
                              {doc.reviewerName ? ` · ${doc.reviewerName}` : ''}
                              {doc.reviewNote ? ` — ${doc.reviewNote}` : ''}
                            </p>
                          )}
                          {role === 'examiner' && doc.documentType === 'defense_correction'
                            && doc.reviewStatus !== 'approved' && (
                              <div className="head-review-actions">
                                <input className="form-input" maxLength={4000}
                                  aria-label={`Reason for changes to ${doc.fileName}`}
                                  placeholder="Required if requesting another correction"
                                  value={reviewNotes[doc.id] ?? ''}
                                  onChange={(event) => setReviewNotes({
                                    ...reviewNotes,
                                    [doc.id]: event.target.value,
                                  })} />
                                <div className="action-row">
                                  <button type="button" className="btn-primary" disabled={reviewMutation.isPending}
                                    onClick={() => reviewMutation.mutate({ documentId: doc.id, decision: 'approved' })}>
                                    Approve correction
                                  </button>
                                  <button type="button" className="btn-secondary"
                                    disabled={reviewMutation.isPending || !reviewNotes[doc.id]?.trim()}
                                    onClick={() => reviewMutation.mutate({ documentId: doc.id, decision: 'rejected' })}>
                                    Request changes
                                  </button>
                                </div>
                              </div>
                            )}
                          {isExpanded && (
                            <div className="doc-report-drawer">
                              {doc.templateReport && (
                                <div className="doc-report-block">
                                  <strong>
                                    Template compliance {doc.templateReport.templateTitle ? `(${doc.templateReport.templateTitle})` : ''}
                                  </strong>
                                  {doc.templateReport.matchedSections?.length > 0 && (
                                    <p className="muted-copy">
                                      Matched sections: {doc.templateReport.matchedSections.join(', ')}
                                    </p>
                                  )}
                                  {doc.templateReport.missingSections?.length > 0 && (
                                    <p className="table-error">
                                      Missing sections: {doc.templateReport.missingSections.join(', ')}
                                    </p>
                                  )}
                                  {doc.templateReport.issues?.map((issue, idx) => (
                                    <p key={idx} className="muted-copy">• {issue}</p>
                                  ))}
                                  {doc.templateReport.warnings?.map((warn, idx) => (
                                    <p key={idx} className="muted-copy">• {warn}</p>
                                  ))}
                                </div>
                              )}
                              {doc.grammarReport && (
                                <div className="doc-report-block">
                                  <strong>Grammar check ({doc.grammarReport.engine})</strong>
                                  <p className="muted-copy">{doc.grammarReport.notice}</p>
                                  {doc.grammarReport.issues?.slice(0, 6).map((issue, idx) => (
                                    <p key={idx} className="muted-copy">
                                      • {issue.message} {issue.replacements?.length ? `(Suggestions: ${issue.replacements.join(', ')})` : ''}
                                    </p>
                                  ))}
                                </div>
                              )}
                              {summaryJob?.status === 'Completed' && summaryJob.result && (
                                <div className="doc-report-block">
                                  <strong>AI Abstract Summary ({summaryJob.result.modelName})</strong>
                                  <p className="doc-summary-text">{summaryJob.result.summary}</p>
                                  {summaryJob.result.selectedChunks?.length > 0 && (
                                    <p className="muted-copy">
                                      Evidence: {summaryJob.result.selectedChunks.length} representative chunks across {summaryJob.result.totalChunks} total chunks ({summaryJob.result.wordCount} words).
                                    </p>
                                  )}
                                </div>
                              )}
                              {summaryJob?.status === 'Failed' && (
                                <div className="doc-report-block">
                                  <p className="table-error">Summary failed: {summaryJob.errorMessage || 'Unknown error'}</p>
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td>
                          {doc.uploaderName}
                          <div className="muted-copy">{formatDate(doc.uploadedAt)}</div>
                        </td>
                        <td>
                          <div className="action-row doc-action-wrap">
                            <button type="button" className="btn-secondary" onClick={() => downloadDocument(doc)}>
                              <Download size={14} /> Download
                            </button>
                            {role !== 'examiner' && (
                              <button
                                type="button"
                                className="btn-secondary"
                                disabled={templateCheckMutation.isPending}
                                onClick={() => templateCheckMutation.mutate(doc.id)}
                              >
                                <FileCheck2 size={14} /> Check template
                              </button>
                            )}
                            {(role === 'student' || role === 'academic_advisor') && (
                              <button
                                type="button"
                                className="btn-secondary"
                                disabled={grammarCheckMutation.isPending}
                                onClick={() => grammarCheckMutation.mutate(doc.id)}
                              >
                                <SpellCheck size={14} /> Grammar
                              </button>
                            )}
                            {role === 'academic_advisor' && (
                              summaryJob?.status === 'Failed' ? (
                                <button
                                  type="button"
                                  className="btn-primary"
                                  disabled={retrySummarizeMutation.isPending}
                                  onClick={() => retrySummarizeMutation.mutate({ documentId: doc.id, jobId: summaryJob.id })}
                                >
                                  <RefreshCw size={14} /> Retry summary
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="btn-primary"
                                  disabled={summarizeMutation.isPending || summaryJob?.status === 'Pending' || summaryJob?.status === 'Processing'}
                                  onClick={() => {
                                    setExpandedReportId(doc.id)
                                    summarizeMutation.mutate(doc.id)
                                  }}
                                >
                                  <Sparkles size={14} />
                                  {summaryJob?.status === 'Pending' || summaryJob?.status === 'Processing'
                                    ? 'Summarizing…'
                                    : 'Summarize'}
                                </button>
                              )
                            )}
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => setExpandedReportId(isExpanded ? null : doc.id)}
                            >
                              {isExpanded ? 'Hide report' : 'View report'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                  {documents.length === 0 && (
                    <tr><td className="table-empty" colSpan={5}>No documents have been uploaded yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>

            {role === 'student' && (
              <>
                <form className="import-form" onSubmit={(e) => { e.preventDefault(); uploadMutation.mutate() }}>
                  <div className="form-grid">
                    <label className="form-field">
                      <span className="form-label">Upload purpose</span>
                      <select className="form-input" value={documentType}
                        onChange={(event) => setDocumentType(event.target.value)}>
                        <option value="advisor_document">Project stage / advisor document</option>
                        {correctionAllowed && <option value="defense_correction">Defense correction</option>}
                      </select>
                    </label>
                    {documentType !== 'defense_correction' && (
                      <label className="form-field">
                        <span className="form-label">Document stage</span>
                        <select className="form-input" value={documentCategory}
                          onChange={(event) => setDocumentCategory(event.target.value)}>
                          <option value="proposal">Proposal</option>
                          <option value="research">Research document</option>
                          <option value="progress">Progress report</option>
                          <option value="implementation">Implementation document</option>
                          <option value="final_report">Final report</option>
                          <option value="advisor_document">General advisor document</option>
                        </select>
                      </label>
                    )}
                    <label className="form-field">
                      <span className="form-label">PDF or DOCX document (max 20 MB)</span>
                      <input className="form-input file-input" type="file" accept=".pdf,.docx" required
                        onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
                    </label>
                  </div>
                  <button className="btn-primary" disabled={!file || uploadMutation.isPending}>
                    {uploadMutation.isPending ? 'Uploading & checking template…' : 'Upload document'}
                  </button>
                </form>
                {!correctionAllowed && (
                  <p className="muted-copy">Defense corrections can be uploaded after an examiner requests revisions.</p>
                )}
              </>
            )}
          </section>

          {documents.length >= 2 && (
            <section className="academic-card">
              <div className="page-header">
                <div>
                  <h3 className="section-title">Compare document versions</h3>
                  <p className="page-subtitle">Inspect word count changes, similarity, and line differences between two uploads.</p>
                </div>
              </div>
              <div className="form-grid">
                <label className="form-field">
                  <span className="form-label">Older / baseline version</span>
                  <select className="form-input" value={compareLeftId}
                    onChange={(event) => setCompareLeftId(event.target.value)}>
                    <option value="">Select baseline document</option>
                    {documents.map((doc) => (
                      <option key={doc.id} value={doc.id}>
                        {doc.fileName} ({CATEGORY_LABELS[doc.documentCategory] ?? doc.documentCategory} v{doc.version})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="form-field">
                  <span className="form-label">Newer / target version</span>
                  <select className="form-input" value={compareRightId}
                    onChange={(event) => setCompareRightId(event.target.value)}>
                    <option value="">Select comparison document</option>
                    {documents.map((doc) => (
                      <option key={doc.id} value={doc.id}>
                        {doc.fileName} ({CATEGORY_LABELS[doc.documentCategory] ?? doc.documentCategory} v{doc.version})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="action-row">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!compareLeftId || !compareRightId || compareLeftId === compareRightId || compareMutation.isPending}
                  onClick={() => compareMutation.mutate()}
                >
                  <GitCompare size={16} /> {compareMutation.isPending ? 'Comparing…' : 'Compare versions'}
                </button>
              </div>
              {compareMutation.error && (
                <div className="table-error" role="alert">
                  {message(compareMutation.error, 'Could not compare document versions')}
                </div>
              )}
              {comparisonResult && (
                <div className="import-preview">
                  <p>
                    <strong>{comparisonResult.left.fileName}</strong> vs <strong>{comparisonResult.right.fileName}</strong>
                    {' · '}Word delta: <strong>{comparisonResult.wordCountDelta >= 0 ? `+${comparisonResult.wordCountDelta}` : comparisonResult.wordCountDelta}</strong>
                    {' · '}Unchanged lines: <strong>{comparisonResult.unchangedLineCount}</strong>
                    {comparisonResult.similarityScore != null && (
                      <> · Similarity: <strong>{Math.round(comparisonResult.similarityScore * 100)}%</strong> ({comparisonResult.similarityModel})</>
                    )}
                  </p>
                  <div className="diff-columns">
                    <div className="diff-column diff-removed">
                      <strong>Removed ({comparisonResult.removedLines.length})</strong>
                      <ul>
                        {comparisonResult.removedLines.slice(0, 20).map((line, i) => <li key={i}>- {line}</li>)}
                        {comparisonResult.removedLines.length === 0 && <li>No lines removed.</li>}
                      </ul>
                    </div>
                    <div className="diff-column diff-added">
                      <strong>Added ({comparisonResult.addedLines.length})</strong>
                      <ul>
                        {comparisonResult.addedLines.slice(0, 20).map((line, i) => <li key={i}>+ {line}</li>)}
                        {comparisonResult.addedLines.length === 0 && <li>No lines added.</li>}
                      </ul>
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {role !== 'examiner' && (
            <section className="academic-card">
              <div className="page-header">
                <div>
                  <h3 className="section-title">Advisor feedback items</h3>
                  <p className="page-subtitle">Track action items through Open → Addressed → Accepted.</p>
                </div>
              </div>

              {role === 'academic_advisor' && (
                <form className="rules-form" onSubmit={(e) => { e.preventDefault(); createFeedbackMutation.mutate() }}>
                  <div className="form-grid">
                    <label className="form-field">
                      <span className="form-label">Feedback title</span>
                      <input className="form-input" required minLength={3} maxLength={200}
                        placeholder="e.g. Expand system architecture section"
                        value={feedbackForm.title}
                        onChange={(e) => setFeedbackForm({ ...feedbackForm, title: e.target.value })} />
                    </label>
                    <label className="form-field">
                      <span className="form-label">Related document (optional)</span>
                      <select className="form-input" value={feedbackForm.documentId}
                        onChange={(e) => setFeedbackForm({ ...feedbackForm, documentId: e.target.value })}>
                        <option value="">General project feedback</option>
                        {documents.map((doc) => (
                          <option key={doc.id} value={doc.id}>{doc.fileName} (v{doc.version})</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label className="form-field">
                    <span className="form-label">Details / requested revision</span>
                    <textarea className="form-input" required minLength={5} maxLength={5000} rows={3}
                      value={feedbackForm.details}
                      onChange={(e) => setFeedbackForm({ ...feedbackForm, details: e.target.value })} />
                  </label>
                  <button className="btn-primary" disabled={createFeedbackMutation.isPending}>
                    <MessageSquarePlus size={16} /> {createFeedbackMutation.isPending ? 'Adding…' : 'Add feedback item'}
                  </button>
                </form>
              )}

              <div className="feedback-list">
                {feedbackItems.map((item) => (
                  <article className="feedback-card" key={item.id}>
                    <div className="page-header">
                      <div>
                        <strong>{item.title}</strong>
                        <p className="muted-copy">
                          By {item.createdByName} · {formatDate(item.createdAt)}
                          {item.documentName ? ` · Document: ${item.documentName}` : ''}
                        </p>
                      </div>
                      <StatusBadge status={item.status} />
                    </div>
                    <p>{item.details}</p>
                    {item.studentResponse && (
                      <div className="feedback-response-box">
                        <strong>Student response ({item.addressedByName || 'Student'}):</strong>
                        <p>{item.studentResponse}</p>
                      </div>
                    )}
                    {role === 'student' && item.status !== 'accepted' && (
                      <div className="head-review-actions">
                        <input
                          className="form-input"
                          placeholder="Describe how you addressed this feedback item"
                          value={studentResponses[item.id] ?? ''}
                          onChange={(e) => setStudentResponses((c) => ({ ...c, [item.id]: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={addressFeedbackMutation.isPending || !(studentResponses[item.id] ?? '').trim()}
                          onClick={() => addressFeedbackMutation.mutate(item.id)}
                        >
                          Mark as addressed
                        </button>
                      </div>
                    )}
                    {role === 'academic_advisor' && item.status !== 'accepted' && (
                      <div className="action-row">
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={resolveFeedbackMutation.isPending}
                          onClick={() => resolveFeedbackMutation.mutate({ feedbackId: item.id, decision: 'accepted' })}
                        >
                          <CheckCircle2 size={15} /> Accept & close
                        </button>
                        {item.status === 'addressed' && (
                          <button
                            type="button"
                            className="btn-secondary"
                            disabled={resolveFeedbackMutation.isPending}
                            onClick={() => resolveFeedbackMutation.mutate({
                              feedbackId: item.id,
                              decision: 'open',
                              note: 'Needs further revision',
                            })}
                          >
                            Reopen
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                ))}
                {feedbackItems.length === 0 && (
                  <p className="muted-copy">No feedback items recorded yet.</p>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}
