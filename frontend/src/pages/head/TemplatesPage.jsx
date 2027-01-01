import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCircle2,
  Download,
  FileUp,
  Layers,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import api from '../../lib/api'
import { publishToast } from '../../lib/toastBus'
import { EmptyState, LoadingSkeleton, StatusBadge } from '../../components/ui/SharedUi'
import {
  DepartmentPageAlerts,
  DepartmentSelector,
  useHeadDepartmentSelection,
} from './HeadDepartmentWorkspace'

const CATEGORY_OPTIONS = [
  { value: 'proposal', label: 'Proposal' },
  { value: 'research', label: 'Research paper' },
  { value: 'documentation', label: 'Documentation' },
  { value: 'final_report', label: 'Final report' },
]

function errMsg(error, fallback) {
  return error?.response?.data?.message ?? fallback
}

function emptyDraftProfile(tpl) {
  const source = tpl.confirmedProfile || tpl.extractedProfile || {}
  return {
    title: tpl.title || '',
    description: tpl.description || '',
    confirmedProfile: {
      sourceFormat: source.sourceFormat === 'pdf' ? 'pdf' : 'docx',
      documentCategory: source.documentCategory || tpl.documentCategory,
      extractionNotice: source.extractionNotice || null,
      headings: Array.isArray(source.headings) ? source.headings.map((h) => ({
        text: h.text || '',
        level: Number(h.level || 1),
        numbering: h.numbering ?? '',
        required: h.required !== false,
        confidence: h.confidence || 'medium',
      })) : [],
      requiredElements: Array.isArray(source.requiredElements) ? source.requiredElements.map((el) => ({
        key: el.key,
        label: el.label,
        required: Boolean(el.required),
        present: Boolean(el.present ?? el.detected),
        location: el.location ?? null,
        confidence: el.confidence || 'medium',
      })) : [],
      limits: {
        statedMinPages: source.limits?.statedMinPages ?? '',
        statedMaxPages: source.limits?.statedMaxPages ?? '',
        statedMinWords: source.limits?.statedMinWords ?? '',
        statedMaxWords: source.limits?.statedMaxWords ?? '',
        observedPages: source.limits?.observedPages ?? null,
        observedWords: source.limits?.observedWords ?? null,
      },
      formattingRules: Array.isArray(source.formattingRules)
        ? source.formattingRules.map((rule) => ({
            ...rule,
            enabled: rule.enabled !== false,
          }))
        : [],
    },
  }
}

function normalizeLimitNumber(value) {
  if (value === '' || value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 1 ? Math.round(n) : null
}

export default function TemplatesPage() {
  const { departments, departmentId, setDepartmentId, enabled } = useHeadDepartmentSelection()
  const queryClient = useQueryClient()

  const [uploadForm, setUploadForm] = useState({
    documentCategory: 'proposal',
    title: '',
    description: '',
    file: null,
  })
  const [selectedTemplateId, setSelectedTemplateId] = useState(null)
  const [editorState, setEditorState] = useState(null)
  const [newHeadingText, setNewHeadingText] = useState('')

  const templatesQuery = useQuery({
    queryKey: ['head-document-templates', departmentId],
    enabled,
    queryFn: async () => (await api.get('/projects/templates', { params: { departmentId } })).data.data,
  })

  const templates = templatesQuery.data ?? []
  const selectedTemplate = useMemo(
    () => templates.find((t) => t.id === selectedTemplateId) ?? null,
    [templates, selectedTemplateId],
  )

  function openTemplateChecklist(tpl) {
    setSelectedTemplateId(tpl.id)
    setEditorState(emptyDraftProfile(tpl))
  }

  const uploadMutation = useMutation({
    mutationFn: async () => {
      const formData = new FormData()
      formData.append('departmentId', departmentId)
      formData.append('documentCategory', uploadForm.documentCategory)
      formData.append('title', uploadForm.title)
      if (uploadForm.description.trim()) {
        formData.append('description', uploadForm.description.trim())
      }
      formData.append('templateFile', uploadForm.file)
      return (await api.post('/projects/templates/upload', formData)).data.data
    },
    onSuccess: (created) => {
      publishToast({
        type: 'success',
        message: `Uploaded v${created.version}. Review the extracted rules and confirm before activating.`,
      })
      setUploadForm({ documentCategory: 'proposal', title: '', description: '', file: null })
      void queryClient.invalidateQueries({ queryKey: ['head-document-templates', departmentId] })
      openTemplateChecklist(created)
    },
  })

  const confirmMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        title: editorState.title,
        description: editorState.description || null,
        confirmedProfile: {
          ...editorState.confirmedProfile,
          headings: editorState.confirmedProfile.headings
            .filter((h) => h.text.trim())
            .map((h, idx) => ({
              ...h,
              order: idx + 1,
              text: h.text.trim(),
              level: Number(h.level || 1),
              numbering: h.numbering ? String(h.numbering).trim() : null,
            })),
          limits: {
            ...editorState.confirmedProfile.limits,
            statedMinPages: normalizeLimitNumber(editorState.confirmedProfile.limits.statedMinPages),
            statedMaxPages: normalizeLimitNumber(editorState.confirmedProfile.limits.statedMaxPages),
            statedMinWords: normalizeLimitNumber(editorState.confirmedProfile.limits.statedMinWords),
            statedMaxWords: normalizeLimitNumber(editorState.confirmedProfile.limits.statedMaxWords),
          },
        },
      }
      return (await api.post(`/projects/templates/${selectedTemplate.id}/confirm`, payload)).data.data
    },
    onSuccess: (updated) => {
      publishToast({ type: 'success', message: 'Template checklist confirmed. You can now activate this version.' })
      void queryClient.invalidateQueries({ queryKey: ['head-document-templates', departmentId] })
      openTemplateChecklist(updated)
    },
  })

  const activateMutation = useMutation({
    mutationFn: async (templateId) =>
      (await api.post(`/projects/templates/${templateId}/activate`)).data.data,
    onSuccess: (activated) => {
      publishToast({ type: 'success', message: `${activated.title} (v${activated.version}) is now active.` })
      void queryClient.invalidateQueries({ queryKey: ['head-document-templates', departmentId] })
      if (selectedTemplateId === activated.id) openTemplateChecklist(activated)
    },
  })

  const deleteMutation = useMutation({
    mutationFn: async (templateId) =>
      (await api.delete(`/projects/templates/${templateId}`)).data.data,
    onSuccess: (_res, deletedId) => {
      publishToast({ type: 'success', message: 'Template version deleted.' })
      if (selectedTemplateId === deletedId) {
        setSelectedTemplateId(null)
        setEditorState(null)
      }
      void queryClient.invalidateQueries({ queryKey: ['head-document-templates', departmentId] })
    },
  })

  async function handleDownload(tpl) {
    try {
      const response = await api.get(`/projects/templates/${tpl.id}/download`, { responseType: 'blob' })
      const url = URL.createObjectURL(response.data)
      const link = window.document.createElement('a')
      link.href = url
      link.download = tpl.originalFilename || `${tpl.title}.docx`
      window.document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      publishToast({ type: 'error', message: errMsg(error, 'Could not download template file') })
    }
  }

  function updateRequiredElement(key, checked) {
    setEditorState((prev) => ({
      ...prev,
      confirmedProfile: {
        ...prev.confirmedProfile,
        requiredElements: prev.confirmedProfile.requiredElements.map((item) =>
          item.key === key ? { ...item, required: checked } : item,
        ),
      },
    }))
  }

  function updateFormattingRule(key, enabled) {
    setEditorState((prev) => ({
      ...prev,
      confirmedProfile: {
        ...prev.confirmedProfile,
        formattingRules: prev.confirmedProfile.formattingRules.map((rule) =>
          rule.key === key ? { ...rule, enabled } : rule,
        ),
      },
    }))
  }

  function updateHeading(idx, patch) {
    setEditorState((prev) => ({
      ...prev,
      confirmedProfile: {
        ...prev.confirmedProfile,
        headings: prev.confirmedProfile.headings.map((h, i) => (i === idx ? { ...h, ...patch } : h)),
      },
    }))
  }

  function removeHeading(idx) {
    setEditorState((prev) => ({
      ...prev,
      confirmedProfile: {
        ...prev.confirmedProfile,
        headings: prev.confirmedProfile.headings.filter((_, i) => i !== idx),
      },
    }))
  }

  function addHeading() {
    const clean = newHeadingText.trim()
    if (!clean) return
    setEditorState((prev) => ({
      ...prev,
      confirmedProfile: {
        ...prev.confirmedProfile,
        headings: [
          ...prev.confirmedProfile.headings,
          { text: clean, level: 1, numbering: null, required: true, confidence: 'high' },
        ],
      },
    }))
    setNewHeadingText('')
  }

  return (
    <div className="page-content">
      <div className="page-header">
        <div>
          <h1 className="page-title">Department document templates</h1>
          <p className="page-subtitle">
            Upload official PDF, DOCX, or DOC templates per document stage, review the AI-extracted checklist, confirm rules, and activate one active version at a time.
          </p>
        </div>
      </div>

      <DepartmentSelector
        departments={departments}
        departmentId={departmentId}
        onChange={(next) => {
          setDepartmentId(next)
          setSelectedTemplateId(null)
          setEditorState(null)
        }}
      />
      {!departmentId && <p className="muted-copy">Select one of your assigned departments to manage templates.</p>}
      <DepartmentPageAlerts errors={[templatesQuery.error, uploadMutation.error, confirmMutation.error, activateMutation.error]} />

      {enabled && (
        <>
          <section className="academic-card">
            <div className="page-header">
              <div>
                <h2 className="section-title">Upload official template file</h2>
                <p className="page-subtitle">
                  Accepted formats: .pdf, .docx, or legacy .doc (converted via LibreOffice if available). Files are stored securely outside the web root.
                </p>
              </div>
            </div>

            <form
              className="rules-form"
              onSubmit={(event) => {
                event.preventDefault()
                uploadMutation.mutate()
              }}
            >
              <div className="rules-grid">
                <label className="form-field">
                  <span className="form-label">Document type</span>
                  <select
                    className="form-input"
                    value={uploadForm.documentCategory}
                    onChange={(e) => setUploadForm({ ...uploadForm, documentCategory: e.target.value })}
                  >
                    {CATEGORY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </label>

                <label className="form-field">
                  <span className="form-label">Template title</span>
                  <input
                    className="form-input"
                    required
                    minLength={2}
                    maxLength={160}
                    placeholder="e.g. CS Final Report Format 2026"
                    value={uploadForm.title}
                    onChange={(e) => setUploadForm({ ...uploadForm, title: e.target.value })}
                  />
                </label>

                <label className="form-field">
                  <span className="form-label">Template file (.pdf, .docx, .doc)</span>
                  <input
                    className="form-input file-input"
                    type="file"
                    accept=".pdf,.docx,.doc"
                    required
                    onChange={(e) => setUploadForm({ ...uploadForm, file: e.target.files?.[0] ?? null })}
                  />
                </label>
              </div>

              <label className="form-field">
                <span className="form-label">Notes for department (optional)</span>
                <input
                  className="form-input"
                  maxLength={2000}
                  placeholder="Optional revision notes or academic year reference"
                  value={uploadForm.description}
                  onChange={(e) => setUploadForm({ ...uploadForm, description: e.target.value })}
                />
              </label>

              <div className="action-row">
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={!uploadForm.file || !uploadForm.title.trim() || uploadMutation.isPending}
                >
                  <FileUp size={16} />
                  {uploadMutation.isPending ? 'Uploading & extracting rules…' : 'Upload & extract checklist'}
                </button>
              </div>
            </form>
          </section>

          {selectedTemplate && editorState && (
            <section className="academic-card" id="template-checklist-editor">
              <div className="page-header">
                <div>
                  <h2 className="section-title">
                    Review & confirm rules — {selectedTemplate.title} (v{selectedTemplate.version})
                  </h2>
                  <p className="page-subtitle">
                    Source: {selectedTemplate.originalFilename || 'uploaded template'} · Extracted format:{' '}
                    <strong>{editorState.confirmedProfile.sourceFormat?.toUpperCase()}</strong>
                  </p>
                </div>
                <div className="action-row">
                  <StatusBadge status={selectedTemplate.status} />
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setSelectedTemplateId(null)
                      setEditorState(null)
                    }}
                  >
                    Close review
                  </button>
                </div>
              </div>

              {editorState.confirmedProfile.extractionNotice && (
                <div className="table-warning" role="status">
                  {editorState.confirmedProfile.extractionNotice}
                </div>
              )}

              <div className="rules-grid">
                <label className="form-field">
                  <span className="form-label">Template title</span>
                  <input
                    className="form-input"
                    value={editorState.title}
                    onChange={(e) => setEditorState((prev) => ({ ...prev, title: e.target.value }))}
                  />
                </label>
                <label className="form-field">
                  <span className="form-label">Min pages (optional)</span>
                  <input
                    className="form-input"
                    type="number"
                    min={1}
                    max={2000}
                    value={editorState.confirmedProfile.limits.statedMinPages}
                    onChange={(e) => setEditorState((prev) => ({
                      ...prev,
                      confirmedProfile: {
                        ...prev.confirmedProfile,
                        limits: { ...prev.confirmedProfile.limits, statedMinPages: e.target.value },
                      },
                    }))}
                  />
                </label>
                <label className="form-field">
                  <span className="form-label">Max pages (optional)</span>
                  <input
                    className="form-input"
                    type="number"
                    min={1}
                    max={2000}
                    value={editorState.confirmedProfile.limits.statedMaxPages}
                    onChange={(e) => setEditorState((prev) => ({
                      ...prev,
                      confirmedProfile: {
                        ...prev.confirmedProfile,
                        limits: { ...prev.confirmedProfile.limits, statedMaxPages: e.target.value },
                      },
                    }))}
                  />
                </label>
                <label className="form-field">
                  <span className="form-label">Min words (optional)</span>
                  <input
                    className="form-input"
                    type="number"
                    min={1}
                    max={500000}
                    value={editorState.confirmedProfile.limits.statedMinWords}
                    onChange={(e) => setEditorState((prev) => ({
                      ...prev,
                      confirmedProfile: {
                        ...prev.confirmedProfile,
                        limits: { ...prev.confirmedProfile.limits, statedMinWords: e.target.value },
                      },
                    }))}
                  />
                </label>
                <label className="form-field">
                  <span className="form-label">Max words (optional)</span>
                  <input
                    className="form-input"
                    type="number"
                    min={1}
                    max={500000}
                    value={editorState.confirmedProfile.limits.statedMaxWords}
                    onChange={(e) => setEditorState((prev) => ({
                      ...prev,
                      confirmedProfile: {
                        ...prev.confirmedProfile,
                        limits: { ...prev.confirmedProfile.limits, statedMaxWords: e.target.value },
                      },
                    }))}
                  />
                </label>
              </div>

              <div>
                <h3 className="section-title">Required document elements</h3>
                <p className="muted-copy">Checked elements are verified during advisor template checks.</p>
                <div className="template-checklist-grid">
                  {editorState.confirmedProfile.requiredElements.map((item) => (
                    <label key={item.key} className="template-check-tile">
                      <input
                        type="checkbox"
                        checked={item.required}
                        onChange={(e) => updateRequiredElement(item.key, e.target.checked)}
                      />
                      <span>
                        <strong>{item.label}</strong>
                        <span className="muted-copy">
                          {item.present ? ' Detected in uploaded file' : ' Not detected automatically'}
                          {item.location ? ` (${item.location})` : ''}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="section-title">Extracted formatting rules</h3>
                <p className="muted-copy">
                  Uncheck any formatting rule you do not want enforced. Low-confidence rules generate warnings only.
                </p>
                {editorState.confirmedProfile.formattingRules.length === 0 ? (
                  <p className="muted-copy">No formatting rules were extracted from this file.</p>
                ) : (
                  <div className="template-format-summary">
                    {editorState.confirmedProfile.formattingRules.map((rule) => {
                      const val = typeof rule.expected === 'object' && rule.expected !== null
                        ? (rule.key === 'margins_inches'
                            ? `T:${rule.expected.top} B:${rule.expected.bottom} L:${rule.expected.left} R:${rule.expected.right}`
                            : JSON.stringify(rule.expected))
                        : String(rule.expected ?? '—')
                      return (
                        <label key={rule.key} className="template-format-chip">
                          <div className="action-row">
                            <input
                              type="checkbox"
                              checked={rule.enabled !== false}
                              onChange={(e) => updateFormattingRule(rule.key, e.target.checked)}
                            />
                            <span className="muted-copy">{rule.label}</span>
                          </div>
                          <strong>{val}</strong>
                          <StatusBadge status={rule.confidence || 'low'} label={`${rule.confidence || 'low'} confidence`} />
                        </label>
                      )
                    })}
                  </div>
                )}
              </div>

              <div>
                <h3 className="section-title">Ordered section headings ({editorState.confirmedProfile.headings.length})</h3>
                <div className="template-heading-list">
                  {editorState.confirmedProfile.headings.map((h, idx) => (
                    <div key={idx} className="template-heading-row">
                      <label className="template-heading-toggle">
                        <input
                          type="checkbox"
                          checked={h.required !== false}
                          onChange={(e) => updateHeading(idx, { required: e.target.checked })}
                        />
                        <span>Req</span>
                      </label>
                      <input
                        className="form-input template-heading-num"
                        placeholder="#"
                        value={h.numbering ?? ''}
                        onChange={(e) => updateHeading(idx, { numbering: e.target.value })}
                      />
                      <select
                        className="form-input template-heading-lvl"
                        value={h.level ?? 1}
                        onChange={(e) => updateHeading(idx, { level: Number(e.target.value) })}
                      >
                        <option value={1}>H1</option>
                        <option value={2}>H2</option>
                        <option value={3}>H3</option>
                        <option value={4}>H4</option>
                      </select>
                      <input
                        className="form-input"
                        value={h.text}
                        onChange={(e) => updateHeading(idx, { text: e.target.value })}
                      />
                      <button
                        type="button"
                        className="btn-secondary"
                        aria-label="Remove heading"
                        onClick={() => removeHeading(idx)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="action-row" style={{ marginTop: '0.75rem' }}>
                  <input
                    className="form-input"
                    placeholder="Add missing heading (e.g. 4. Conclusion)"
                    value={newHeadingText}
                    onChange={(e) => setNewHeadingText(e.target.value)}
                  />
                  <button type="button" className="btn-secondary" onClick={addHeading}>
                    <Plus size={14} /> Add heading
                  </button>
                </div>
              </div>

              <div className="action-row wrap-actions">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={confirmMutation.isPending}
                  onClick={() => confirmMutation.mutate()}
                >
                  <ShieldCheck size={16} />
                  {confirmMutation.isPending ? 'Saving checklist…' : 'Confirm template checklist'}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={!selectedTemplate.confirmedProfile || selectedTemplate.isActive || activateMutation.isPending}
                  onClick={() => activateMutation.mutate(selectedTemplate.id)}
                >
                  <CheckCircle2 size={16} />
                  {selectedTemplate.isActive ? 'Currently active' : 'Activate this version'}
                </button>
              </div>
            </section>
          )}

          <section className="academic-card">
            <div className="page-header">
              <div>
                <h2 className="section-title">Template versions & archive</h2>
                <p className="page-subtitle">
                  Only one version can be active per department and document type; previous versions remain preserved.
                </p>
              </div>
            </div>

            {templatesQuery.isLoading && <LoadingSkeleton rows={4} />}
            {!templatesQuery.isLoading && templates.length === 0 && (
              <EmptyState
                icon={Layers}
                title="No uploaded templates yet"
                description="Upload a department .pdf, .docx, or .doc template above to extract and confirm checking rules."
              />
            )}

            {templates.length > 0 && (
              <div className="stacked-card-list">
                {templates.map((tpl) => (
                  <article key={tpl.id} className="stacked-card-item">
                    <div className="page-header">
                      <div>
                        <strong>{tpl.title}</strong>
                        <p className="muted-copy">
                          {CATEGORY_OPTIONS.find((c) => c.value === tpl.documentCategory)?.label ?? tpl.documentCategory}
                          {' · '}Version {tpl.version}
                          {tpl.originalFilename ? ` · ${tpl.originalFilename}` : ''}
                        </p>
                      </div>
                      <StatusBadge status={tpl.status || (tpl.isActive ? 'active' : 'draft')} />
                    </div>

                    <div className="muted-copy">
                      {tpl.confirmedProfile
                        ? `Confirmed checklist (${tpl.confirmedProfile.headings?.length ?? 0} headings)`
                        : 'Pending Department Head review & confirmation'}
                      {tpl.confirmedByName ? ` · Confirmed by ${tpl.confirmedByName}` : ''}
                    </div>

                    <div className="action-row wrap-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => openTemplateChecklist(tpl)}
                      >
                        {tpl.confirmedProfile ? 'Review / edit checklist' : 'Review & confirm'}
                      </button>
                      {tpl.storageKey && (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => handleDownload(tpl)}
                        >
                          <Download size={14} /> Download file
                        </button>
                      )}
                      {!tpl.isActive && (
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={!tpl.confirmedProfile || activateMutation.isPending}
                          onClick={() => activateMutation.mutate(tpl.id)}
                        >
                          Activate v{tpl.version}
                        </button>
                      )}
                      {!tpl.isActive && (
                        <button
                          type="button"
                          className="btn-danger"
                          disabled={deleteMutation.isPending}
                          onClick={() => {
                            if (window.confirm(`Delete template "${tpl.title}" (v${tpl.version})?`)) {
                              deleteMutation.mutate(tpl.id)
                            }
                          }}
                        >
                          <Trash2 size={14} /> Delete
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
