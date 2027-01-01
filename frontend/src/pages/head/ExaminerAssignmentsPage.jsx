import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Sparkles, X } from 'lucide-react'
import api from '../../lib/api'
import { publishToast } from '../../lib/toastBus'
import { StatusBadge } from '../../components/ui/SharedUi'
import {
  DepartmentPageAlerts,
  DepartmentSelector,
  useHeadDepartmentSelection,
} from './HeadDepartmentWorkspace'

function formatDate(value) {
  return value ? new Date(value).toLocaleString() : '—'
}

export default function ExaminerAssignmentsPage() {
  const { departments, departmentId, setDepartmentId, enabled } = useHeadDepartmentSelection()
  const queryClient = useQueryClient()
  const [recommendations, setRecommendations] = useState({})
  const [manualSelections, setManualSelections] = useState({})

  const queryOptions = (key, path) => ({
    queryKey: [key, departmentId],
    enabled,
    queryFn: async () => (await api.get(path, { params: { departmentId } })).data.data,
  })
  const defensesQuery = useQuery(queryOptions('head-project-defenses', '/projects/defenses'))
  const staffQuery = useQuery(queryOptions('head-project-staff', '/projects/staff'))
  const activeExaminers = (staffQuery.data ?? []).filter((member) =>
    member.role === 'examiner' && member.isActive)
  const finalDefenses = (defensesQuery.data ?? []).filter((schedule) =>
    schedule.defenseType === 'final' && schedule.status === 'scheduled')

  const recommendMutation = useMutation({
    mutationFn: async (scheduleId) => (await api.post(
      `/projects/defenses/${scheduleId}/examiners/recommend-ai`,
      { departmentId },
    )).data.data,
    onSuccess: (data) => {
      setRecommendations((prev) => ({ ...prev, [data.scheduleId]: data }))
      publishToast({ type: 'success', message: 'AI examiner recommendation generated. Review and accept or reject.' })
    },
  })

  const assignMutation = useMutation({
    mutationFn: async ({ scheduleId, examinerUserIds, assignmentMethod }) =>
      (await api.put(`/projects/defenses/${scheduleId}/examiners`, {
        departmentId,
        examinerUserIds,
        assignmentMethod,
      })).data.data,
    onSuccess: (_data, variables) => {
      publishToast({
        type: 'success',
        message: variables.assignmentMethod === 'ai'
          ? 'Accepted AI examiner recommendation.'
          : 'Examiners assigned manually.',
      })
      setRecommendations((prev) => {
        const next = { ...prev }
        delete next[variables.scheduleId]
        return next
      })
      for (const key of [
        'head-project-defenses',
        'head-project-staff',
        'head-project-results',
        'head-project-reports',
      ]) void queryClient.invalidateQueries({ queryKey: [key, departmentId] })
    },
  })

  const rejectMutation = useMutation({
    mutationFn: async ({ scheduleId, recommendedUserIds }) =>
      (await api.post(`/projects/defenses/${scheduleId}/examiners/reject-recommendation`, {
        departmentId,
        recommendedUserIds,
      })).data.data,
    onSuccess: (_data, variables) => {
      setRecommendations((prev) => {
        const next = { ...prev }
        delete next[variables.scheduleId]
        return next
      })
      publishToast({ type: 'success', message: 'AI examiner recommendation rejected. Pick examiners manually below.' })
    },
  })

  function updateManualChoice(scheduleId, slotIndex, value) {
    setManualSelections((prev) => {
      const current = prev[scheduleId] ?? ['', '']
      const next = [...current]
      next[slotIndex] = value
      return { ...prev, [scheduleId]: next }
    })
  }

  return (
    <div className="page-content">
      <div className="page-header">
        <div>
          <h1 className="page-title">Examiner assignments</h1>
          <p className="page-subtitle">
            Request AI examiner recommendations for scheduled final defenses (excluding each project’s advisor) and explicitly accept or reject them, or select examiners manually.
          </p>
        </div>
      </div>

      <DepartmentSelector
        departments={departments}
        departmentId={departmentId}
        onChange={(next) => {
          setDepartmentId(next)
          setRecommendations({})
          setManualSelections({})
        }}
      />
      {!departmentId && <p className="muted-copy">Select one of your assigned departments to continue.</p>}
      <DepartmentPageAlerts errors={[
        defensesQuery.error,
        staffQuery.error,
        recommendMutation.error,
        assignMutation.error,
        rejectMutation.error,
      ]} />

      {enabled && (
        <section className="academic-card">
          {(defensesQuery.isLoading || staffQuery.isLoading) && (
            <div className="table-loading" aria-busy="true">Loading final defenses and examiners…</div>
          )}
          {!staffQuery.isLoading && activeExaminers.length < 2 && (
            <p className="muted-copy">At least two active examiners must be assigned to this department.</p>
          )}

          <div className="stacked-card-list">
            {finalDefenses.map((schedule) => {
              const rec = recommendations[schedule.id]
              const manualPair = manualSelections[schedule.id] ?? ['', '']
              const canAssignManual = Boolean(manualPair[0] && manualPair[1] && manualPair[0] !== manualPair[1])

              return (
                <article key={schedule.id} className="stacked-card-item">
                  <div className="page-header">
                    <div>
                      <strong>{schedule.groupName}</strong> — {schedule.title ?? 'No approved project title'}
                      <p className="muted-copy">
                        {formatDate(schedule.scheduledAt)} · {schedule.venue}
                      </p>
                      <p className="muted-copy">
                        Current examiners:{' '}
                        <strong>
                          {schedule.examiners?.map((e) => e.fullName).join(', ') || 'Unassigned'}
                        </strong>
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={recommendMutation.isPending || activeExaminers.length < 2}
                      onClick={() => recommendMutation.mutate(schedule.id)}
                    >
                      <Sparkles size={15} />
                      {recommendMutation.isPending ? 'Generating…' : 'Recommend 2 examiners with AI'}
                    </button>
                  </div>

                  {rec?.recommended?.length > 0 && (
                    <div className="ai-recommendation-box">
                      <div className="page-header">
                        <strong>AI-recommended panel ({rec.modelName || 'similarity ranking'})</strong>
                        <StatusBadge status="pending" label="Awaiting confirmation" />
                      </div>
                      <p className="muted-copy">{rec.notice}</p>
                      <ul className="recommendation-bullet-list">
                        {rec.recommended.map((ex) => (
                          <li key={ex.userId}>
                            <strong>{ex.fullName}</strong> · Similarity {Math.round((ex.similarity ?? 0) * 100)}%
                            {' · '}Workload {ex.activeWorkload}
                          </li>
                        ))}
                      </ul>
                      <div className="action-row wrap-actions">
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={assignMutation.isPending}
                          onClick={() => assignMutation.mutate({
                            scheduleId: schedule.id,
                            examinerUserIds: rec.recommended.map((e) => e.userId),
                            assignmentMethod: 'ai',
                          })}
                        >
                          <Check size={14} /> Accept both examiners
                        </button>
                        <button
                          type="button"
                          className="btn-danger"
                          disabled={rejectMutation.isPending}
                          onClick={() => rejectMutation.mutate({
                            scheduleId: schedule.id,
                            recommendedUserIds: rec.recommended.map((e) => e.userId),
                          })}
                        >
                          <X size={14} /> Reject
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="rules-grid">
                    <label className="form-field">
                      <span className="form-label">Manual examiner 1</span>
                      <select
                        className="form-input"
                        value={manualPair[0]}
                        onChange={(e) => updateManualChoice(schedule.id, 0, e.target.value)}
                      >
                        <option value="">Select examiner 1</option>
                        {activeExaminers.map((ex) => (
                          <option key={ex.id} value={ex.id}>
                            {ex.fullName} ({ex.activeWorkload} defenses)
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="form-field">
                      <span className="form-label">Manual examiner 2</span>
                      <select
                        className="form-input"
                        value={manualPair[1]}
                        onChange={(e) => updateManualChoice(schedule.id, 1, e.target.value)}
                      >
                        <option value="">Select examiner 2</option>
                        {activeExaminers.map((ex) => (
                          <option key={ex.id} value={ex.id}>
                            {ex.fullName} ({ex.activeWorkload} defenses)
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="action-row">
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={!canAssignManual || assignMutation.isPending}
                        onClick={() => assignMutation.mutate({
                          scheduleId: schedule.id,
                          examinerUserIds: manualPair,
                          assignmentMethod: 'manual',
                        })}
                      >
                        Assign manually
                      </button>
                    </div>
                  </div>
                </article>
              )
            })}
            {finalDefenses.length === 0 && !defensesQuery.isLoading && (
              <p className="muted-copy">Scheduled final defenses will appear here.</p>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
