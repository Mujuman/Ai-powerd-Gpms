import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  Activity,
  BookOpen,
  Building2,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  FileCheck2,
  FileText,
  FolderKanban,
  GitCompare,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  Lightbulb,
  LogOut,
  Menu,
  MessageCircle,
  SlidersHorizontal,
  Sparkles,
  SpellCheck,
  UsersRound,
  X,
} from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { RoleBadge } from './ui/RoleBadge'
import { Breadcrumbs, NotificationBell } from './ui/SharedUi'

const NAV_LINKS = {
  system_administrator: [
    { label: 'Dashboard', to: '/admin/dashboard', icon: LayoutDashboard },
    { label: 'Department Heads', to: '/admin/users', icon: UsersRound },
    { label: 'Departments', to: '/admin/departments', icon: Building2 },
    { label: 'Academic calendar', to: '/admin/academics', icon: CalendarDays },
    { label: 'Student records', to: '/admin/students', icon: GraduationCap },
    { label: 'Audit logs', to: '/admin/audit-logs', icon: Activity },
  ],
  department_head: [
    { label: 'Dashboard', to: '/head/dashboard', icon: LayoutDashboard },
    { label: 'Students', to: '/head/students', icon: GraduationCap },
    { label: 'Groups', to: '/head/groups', icon: UsersRound },
    { label: 'Advisors & Examiners', to: '/head/staff', icon: ClipboardCheck },
    { label: 'Projects', to: '/head/projects', icon: FolderKanban },
    { label: 'Templates', to: '/head/templates', icon: FileCheck2 },
    { label: 'Department rules', to: '/head/rules', icon: SlidersHorizontal },
    { label: 'Advisor assignments', to: '/head/advisor-assignments', icon: UsersRound },
    { label: 'Examiner assignments', to: '/head/examiner-assignments', icon: ClipboardCheck },
    { label: 'Final results', to: '/head/results', icon: FileText },
    { label: 'Proposal defenses', to: '/head/defenses', icon: CalendarDays },
  ],
  academic_advisor: [
    { label: 'Dashboard', to: '/advisor/dashboard', icon: LayoutDashboard },
    { label: 'Assigned projects', to: '/advisor/projects', icon: FolderKanban },
    { label: 'Document review', to: '/advisor/documents', end: true, icon: FileCheck2 },
    { label: 'Template check', to: '/advisor/documents/template-check', icon: ClipboardCheck },
    { label: 'Grammar check', to: '/advisor/documents/grammar-check', icon: SpellCheck },
    { label: 'AI summary', to: '/advisor/documents/summary', icon: Sparkles },
    { label: 'Version compare', to: '/advisor/documents/compare', icon: GitCompare },
    { label: 'Student project chat', to: '/advisor/chat', icon: MessageCircle },
  ],
  examiner: [
    { label: 'Dashboard', to: '/examiner/dashboard', icon: LayoutDashboard },
    { label: 'Defenses & assessments', to: '/examiner/defenses', icon: ClipboardCheck },
  ],
  student: [
    { label: 'Dashboard', to: '/student/dashboard', icon: LayoutDashboard },
    { label: 'Project group', to: '/student/project', end: true, icon: UsersRound },
    { label: 'Title ideas', to: '/student/project/title-ideas', icon: Lightbulb },
    { label: 'Project proposal', to: '/student/project/proposal', icon: FileText },
    { label: 'Advisor chat', to: '/student/project/advisor-chat', icon: MessageCircle },
    { label: 'Project documents', to: '/student/project/documents', icon: FolderKanban },
    { label: 'Defense schedule', to: '/student/project/defense', icon: CalendarDays },
    { label: 'Academic Record', to: '/student/academic-record', icon: BookOpen },
  ],
}

export function AppShell() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    setMobileOpen(false)
  }, [location.pathname])

  if (!user) return null

  const links = NAV_LINKS[user.role] ?? []

  async function handleLogout() {
    await logout()
    navigate('/login', { replace: true })
  }

  return (
    <div className={`app-shell${collapsed ? ' is-sidebar-collapsed' : ''}`}>
      {mobileOpen && (
        <div
          className="sidebar-backdrop"
          aria-hidden="true"
          onClick={() => setMobileOpen(false)}
        />
      )}

      <aside
        className={`sidebar${collapsed ? ' is-collapsed' : ''}${mobileOpen ? ' is-mobile-open' : ''}`}
        aria-label="Main navigation"
      >
        <div className="sidebar-brand">
          <div className="sidebar-brand-row">
            <img
              src="/werabe-university-logo.png"
              alt="Werabe University"
              className="sidebar-brand-logo"
            />
            <button
              type="button"
              className="sidebar-mobile-close"
              aria-label="Close navigation menu"
              onClick={() => setMobileOpen(false)}
            >
              <X size={18} />
            </button>
          </div>
          {!collapsed && (
            <span className="sidebar-system-name">AI Graduation Project System</span>
          )}
        </div>

        <nav className="sidebar-nav" aria-label="Role navigation">
          {links.map(({ label, to, end, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              title={collapsed ? label : undefined}
              className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
            >
              <Icon size={18} aria-hidden="true" />
              <span className="sidebar-link-label">{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className="sidebar-collapse-btn"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
            {!collapsed && <span>Collapse menu</span>}
          </button>
        </div>
      </aside>

      <div className="shell-body">
        <header className="shell-topbar" role="banner">
          <div className="shell-topbar-left">
            <button
              type="button"
              className="btn-icon mobile-menu-trigger"
              aria-label="Open navigation menu"
              aria-expanded={mobileOpen}
              onClick={() => setMobileOpen(true)}
            >
              <Menu size={18} />
            </button>
            <div className="shell-topbar-context">
              <span className="shell-topbar-context-mark">WRU</span>
              <Breadcrumbs />
            </div>
          </div>

          <div className="shell-topbar-right">
            <NotificationBell />
            <RoleBadge role={user.role} />
            <span className="shell-username" aria-label={`Signed in as ${user.fullName}`}>
              {user.fullName}
            </span>
            <Link
              to="/account/change-password"
              className="btn-icon"
              aria-label="Change password"
              title="Change password"
            >
              <KeyRound size={18} />
            </Link>
            <button
              type="button"
              onClick={handleLogout}
              className="btn-icon"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut size={18} />
            </button>
          </div>
        </header>

        <main className="shell-content" id="main-content">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
