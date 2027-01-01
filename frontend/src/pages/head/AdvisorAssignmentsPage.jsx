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

export default function AdvisorAssignmentsPage() {
  const { departments, departmentId, setDepartmentId, enabled } = useHeadDepartmentSelection()
  const queryClient = useQueryClient()
  const [advisorSelections, setAdvisorSelections] = useState({})
  const [recommendations, setRecommendations] = useState({})

  const queryOptions = (key, path) => ({
    queryKey: [key, departmentId],
    enabled,
    queryFn: async () => (await api.get(path, { params: { departmentId } })).data.data,
  })

  const groupsQuery = useQuery(queryOptions('head-project-groups', '/projects/groups'))
  const staffQuery = useQuery(queryOptions('head-project-staff', '/projects/staff'))
  const groups = groupsQuery.data ?? []
  const advisors = (staffQuery.data ?? []).filter((member) =>
    member.role === 'academic_advisor' && member.isActive)
  const approvedGroups = groups.filter((group) => group.submissionStatus === 'approved' && group.isActive)

  const assignMutation = useMutation({
    mutationFn: async ({ groupId, advisorUserId, assignmentMethod = 'manual' }) =>
      (await api.put(`/projects/groups/${groupId}/advisor`, {
        advisorUserId,
        departmentId,
        assignmentMethod,
      })).data.data,
    onSuccess: (_data, variables) => {
      publishToast({
        type: 'success',
        message: variables.assignmentMethod === 'ai'
          ? 'Accepted AI advisor recommendation.'
          : 'Advisor assigned manually.',
      })
      setRecommendations((prev) => {
        const next = { ...prev }
        delete next[variables.groupId]
        return next
      })
      void queryClient.invalidateQueries({ queryKey: ['head-project-groups', departmentId] })
      void queryClient.invalidateQueries({ queryKey: ['head-project-staff', departmentId] })
    },
  })

  const batchRecommendMutation = useMutation({
    mutationFn: async () => (await api.post('/projects/groups/advisors/recommend-ai', {
      departmentId,
    })).data.data,
    onSuccess: (data) => {
      const next = {}
      for (const item of data.recommendations ?? []) {
        if (item.recommended) {
          next[item.groupId] = {
            recommended: item.recommended,
            alternatives: item.alternatives ?? [],
            modelName: data.modelName,
          }
        }
      }
      setRecommendations((prev) => ({ ...prev, ...next }))
      publishToast({
        type: 'success',
        message: Object.keys(next).length
          ? `Generated AI advisor recommendations for ${Object.keys(next).length} unassigned group(s). Review and accept or reject below.`
          : 'No unassigned approved groups needed a new AI recommendation.',
      })
    },
  })

  const singleRecommendMutation = useMutation({
    mutationFn: async (groupId) =>
      (await api.post(`/projects/groups/${groupId}/advisor/recommend-ai`, { departmentId })).data.data,
    onSuccess: (data) => {
      if (!data.recommended) {
        publishToast({ type: 'error', message: 'No eligible advisor recommendation returned.' })
        return
      }
      setRecommendations((prev) => ({
        ...prev,
        [data.groupId]: {
          recommended: data.recommended,
          alternatives: (data.candidates ?? []).filter((c) => c.userId !== data.recommended.userId).slice(0, 3),
          modelName: data.modelName,
        },
      }))
    },
  })

  const rejectRecommendationMutation = useMutation({
    mutationFn: async ({ groupId, recommendedAdvisorUserId }) =>
      (await api.post(`/projects/groups/${groupId}/advisor/reject-recommendation`, {
        departmentId,
        recommendedAdvisorUserId,
      })).data.data,
    onSuccess: (_data, variables) => {
      setRecommendations((prev) => {
        const next = { ...prev }
        delete next[variables.groupId]
        return next
      })
      publishToast({ type: 'success', message: 'AI recommendation rejected. Choose an advisor manually or request another suggestion.' })
    },
  })

  function changeDepartment(nextDepartmentId) {
    setDepartmentId(nextDepartmentId)
    setAdvisorSelections({})
    setRecommendations({})
    assignMutation.reset()
    batchRecommendMutation.reset()
  }

  return (
    <div className="page-content">
      <div className="page-header">
        <div>
          <h1 className="page-title">Advisor assignments</h1>
          <p className="page-subtitle">
            Advisors are never auto-assigned. Generate AI recommendations and accept or reject them, or select an advisor manually.
          </p>
        </div>
      </div>

      <DepartmentSelector departments={departments} departmentId={departmentId} onChange={changeDepartment} />
      {!departmentId && <p className="muted-copy">Select one of your assigned departments to continue.</p>}
      <DepartmentPageAlerts errors={[
        groupsQuery.error,
        staffQuery.error,
        assignMutation.error,
        batchRecommendMutation.error,
        singleRecommendMutation.error,
        rejectRecommendationMutation.error,
      ]} />

      {enabled && (
        <section className="academic-card">
          {groupsQuery.isLoading && <div className="table-loading" aria-busy="true">Loading project groups…</div>}

          <div className="head-review-actions">
            <button
              type="button"
              className="btn-primary"
              disabled={!approvedGroups.length || assignMutation.isPending || batchRecommendMutation.isPending}
              onClick={() => batchRecommendMutation.mutate()}
            >
              <Sparkles size={16} />
              {batchRecommendMutation.isPending
                ? 'Generating AI recommendations…'
                : 'Recommend advisors with AI (unassigned)'}
            </button>
            <p className="muted-copy">
              AI compares each approved project title and description with advisor titles, specialization, interests, and current workload limits.
              No advisor is assigned until you click Accept.
            </p>
          </div>

          <div className="stacked-card-list">
            {approvedGroups.map((group) => {
              const rec = recommendations[group.id]
              return (
                <article key={group.id} className="stacked-card-item">
                  <div className="page-header">
                    <div>
                      <strong>{group.name}</strong> — {group.title}
                      <p className="muted-copy">
                        Current advisor: <strong>{group.advisorName || 'Unassigned'}</strong>
                        {group.advisorAssignmentMethod
                          ? ` (${group.advisorAssignmentMethod === 'ai' ? 'AI accepted' : 'manual'})`
                          : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={singleRecommendMutation.isPending}
                      onClick={() => singleRecommendMutation.mutate(group.id)}
                    >
                      <Sparkles size={14} /> Recommend with AI
                    </button>
                  </div>

                  {rec?.recommended && (
                    <div className="ai-recommendation-box" role="region" aria-label={`AI recommendation for ${group.name}`}>
                      <div className="page-header">
                        <div>
                          <strong>Recommended: {rec.recommended.fullName}</strong>
                          <p className="muted-copy">
                            {rec.recommended.specialization || rec.recommended.title || 'Academic advisor'}
                            {' · '}Similarity: <strong>{Math.round((rec.recommended.similarity ?? 0) * 100)}%</strong>
                            {' · '}Workload: {rec.recommended.activeWorkload}/{rec.recommended.maxGroups}
                          </p>
                        </div>
                        <StatusBadge status="pending" label="Awaiting confirmation" />
                      </div>
                      <div className="action-row wrap-actions">
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={assignMutation.isPending}
                          onClick={() => assignMutation.mutate({
                            groupId: group.id,
                            advisorUserId: rec.recommended.userId,
                            assignmentMethod: 'ai',
                          })}
                        >
                          <Check size={14} /> Accept recommendation
                        </button>
                        <button
                          type="button"
                          className="btn-danger"
                          disabled={rejectRecommendationMutation.isPending}
                          onClick={() => rejectRecommendationMutation.mutate({
                            groupId: group.id,
                            recommendedAdvisorUserId: rec.recommended.userId,
                          })}
                        >
                          <X size={14} /> Reject
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="action-row wrap-actions">
                    <select
                      className="form-input"
                      aria-label={`Advisor for ${group.name}`}
                      value={advisorSelections[group.id] ?? ''}
                      onChange={(event) => setAdvisorSelections({
                        ...advisorSelections,
                        [group.id]: event.target.value,
                      })}
                    >
                      <option value="">Choose advisor manually…</option>
                      {advisors.map((advisor) => (
                        <option key={advisor.id} value={advisor.id}>
                          {advisor.fullName} ({advisor.activeWorkload} assigned groups)
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={!advisorSelections[group.id] || assignMutation.isPending}
                      onClick={() => assignMutation.mutate({
                        groupId: group.id,
                        advisorUserId: advisorSelections[group.id],
                        assignmentMethod: 'manual',
                      })}
                    >
                      Assign manually
                    </button>
                  </div>
                </article>
              )
            })}
            {approvedGroups.length === 0 && !groupsQuery.isLoading && (
              <p className="muted-copy">Approved project titles will appear here for advisor assignment.</p>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
