import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import api from '../../lib/api'
import { StatusBadge } from '../../components/ui/SharedUi'
import {
  DepartmentPageAlerts,
  DepartmentSelector,
  useHeadDepartmentSelection,
} from './HeadDepartmentWorkspace'

const EMPTY_TEMPLATE = {
  documentCategory: 'proposal',
  title: '',
  description: '',
  requiredSectionsText: 'Abstract\nIntroduction\nProblem Statement\nObjectives\nMethodology\nReferences',
  minWordCount: 500,
  maxWordCount: '',
  allowedExtensions: ['pdf', 'docx'],
  requireHeadings: true,
}

export default function TemplatesPage() {
  const { departments, departmentId, setDepartmentId, enabled } = useHeadDepartmentSelection()
  const queryClient = useQueryClient()
  const [form, setForm] = useState(EMPTY_TEMPLATE)

  const templatesQuery = useQuery({
    queryKey: ['head-document-templates', departmentId],
    enabled,
    queryFn: async () => (await api.get('/projects/templates', { params: { departmentId } })).data.data,
  })

  const createMutation = useMutation({
    mutationFn: async () => {
      const requiredSections = form.requiredSectionsText
        .split(/\r?\n|,/)
        .map((s) => s.trim())
        .filter(Boolean)
      return (await api.post('/projects/templates', {
        departmentId,
        documentCategory: form.documentCategory,
        title: form.title,
        description: form.description,
        requiredSections,
        minWordCount: Number(form.minWordCount || 0),
        maxWordCount: form.maxWordCount === '' ? null : Number(form.maxWordCount),
        allowedExtensions: form.allowedExtensions,
        requireHeadings: form.requireHeadings,
      })).data.data
    },
    onSuccess: () => {
      setForm(EMPTY_TEMPLATE)
      void queryClient.invalidateQueries({ queryKey: ['head-document-templates', departmentId] })
    },
  })

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isActive }) =>
      (await api.patch(`/projects/templates/${id}`, { isActive })).data.data,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['head-document-templates', departmentId] }),
  })

  const deleteMutation = useMutation({
    mutationFn: async (id) => (await api.delete(`/projects/templates/${id}`)).data.data,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['head-document-templates', departmentId] }),
  })

  function toggleExtension(ext) {
    setForm((current) => {
      const exists = current.allowedExtensions.includes(ext)
      if (exists && current.allowedExtensions.length === 1) return current
      return {
        ...current,
        allowedExtensions: exists
          ? current.allowedExtensions.filter((item) => item !== ext)
          : [...current.allowedExtensions, ext],
      }
    })
  }

  return (
    <div className="page-content">
      <div className="page-header">
        <div>
          <h1 className="page-title">Document templates & compliance rules</h1>
          <p className="page-subtitle">
            Define required sections, word count bounds, and allowed file formats for each project deliverable stage.
          </p>
        </div>
      </div>

      <DepartmentSelector departments={departments} departmentId={departmentId} onChange={setDepartmentId} />
      {!departmentId && <p className="muted-copy">Select one of your assigned departments to continue.</p>}
      <DepartmentPageAlerts errors={[templatesQuery.error]} />

      {enabled && (
        <>
          <section className="academic-card">
            <h2 className="section-title">Create document template</h2>
            <form className="rules-form" onSubmit={(e) => { e.preventDefault(); createMutation.mutate() }}>
              <div className="form-grid">
                <label className="form-field">
                  <span className="form-label">Document stage</span>
                  <select className="form-input" value={form.documentCategory}
                    onChange={(e) => setForm({ ...form, documentCategory: e.target.value })}>
                    <option value="proposal">Proposal</option>
                    <option value="research">Research document</option>
                    <option value="progress">Progress report</option>
                    <option value="implementation">Implementation document</option>
                    <option value="final_report">Final report</option>
                    <option value="advisor_document">General advisor document</option>
                    <option value="defense_correction">Defense correction</option>
                  </select>
                </label>
                <label className="form-field">
                  <span className="form-label">Template title</span>
                  <input className="form-input" required minLength={2} maxLength={160}
                    placeholder="e.g. BSc Proposal Standard Format"
                    value={form.title}
                    onChange={(e) => setForm({ ...form, title: e.target.value })} />
                </label>
                <label className="form-field">
                  <span className="form-label">Minimum word count</span>
                  <input className="form-input" type="number" min={0} max={500000}
                    value={form.minWordCount}
                    onChange={(e) => setForm({ ...form, minWordCount: e.target.value })} />
                </label>
                <label className="form-field">
                  <span className="form-label">Maximum word count (optional)</span>
                  <input className="form-input" type="number" min={1} max={500000}
                    value={form.maxWordCount}
                    onChange={(e) => setForm({ ...form, maxWordCount: e.target.value })} />
                </label>
              </div>
              <label className="form-field">
                <span className="form-label">Required sections (one per line or comma-separated)</span>
                <textarea className="form-input" rows={4} required
                  value={form.requiredSectionsText}
                  onChange={(e) => setForm({ ...form, requiredSectionsText: e.target.value })} />
              </label>
              <label className="form-field">
                <span className="form-label">Guidelines / notes (optional)</span>
                <textarea className="form-input" rows={2} maxLength={2000}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })} />
              </label>
              <div className="action-row">
                <label className="checkbox-inline">
                  <input type="checkbox" checked={form.allowedExtensions.includes('pdf')}
                    onChange={() => toggleExtension('pdf')} /> PDF
                </label>
                <label className="checkbox-inline">
                  <input type="checkbox" checked={form.allowedExtensions.includes('docx')}
                    onChange={() => toggleExtension('docx')} /> DOCX
                </label>
                <label className="checkbox-inline">
                  <input type="checkbox" checked={form.requireHeadings}
                    onChange={(e) => setForm({ ...form, requireHeadings: e.target.checked })} /> Require clear section headings
                </label>
              </div>
              <button className="btn-primary" disabled={createMutation.isPending}>
                <Plus size={16} /> {createMutation.isPending ? 'Saving template…' : 'Create template'}
              </button>
            </form>
          </section>

          <section className="academic-card">
            <h2 className="section-title">Configured templates</h2>
            <div className="table-wrapper">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Stage</th>
                    <th>Required sections</th>
                    <th>Word bounds</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(templatesQuery.data ?? []).map((tpl) => (
                    <tr key={tpl.id}>
                      <td>
                        <strong>{tpl.title}</strong>
                        {tpl.description && <p className="muted-copy">{tpl.description}</p>}
                      </td>
                      <td>{tpl.documentCategory.replaceAll('_', ' ')}</td>
                      <td>{tpl.requiredSections.join(', ')}</td>
                      <td>
                        {tpl.minWordCount} — {tpl.maxWordCount ?? '∞'} words
                        <div className="muted-copy">{tpl.allowedExtensions.join(', ').toUpperCase()}</div>
                      </td>
                      <td><StatusBadge status={tpl.isActive ? 'active' : 'inactive'} /></td>
                      <td>
                        <div className="action-row">
                          <button type="button" className="btn-secondary" disabled={toggleMutation.isPending}
                            onClick={() => toggleMutation.mutate({ id: tpl.id, isActive: !tpl.isActive })}>
                            {tpl.isActive ? 'Disable' : 'Enable'}
                          </button>
                          <button type="button" className="btn-danger" disabled={deleteMutation.isPending}
                            onClick={() => {
                              if (window.confirm(`Delete template "${tpl.title}"?`)) {
                                deleteMutation.mutate(tpl.id)
                              }
                            }}>
                            <Trash2 size={14} /> Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {templatesQuery.data?.length === 0 && (
                    <tr><td className="table-empty" colSpan={6}>No templates configured for this department yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  )
}
