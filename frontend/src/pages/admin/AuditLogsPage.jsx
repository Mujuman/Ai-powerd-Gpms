import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import api from '../../lib/api'
import { LoadingSkeleton, PageHeader, StatusBadge } from '../../components/ui/SharedUi'

export default function AuditLogsPage() {
  const [filters, setFilters] = useState({
    page: 1,
    limit: 25,
    action: '',
    search: '',
    fromDate: '',
    toDate: '',
  })

  const actionsQuery = useQuery({
    queryKey: ['audit-log-actions'],
    queryFn: async () => (await api.get('/audit-logs/actions')).data.data,
  })

  const logsQuery = useQuery({
    queryKey: ['audit-logs', filters],
    queryFn: async () => {
      const params = { page: filters.page, limit: filters.limit }
      if (filters.action) params.action = filters.action
      if (filters.search.trim()) params.search = filters.search.trim()
      if (filters.fromDate) params.fromDate = filters.fromDate
      if (filters.toDate) params.toDate = filters.toDate
      return (await api.get('/audit-logs', { params })).data.data
    },
  })

  const result = logsQuery.data ?? { data: [], total: 0, page: 1, totalPages: 1 }

  function updateFilter(field, value) {
    setFilters((current) => ({ ...current, [field]: value, page: 1 }))
  }

  return (
    <div className="page-content">
      <PageHeader
        title="System audit logs"
        subtitle="Inspect authentication, user administration, approvals, locks, and AI actions across the system."
      />

      <section className="academic-card">
        <div className="audit-filter-grid" role="search" aria-label="Filter audit logs">
          <label className="form-field">
            <span className="form-label">Search actor, action, or target</span>
            <div className="input-with-icon">
              <Search size={16} aria-hidden="true" />
              <input
                className="form-input"
                type="search"
                placeholder="Search name, email, or target ID"
                value={filters.search}
                onChange={(e) => updateFilter('search', e.target.value)}
              />
            </div>
          </label>
          <label className="form-field">
            <span className="form-label">Action type</span>
            <select
              className="form-input"
              value={filters.action}
              onChange={(e) => updateFilter('action', e.target.value)}
            >
              <option value="">All actions</option>
              {(actionsQuery.data ?? []).map((act) => (
                <option key={act} value={act}>{act}</option>
              ))}
            </select>
          </label>
          <label className="form-field">
            <span className="form-label">From date</span>
            <input
              className="form-input"
              type="date"
              value={filters.fromDate}
              onChange={(e) => updateFilter('fromDate', e.target.value)}
            />
          </label>
          <label className="form-field">
            <span className="form-label">To date</span>
            <input
              className="form-input"
              type="date"
              value={filters.toDate}
              onChange={(e) => updateFilter('toDate', e.target.value)}
            />
          </label>
        </div>

        {logsQuery.isError && (
          <div className="table-error" role="alert">
            {logsQuery.error?.response?.data?.message ?? 'Could not load audit logs'}
          </div>
        )}
        {logsQuery.isLoading && <LoadingSkeleton rows={6} />}

        {!logsQuery.isLoading && (
          <>
            <div className="table-wrapper">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Target</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {result.data.map((log) => (
                    <tr key={log.id}>
                      <td>{new Date(log.createdAt).toLocaleString()}</td>
                      <td>
                        <strong>{log.actorName || 'System'}</strong>
                        {log.actorEmail && <div className="muted-copy">{log.actorEmail}</div>}
                        {log.actorRole && <StatusBadge status="info" label={log.actorRole.replaceAll('_', ' ')} />}
                      </td>
                      <td><code>{log.action}</code></td>
                      <td>
                        {log.targetType ? `${log.targetType}` : '—'}
                        {log.targetId && <div className="muted-copy"><code>{log.targetId}</code></div>}
                      </td>
                      <td>
                        {log.metadata
                          ? <code className="audit-json-preview">{JSON.stringify(log.metadata)}</code>
                          : '—'}
                      </td>
                    </tr>
                  ))}
                  {result.data.length === 0 && (
                    <tr><td className="table-empty" colSpan={5}>No audit entries match your filters.</td></tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="pagination-bar">
              <span className="muted-copy">
                Showing page {result.page} of {result.totalPages} ({result.total} records)
              </span>
              <div className="action-row">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={filters.page <= 1}
                  onClick={() => setFilters((c) => ({ ...c, page: c.page - 1 }))}
                >
                  <ChevronLeft size={16} /> Previous
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={filters.page >= result.totalPages}
                  onClick={() => setFilters((c) => ({ ...c, page: c.page + 1 }))}
                >
                  Next <ChevronRight size={16} />
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
