import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCheck, Download, Lock, Pencil } from 'lucide-react'
import api from '../../lib/api'
import { publishToast } from '../../lib/toastBus'
import { StatusBadge } from '../../components/ui/SharedUi'
import {
  DepartmentPageAlerts,
  DepartmentSelector,
  useHeadDepartmentSelection,
} from './HeadDepartmentWorkspace'

function markValue(mark) {
  return mark == null ? '—' : mark
}

function examinerResult(examiner, defenseScheduled) {
  if (!defenseScheduled) return 'No final defense'
  if (!examiner) return 'Not assigned'
  return examiner.mark == null ? 'Pending' : examiner.mark
}

export default function ResultsPage() {
  const { departments, departmentId, setDepartmentId, enabled } = useHeadDepartmentSelection()
  const queryClient = useQueryClient()
  const [overrideTarget, setOverrideTarget] = useState(null)

  const resultsQuery = useQuery({
    queryKey: ['head-project-results', departmentId],
    enabled,
    queryFn: async () => (await api.get('/projects/results', {
      params: { departmentId },
    })).data.data,
  })

  const approveMutation = useMutation({
    mutationFn: async (payload) =>
      (await api.post('/projects/results/approve', { departmentId, ...payload })).data.data,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['head-project-results', departmentId] }),
  })

  const overrideMutation = useMutation({
    mutationFn: async () => (await api.patch(
      `/projects/results/${overrideTarget.groupId}/${overrideTarget.studentUserId}`,
      {
        departmentId,
        advisorMark: overrideTarget.advisorMark === '' ? null : Number(overrideTarget.advisorMark),
        examiner1Mark: overrideTarget.examiner1Mark === '' ? null : Number(overrideTarget.examiner1Mark),
        examiner2Mark: overrideTarget.examiner2Mark === '' ? null : Number(overrideTarget.examiner2Mark),
        reason: overrideTarget.reason,
      },
    )).data.data,
    onSuccess: () => {
      setOverrideTarget(null)
      void queryClient.invalidateQueries({ queryKey: ['head-project-results', departmentId] })
    },
  })

  async function exportExcel() {
    try {
      const response = await api.get('/projects/results/export', {
        params: { departmentId },
        responseType: 'blob',
      })
      const url = URL.createObjectURL(response.data)
      const link = document.createElement('a')
      link.href = url
      link.download = `final-project-results.xlsx`
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      publishToast({ type: 'success', message: 'Final results workbook exported.' })
    } catch (error) {
      publishToast({ type: 'error', message: error?.response?.data?.message ?? 'Could not export Excel file' })
    }
  }

  const rows = resultsQuery.data ?? []
  const readyCount = rows.filter((r) => !r.isLocked && r.totalMark != null).length

  return (
    <div className="page-content">
      <div className="page-header">
        <div>
          <h1 className="page-title">Final project results</h1>
          <p className="page-subtitle">
            Approve and lock total marks from advisor and examiner assessments, export to Excel, or override locked results with an audit record.
          </p>
        </div>
        {enabled && (
          <div className="action-row">
            {readyCount > 0 && (
              <button
                type="button"
                className="btn-primary"
                disabled={approveMutation.isPending}
                onClick={() => {
                  if (window.confirm(`Approve and lock ${readyCount} ready student result(s)? Examiners and advisors will no longer be able to edit locked marks.`)) {
                    approveMutation.mutate({ approveAllReady: true })
                  }
                }}
              >
                <CheckCheck size={16} /> Approve all ready ({readyCount})
              </button>
            )}
            <button type="button" className="btn-secondary" onClick={exportExcel} disabled={!rows.length}>
              <Download size={16} /> Export to Excel
            </button>
          </div>
        )}
      </div>

      <DepartmentSelector departments={departments} departmentId={departmentId} onChange={setDepartmentId} />
      {!departmentId && <p className="muted-copy">Select one of your assigned departments to continue.</p>}
      <DepartmentPageAlerts errors={[resultsQuery.error]} />
      {enabled && resultsQuery.isLoading && (
        <div className="table-loading" aria-busy="true">Loading final results…</div>
      )}
      {enabled && resultsQuery.data && (
        <div className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Student</th>
                <th scope="col">Group & Project</th>
                <th scope="col">Advisor</th>
                <th scope="col">Examiner 1</th>
                <th scope="col">Examiner 2</th>
                <th scope="col">Total mark</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((result) => {
                const examiners = result.examinerResults ?? []
                return (
                  <tr key={`${result.groupId}:${result.studentUserId}`}>
                    <td>{result.studentName}</td>
                    <td>
                      <strong>{result.groupName}</strong>
                      <div className="muted-copy">{result.title ?? 'No approved project title'}</div>
                    </td>
                    <td>{markValue(result.advisorMark)}</td>
                    <td>{examinerResult(examiners[0], result.finalDefenseScheduled)}</td>
                    <td>{examinerResult(examiners[1], result.finalDefenseScheduled)}</td>
                    <td><strong>{markValue(result.totalMark)}</strong></td>
                    <td>
                      <StatusBadge status={result.resultStatus} />
                      {result.modificationReason && (
                        <p className="muted-copy">Override: {result.modificationReason}</p>
                      )}
                    </td>
                    <td>
                      <div className="action-row">
                        {!result.isLocked && result.totalMark != null && (
                          <button
                            type="button"
                            className="btn-primary"
                            disabled={approveMutation.isPending}
                            onClick={() => approveMutation.mutate({
                              groupId: result.groupId,
                              studentUserId: result.studentUserId,
                            })}
                          >
                            <Lock size={14} /> Approve & lock
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => setOverrideTarget({
                            groupId: result.groupId,
                            studentUserId: result.studentUserId,
                            studentName: result.studentName,
                            advisorMark: result.advisorMark ?? '',
                            examiner1Mark: examiners[0]?.mark ?? '',
                            examiner2Mark: examiners[1]?.mark ?? '',
                            reason: '',
                          })}
                        >
                          <Pencil size={14} /> {result.isLocked ? 'Modify locked' : 'Adjust'}
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
              {rows.length === 0 && (
                <tr><td className="table-empty" colSpan={8}>No student results are available for this department.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {overrideTarget && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="override-result-title">
          <div className="modal-card">
            <h2 id="override-result-title" className="modal-title">
              Update result for {overrideTarget.studentName}
            </h2>
            <p className="muted-copy">
              Changes to approved/locked results are permitted only for the Department Head and are permanently recorded in the audit log.
            </p>
            <form className="modal-form" onSubmit={(e) => { e.preventDefault(); overrideMutation.mutate() }}>
              <label className="form-field">
                <span className="form-label">Advisor mark (0–100)</span>
                <input className="form-input" type="number" min={0} max={100} step={0.01}
                  value={overrideTarget.advisorMark}
                  onChange={(e) => setOverrideTarget({ ...overrideTarget, advisorMark: e.target.value })} />
              </label>
              <label className="form-field">
                <span className="form-label">Examiner 1 mark (0–100)</span>
                <input className="form-input" type="number" min={0} max={100} step={0.01}
                  value={overrideTarget.examiner1Mark}
                  onChange={(e) => setOverrideTarget({ ...overrideTarget, examiner1Mark: e.target.value })} />
              </label>
              <label className="form-field">
                <span className="form-label">Examiner 2 mark (0–100)</span>
                <input className="form-input" type="number" min={0} max={100} step={0.01}
                  value={overrideTarget.examiner2Mark}
                  onChange={(e) => setOverrideTarget({ ...overrideTarget, examiner2Mark: e.target.value })} />
              </label>
              <label className="form-field">
                <span className="form-label">Audit reason (required, min 5 characters)</span>
                <textarea className="form-input" required minLength={5} maxLength={2000} rows={3}
                  value={overrideTarget.reason}
                  onChange={(e) => setOverrideTarget({ ...overrideTarget, reason: e.target.value })} />
              </label>
              <div className="modal-actions">
                <button type="button" className="btn-secondary" onClick={() => setOverrideTarget(null)}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={overrideMutation.isPending}>
                  {overrideMutation.isPending ? 'Saving…' : 'Save & lock result'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
