import { useQuery } from '@tanstack/react-query'
import { ClipboardCheck, FileCheck2, FileText, MessageSquareText, UsersRound } from 'lucide-react'
import { useAuth } from '../../contexts/AuthContext'
import { RoleDashboard } from '../../components/RoleDashboard'
import api from '../../lib/api'

const WORK_AREAS = [
  {
    title: 'Assigned students & approvals',
    description: 'View assigned project groups, accept or decline supervision assignments, and submit advisor marks.',
    icon: UsersRound,
    status: 'Available',
    to: '/advisor/projects',
    tasks: ['Accept or decline new assignments', 'Submit advisor assessments'],
  },
  {
    title: 'Document review & AI summary',
    description: 'Review proposals, research, implementation, and final reports with template checks, AI summaries, diffs, and feedback items.',
    icon: FileText,
    status: 'Available',
    to: '/advisor/documents',
    tasks: ['Inspect template & grammar reports', 'Summarize documents & compare versions'],
  },
  {
    title: 'Advisor feedback items',
    description: 'Create structured feedback items and verify student revisions through Open, Addressed, and Accepted statuses.',
    icon: ClipboardCheck,
    status: 'Available',
    to: '/advisor/documents',
    tasks: ['Track revision items', 'Accept completed changes'],
  },
  {
    title: 'Student project chat',
    description: 'Communicate directly with your assigned project groups.',
    icon: MessageSquareText,
    status: 'Available',
    to: '/advisor/chat',
    tasks: ['Reply to student questions', 'Coordinate milestone meetings'],
  },
]

export default function AdvisorDashboard() {
  const { user } = useAuth()
  const projectsQuery = useQuery({
    queryKey: ['advisor-dashboard-projects'],
    queryFn: async () => (await api.get('/projects/advisor/projects')).data.data,
  })
  const projects = projectsQuery.data ?? []
  const groupCount = projects.length
  const memberCount = projects.reduce((total, project) => total + (project.members?.length ?? 0), 0)
  const pendingResponseCount = projects.filter((project) => project.assignmentStatus === 'pending').length
  const approvedCount = projects.filter((project) => project.submissionStatus === 'approved').length
  const statistics = [
    { label: 'Assigned groups', value: groupCount, description: 'Active groups under your supervision', icon: UsersRound },
    { label: 'Students', value: memberCount, description: 'Students in your assigned groups', icon: UsersRound },
    { label: 'Pending acceptance', value: pendingResponseCount, description: 'Assignments awaiting your confirmation', icon: FileText },
    { label: 'Approved proposals', value: approvedCount, description: 'Groups with approved proposals', icon: FileCheck2 },
  ]

  return (
    <RoleDashboard
      user={user}
      eyebrow="Advisor workspace"
      summary="Support your students from project planning through final submission."
      workAreas={WORK_AREAS}
      footer="Assigned project groups, AI document summaries, template reports, version comparisons, and student chat are available."
      statistics={statistics}
      statisticsLoading={projectsQuery.isLoading}
      statisticsError={projectsQuery.isError}
      statisticsErrorMessage="Could not load advisor statistics. Try refreshing the dashboard."
    />
  )
}
