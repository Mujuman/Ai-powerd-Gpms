import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle2,
  Download,
  MessageSquarePlus,
  Trash2,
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
  documentation: 'Documentation',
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
  const [feedbackForm, setFeedbackForm] = useState({ title: '', details: '', documentId: '' })
  const [studentResponses, setStudentResponses] = useState({})

  const showMessages = role !== 'examiner' && (mode === 'all' || mode === 'messages')
  const showDocuments = mode === 'all' || mode === 'documents'
  const showFeedback = role !== 'examiner' && (mode === 'all' || mode === 'documents' || mode === 'feedback')

  const messagesQuery = useQuery({
    queryKey: ['project-messages', groupId],
    queryFn: async () => (await api.get(`/projects/groups/${groupId}/messages`)).data.data,
    refetchInterval: 5000,
    enabled: showMessages,
  })

  const documentsQuery = useQuery({
    queryKey: ['project-documents', groupId],
    queryFn: async () => (await api.get(`/projects/groups/${groupId}/documents`)).data.data,
    refetchInterval: 15000,
    enabled: showDocuments || (role === 'academic_advisor' && showFeedback),
  })

  const feedbackQuery = useQuery({
    queryKey: ['project-feedback', groupId],
    queryFn: async () => (await api.get(`/projects/groups/${groupId}/feedback`)).data.data,
    enabled: showFeedback,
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
    onSuccess: () => {
      setFile(null)
      publishToast({ type: 'success', message: 'Document uploaded successfully.' })
      void queryClient.invalidateQueries({ queryKey: ['project-documents', groupId] })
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

  const deleteDocumentMutation = useMutation({
    mutationFn: async (documentId) =>
      (await api.delete(`/projects/documents/${documentId}`)).data.data,
    onSuccess: () => {
      publishToast({ type: 'success', message: 'Document deleted.' })
      void queryClient.invalidateQueries({ queryKey: ['project-documents', groupId] })
    },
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
  const feedbackItems = feedbackQuery.data ?? []

  return (
    <div className="collaboration-stack">
      {showMessages && (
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

      {showDocuments && (
        <section className="academic-card">
          <h3 className="section-title">
            {role === 'examiner' ? 'Defense corrections & project files' : 'Uploaded project documents'}
          </h3>
          {documentsQuery.error && <div className="table-error" role="alert">
            {message(documentsQuery.error, 'Could not load project documents')}
          </div>}
          <div className="stacked-card-list">
            {documents.map((doc) => (
              <article key={doc.id} className="stacked-card-item">
                <div className="page-header">
                  <div>
                    <strong>{doc.fileName}</strong>
                    <p className="muted-copy">
                      {CATEGORY_LABELS[doc.documentCategory] ?? doc.documentCategory} · v{doc.version ?? 1}
                      {' · '}{Math.max(1, Math.round((doc.sizeBytes ?? 0) / 1024))} KB
                      {' · '}Uploaded by {doc.uploaderName} on {formatDate(doc.uploadedAt)}
                    </p>
                  </div>
                  <div className="action-row">
                    {doc.reviewStatus && <StatusBadge status={doc.reviewStatus} />}
                    <button type="button" className="btn-secondary" onClick={() => downloadDocument(doc)}>
                      <Download size={14} /> Download
                    </button>
                    {role === 'student' && doc.reviewStatus !== 'approved' && (
                      <button
                        type="button"
                        className="btn-danger"
                        disabled={deleteDocumentMutation.isPending}
                        onClick={() => {
                          if (window.confirm(`Delete "${doc.fileName}"?`)) {
                            deleteDocumentMutation.mutate(doc.id)
                          }
                        }}
                      >
                        <Trash2 size={14} /> Delete
                      </button>
                    )}
                  </div>
                </div>

                {doc.reviewStatus && (
                  <p className="muted-copy">
                    Correction review: <strong>{doc.reviewStatus}</strong>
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
              </article>
            ))}
            {documents.length === 0 && (
              <p className="muted-copy">No documents have been uploaded yet.</p>
            )}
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
                        <option value="documentation">Documentation</option>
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
                  {uploadMutation.isPending ? 'Uploading document…' : 'Upload document'}
                </button>
              </form>
              {!correctionAllowed && (
                <p className="muted-copy">Defense corrections can be uploaded after an examiner requests revisions.</p>
              )}
            </>
          )}
        </section>
      )}

      {showFeedback && (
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
    </div>
  )
}
