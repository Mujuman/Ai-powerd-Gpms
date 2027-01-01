import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Check, ChevronDown, ChevronUp, FileCheck2, X } from 'lucide-react'
import api from '../../lib/api'
import { StatusBadge } from '../../components/ui/SharedUi'

const PROPOSAL_PREVIEW_LIMIT = 140

function shortText(text, expanded) {
  if (!text || expanded || text.length <= PROPOSAL_PREVIEW_LIMIT) return text
  return `${text.slice(0, PROPOSAL_PREVIEW_LIMIT).trimEnd()}…`
}

export default function AdvisorProjectsPage() {
  const queryClient = useQueryClient()
  const [markInputs, setMarkInputs] = useState({})
  const [declineNotes, setDeclineNotes] = useState({})
  const [expandedProposals, setExpandedProposals] = useState({})
  const projectsQuery = useQuery({
    queryKey: ['advisor-projects'],
    queryFn: async () => (await api.get('/projects/advisor/projects')).data.data,
  })
  const marksMutation = useMutation({
    mutationFn: async ({ groupId, studentMarks }) => (
      await api.put(`/projects/advisor/projects/${groupId}/marks`, { studentMarks })
    ).data.data,
    onSuccess: (_data, variables) => {
      setMarkInputs((current) => {
        const next = { ...current }
        for (const student of variables.studentMarks) {
          delete next[`${variables.groupId}:${student.studentUserId}`]
        }
        return next
      })
      void queryClient.invalidateQueries({ queryKey: ['advisor-projects'] })
    },
  })
  const respondMutation = useMutation({
    mutationFn: async ({ groupId, decision, note = '' }) =>
      (await api.post(`/projects/advisor/assignments/${groupId}/respond`, { decision, note })).data.data,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['advisor-projects'] })
      void queryClient.invalidateQueries({ queryKey: ['advisor-dashboard-projects'] })
    },
  })
  const projects = projectsQuery.data ?? []

  function saveMarks(event, project) {
    event.preventDefault()
    marksMutation.mutate({
      groupId: project.groupId,
      studentMarks: project.members.map((member) => {
        const key = `${project.groupId}:${member.userId}`
        const value = markInputs[key] ?? member.advisorMark ?? ''
        return {
          studentUserId: member.userId,
          mark: value === '' ? null : Number(value),
        }
      }),
    })
  }

  return (
    <div className="page-content">
      <div className="page-header">
        <div>
          <h1 className="page-title">Assigned projects</h1>
          <p className="page-subtitle">
            Review assigned projects, accept or decline supervision assignments, and submit advisor marks.
          </p>
        </div>
        <Link className="btn-secondary" to="/advisor/documents">
          <FileCheck2 size={16} /> Open document review
        </Link>
      </div>
      {projectsQuery.error && <div className="table-error" role="alert">
        {projectsQuery.error?.response?.data?.message ?? 'Could not load assigned projects'}
      </div>}
      {projectsQuery.isLoading && <div className="table-loading" aria-busy="true">Loading assigned projects…</div>}
      <div className="table-wrapper">
        <table className="data-table advisor-projects-table">
          <thead>
            <tr>
              <th>Project group</th>
              <th>Assignment</th>
              <th>Project proposal</th>
              <th>Group leader & members</th>
              <th>Advisor marks ( / 100 )</th>
            </tr>
          </thead>
          <tbody>
            {projects.map((project) => {
              const isProposalExpanded = Boolean(expandedProposals[project.groupId])
              const combinedProposalLength = (project.description?.length ?? 0) + (project.reviewNote?.length ?? 0)
              const canToggleProposal = combinedProposalLength > PROPOSAL_PREVIEW_LIMIT || Boolean(project.reviewNote && project.description)
              return (
              <tr key={project.groupId}>
                <td>
                  <div className="advisor-cell-stack">
                    <strong>{project.groupName}</strong>
                    <span className="muted-copy">{project.departmentName}</span>
                  </div>
                </td>
                <td>
                  <div className="advisor-cell-stack">
                    <StatusBadge status={project.assignmentStatus ?? 'accepted'} />
                    {project.assignmentStatus === 'pending' && (
                      <div className="head-review-actions">
                        <input
                          className="form-input"
                          placeholder="Reason required only if declining"
                          value={declineNotes[project.groupId] ?? ''}
                          onChange={(e) => setDeclineNotes((c) => ({ ...c, [project.groupId]: e.target.value }))}
                        />
                        <div className="action-row">
                          <button
                            type="button"
                            className="btn-primary"
                            disabled={respondMutation.isPending}
                            onClick={() => respondMutation.mutate({ groupId: project.groupId, decision: 'accepted' })}
                          >
                            <Check size={14} /> Accept
                          </button>
                          <button
                            type="button"
                            className="btn-danger"
                            disabled={respondMutation.isPending || !(declineNotes[project.groupId] ?? '').trim()}
                            onClick={() => respondMutation.mutate({
                              groupId: project.groupId,
                              decision: 'rejected',
                              note: declineNotes[project.groupId] ?? '',
                            })}
                          >
                            <X size={14} /> Decline
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </td>
                <td>
                  <div className="advisor-cell-stack">
                    <strong>{project.title ?? 'Not submitted'}</strong>
                    {project.description && (
                      <p className="muted-copy">
                        {shortText(project.description, isProposalExpanded)}
                      </p>
                    )}
                    {project.submissionStatus && <StatusBadge status={project.submissionStatus} />}
                    {project.reviewNote && (isProposalExpanded || !project.description) && (
                      <p className="muted-copy">{project.reviewNote}</p>
                    )}
                    {canToggleProposal && (
                      <button
                        type="button"
                        className="proposal-toggle-btn"
                        aria-expanded={isProposalExpanded}
                        onClick={() => setExpandedProposals((prev) => ({
                          ...prev,
                          [project.groupId]: !isProposalExpanded,
                        }))}
                      >
                        {isProposalExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                        {isProposalExpanded ? 'Show less' : 'Show more'}
                      </button>
                    )}
                  </div>
                </td>
                <td>
                  <div className="advisor-members-list">
                    {project.members.map((member) => (
                      <div className="advisor-member-row" key={member.userId}>
                        <span>{member.fullName} ({member.studentId ?? 'no ID'})</span>
                        {member.userId === project.leaderUserId && (
                          <span className="group-leader-badge">Leader</span>
                        )}
                      </div>
                    ))}
                  </div>
                </td>
                <td>
                  <form className="advisor-mark-form" onSubmit={(event) => saveMarks(event, project)}>
                    <div className="advisor-mark-rows">
                      {project.members.map((member) => {
                        const key = `${project.groupId}:${member.userId}`
                        return (
                          <label className="advisor-mark-row" key={member.userId}>
                            <span className="form-label" title={member.fullName}>{member.fullName}</span>
                            <input
                              className="form-input"
                              type="number"
                              min="0"
                              max="100"
                              step="0.01"
                              placeholder="0–100"
                              value={markInputs[key] ?? member.advisorMark ?? ''}
                              onChange={(event) => setMarkInputs((current) => ({
                                ...current,
                                [key]: event.target.value,
                              }))}
                            />
                          </label>
                        )
                      })}
                    </div>
                    <button className="btn-secondary advisor-mark-submit" type="submit" disabled={marksMutation.isPending}>
                      {marksMutation.isPending ? 'Saving marks…' : 'Save advisor marks'}
                    </button>
                  </form>
                </td>
              </tr>
              )
            })}
            {projectsQuery.data?.length === 0 && (
              <tr><td className="table-empty" colSpan={5}>No active project groups are assigned to you.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
