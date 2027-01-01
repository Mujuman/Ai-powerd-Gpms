import { useQuery } from '@tanstack/react-query'
import { ArrowRight, CalendarDays, FileText, GraduationCap, Lightbulb, MessageSquareText, UsersRound } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext'
import { RoleDashboard } from '../../components/RoleDashboard'
import { StudentProgressStepper } from '../../components/ui/SharedUi'
import api from '../../lib/api'

function StudentOverviewCard({ icon: Icon, title, value, detail, to, loading, error }) {
  const displayValue = loading ? 'Loading…' : error ? 'Could not load' : value
  const displayDetail = error ? 'Try opening this section again.' : detail

  return (
    <Link className="student-overview-card" to={to} aria-label={`${title}: ${displayValue}. ${displayDetail}`}>
      <span className="student-overview-icon" aria-hidden="true"><Icon size={20} /></span>
      <span className="student-overview-copy">
        <span className="student-overview-title">{title}</span>
        <strong className={error ? 'has-error' : ''}>{displayValue}</strong>
        <span className="student-overview-detail">{displayDetail}</span>
      </span>
      <ArrowRight className="student-overview-arrow" size={16} aria-hidden="true" />
    </Link>
  )
}

const WORK_AREAS = [
  {
    title: 'Academic record',
    description: 'View your academic information and latest eligibility evaluation.',
    icon: GraduationCap,
    status: 'Available',
    to: '/student/academic-record',
    tasks: ['Review your student profile', 'Check your latest eligibility'],
  },
  {
    title: 'Project title ideas',
    description: 'Explore project-only title suggestions based on your interests, application area, and tools.',
    icon: Lightbulb,
    status: 'Available',
    to: '/student/project/title-ideas',
    tasks: ['Generate 5 distinct titles with Llama 3.2', 'Use a suggested title in your proposal'],
  },
  {
    title: 'Project proposal',
    description: 'Submit a detailed proposal and see its similarity class, matched titles, and review status.',
    icon: FileText,
    status: 'Available',
    to: '/student/project/proposal',
    tasks: ['Submit, edit, or delete before advisor assignment', 'Track approval decisions'],
  },
  {
    title: 'Project documents',
    description: 'Upload proposals, research, progress, and final reports with template and grammar checks.',
    icon: FileText,
    status: 'Available',
    to: '/student/project/documents',
    tasks: ['Upload project deliverables', 'Address advisor feedback items'],
  },
  {
    title: 'Advisor chat',
    description: 'Send messages and follow up with your assigned project advisor.',
    icon: MessageSquareText,
    status: 'Available',
    to: '/student/project/advisor-chat',
    tasks: ['Read advisor messages', 'Ask a project question'],
  },
  {
    title: 'Defense schedule',
    description: 'Review your defense time, venue, chairperson, and authorized results.',
    icon: CalendarDays,
    status: 'Available',
    to: '/student/project/defense',
    tasks: ['View upcoming defense details', 'Track final decisions'],
  },
]

export default function StudentDashboard() {
  const { user } = useAuth()
  const studentQuery = useQuery({
    queryKey: ['my-student-record'],
    queryFn: async () => (await api.get('/students/me')).data.data.student,
  })
  const projectsQuery = useQuery({
    queryKey: ['student-projects'],
    queryFn: async () => (await api.get('/projects/mine')).data.data,
  })
  const defensesQuery = useQuery({
    queryKey: ['student-defenses'],
    queryFn: async () => (await api.get('/projects/mine/defenses')).data.data,
    refetchInterval: 30000,
  })

  const groups = projectsQuery.data ?? []
  const group = groups[0]
  const project = groups.find((item) => item.submissionId) ?? group
  const documentsQuery = useQuery({
    queryKey: ['project-documents', group?.groupId],
    enabled: Boolean(group?.groupId),
    queryFn: async () => (await api.get(`/projects/groups/${group.groupId}/documents`)).data.data,
  })

  const upcomingDefenses = (defensesQuery.data ?? [])
    .filter((schedule) => schedule.status === 'scheduled'
      && new Date(schedule.scheduledAt).getTime() >= Date.now())
    .sort((left, right) => new Date(left.scheduledAt) - new Date(right.scheduledAt))
  const upcomingDefense = upcomingDefenses[0]
  const groupMembershipCount = groups.reduce(
    (total, currentGroup) => total + (currentGroup.members?.length ?? 0),
    0,
  )
  const pendingProposalCount = groups.filter((currentGroup) =>
    currentGroup.submissionStatus === 'submitted').length
  const gpaValue = studentQuery.data?.gpa
  const gpa = gpaValue == null || gpaValue === ''
    ? 'Not recorded'
    : Number.isFinite(Number(gpaValue)) ? Number(gpaValue).toFixed(2) : 'Not recorded'
  const submissionStatus = project?.submissionStatus
    ? `Proposal ${project.submissionStatus}`
    : 'No proposal submitted'
  const defenseDate = upcomingDefense
    ? new Date(upcomingDefense.scheduledAt).toLocaleString()
    : null

  return (
    <RoleDashboard
      user={user}
      eyebrow="Student workspace"
      summary="Follow your graduation-project journey and keep your academic information up to date."
      workAreas={WORK_AREAS}
      footer="Your academic record, project proposal submission, document checks, advisor feedback, and defense schedule are available now."
    >
      <StudentProgressStepper
        project={project}
        documents={documentsQuery.data ?? []}
        defenses={defensesQuery.data ?? []}
      />

      <section className="student-statistics-section" aria-labelledby="student-statistics-title">
        <h2 id="student-statistics-title" className="section-title">Your statistics</h2>
        <div className="student-overview-grid">
          <StudentOverviewCard
            icon={UsersRound}
            title="Active project groups"
            value={groups.length}
            detail={group?.groupName ?? 'No project group assigned'}
            to="/student/project"
            loading={projectsQuery.isLoading}
            error={projectsQuery.isError}
          />
          <StudentOverviewCard
            icon={UsersRound}
            title="Group memberships"
            value={groupMembershipCount}
            detail="Active student memberships across your groups"
            to="/student/project"
            loading={projectsQuery.isLoading}
            error={projectsQuery.isError}
          />
          <StudentOverviewCard
            icon={FileText}
            title="Proposals awaiting review"
            value={pendingProposalCount}
            detail={project?.title && !['rejected', 'withdrawn'].includes(submissionStatus)
              ? `${project.title} · ${submissionStatus}`
              : submissionStatus}
            to="/student/project/proposal"
            loading={projectsQuery.isLoading}
            error={projectsQuery.isError}
          />
          <StudentOverviewCard
            icon={GraduationCap}
            title="Current GPA"
            value={gpa}
            detail="Latest GPA on your academic record"
            to="/student/academic-record"
            loading={studentQuery.isLoading}
            error={studentQuery.isError}
          />
          <StudentOverviewCard
            icon={CalendarDays}
            title="Upcoming defenses"
            value={upcomingDefenses.length}
            detail={upcomingDefense
              ? `Next: ${upcomingDefense.defenseType} · ${upcomingDefense.groupName} · ${defenseDate} · ${upcomingDefense.venue}`
              : defensesQuery.isError ? 'Could not load defense schedule.' : 'Scheduled defenses will appear here.'}
            to="/student/project/defense"
            loading={defensesQuery.isLoading}
            error={defensesQuery.isError}
          />
        </div>
      </section>
    </RoleDashboard>
  )
}
