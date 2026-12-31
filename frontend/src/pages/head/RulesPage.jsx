import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Save } from 'lucide-react'
import api from '../../lib/api'
import {
  DepartmentPageAlerts,
  DepartmentSelector,
  useHeadDepartmentSelection,
} from './HeadDepartmentWorkspace'

export default function RulesPage() {
  const { departments, departmentId, setDepartmentId, enabled } = useHeadDepartmentSelection()
  const queryClient = useQueryClient()
  const [form, setForm] = useState({
    minimumGpa: '',
    maximumGpa: '',
    minimumYearLevel: '',
    minimumGroupSize: '2',
    maximumGroupSize: '5',
    allowIndividualProjects: false,
    maxAdvisorGroups: '5',
    potentialThresholdPercent: '35',
    highThresholdPercent: '50',
  })

  const rulesQuery = useQuery({
    queryKey: ['department-rules', departmentId],
    enabled,
    queryFn: async () => (await api.get(`/students/rules/${departmentId}`)).data.data.rules,
  })

  useEffect(() => {
    if (!rulesQuery.data) return
    const r = rulesQuery.data
    setForm({
      minimumGpa: r.eligibility?.minimumGpa ?? '',
      maximumGpa: r.eligibility?.maximumGpa ?? '',
      minimumYearLevel: r.eligibility?.minimumYearLevel ?? '',
      minimumGroupSize: r.grouping?.minimumGroupSize ?? '',
      maximumGroupSize: r.grouping?.maximumGroupSize ?? '',
      allowIndividualProjects: Boolean(r.grouping?.allowIndividualProjects),
      maxAdvisorGroups: r.grouping?.maxAdvisorGroups ?? '',
      potentialThresholdPercent: String(Math.round((r.similarity?.potentialThreshold ?? 0.35) * 100)),
      highThresholdPercent: String(Math.round((r.similarity?.highThreshold ?? 0.50) * 100)),
    })
  }, [rulesQuery.data])

  const saveMutation = useMutation({
    mutationFn: async () => (await api.put(`/students/rules/${departmentId}`, {
      eligibility: {
        minimumGpa: form.minimumGpa === '' ? null : Number(form.minimumGpa),
        maximumGpa: form.maximumGpa === '' ? null : Number(form.maximumGpa),
        minimumYearLevel: form.minimumYearLevel === '' ? null : Number(form.minimumYearLevel),
      },
      grouping: {
        minimumGroupSize: form.minimumGroupSize === '' ? null : Number(form.minimumGroupSize),
        maximumGroupSize: form.maximumGroupSize === '' ? null : Number(form.maximumGroupSize),
        allowIndividualProjects: Boolean(form.allowIndividualProjects),
        maxAdvisorGroups: form.maxAdvisorGroups === '' ? null : Number(form.maxAdvisorGroups),
      },
      similarity: {
        potentialThreshold: Number(form.potentialThresholdPercent) / 100,
        highThreshold: Number(form.highThresholdPercent) / 100,
      },
    })).data.data,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['department-rules', departmentId] }),
  })

  return (
    <div className="page-content">
      <div className="page-header">
        <div>
          <h1 className="page-title">Department rules & similarity thresholds</h1>
          <p className="page-subtitle">
            Configure eligibility rules, project group limits, advisor workload caps, and Low / Potential / High similarity cutoffs.
          </p>
        </div>
      </div>

      <DepartmentSelector departments={departments} departmentId={departmentId} onChange={setDepartmentId} />
      {!departmentId && <p className="muted-copy">Select one of your assigned departments to continue.</p>}
      <DepartmentPageAlerts errors={[rulesQuery.error]} />

      {enabled && (
        <form className="academic-card rules-form" onSubmit={(e) => { e.preventDefault(); saveMutation.mutate() }}>
          <h2 className="section-title">Eligibility policy</h2>
          <div className="form-grid">
            <label className="form-field">
              <span className="form-label">Minimum GPA</span>
              <input className="form-input" type="number" min={0} max={4} step={0.01}
                value={form.minimumGpa} onChange={(e) => setForm({ ...form, minimumGpa: e.target.value })} />
            </label>
            <label className="form-field">
              <span className="form-label">Maximum GPA</span>
              <input className="form-input" type="number" min={0} max={4} step={0.01}
                value={form.maximumGpa} onChange={(e) => setForm({ ...form, maximumGpa: e.target.value })} />
            </label>
            <label className="form-field">
              <span className="form-label">Minimum year level</span>
              <input className="form-input" type="number" min={1} max={10}
                value={form.minimumYearLevel} onChange={(e) => setForm({ ...form, minimumYearLevel: e.target.value })} />
            </label>
          </div>

          <h2 className="section-title">Grouping & advisor workload limits</h2>
          <div className="form-grid">
            <label className="form-field">
              <span className="form-label">Minimum group size</span>
              <input className="form-input" type="number" min={1} max={100}
                value={form.minimumGroupSize} onChange={(e) => setForm({ ...form, minimumGroupSize: e.target.value })} />
            </label>
            <label className="form-field">
              <span className="form-label">Maximum group size</span>
              <input className="form-input" type="number" min={1} max={100}
                value={form.maximumGroupSize} onChange={(e) => setForm({ ...form, maximumGroupSize: e.target.value })} />
            </label>
            <label className="form-field">
              <span className="form-label">Max active groups per advisor</span>
              <input className="form-input" type="number" min={1} max={50}
                value={form.maxAdvisorGroups} onChange={(e) => setForm({ ...form, maxAdvisorGroups: e.target.value })} />
            </label>
          </div>
          <label className="checkbox-inline">
            <input type="checkbox" checked={form.allowIndividualProjects}
              onChange={(e) => setForm({ ...form, allowIndividualProjects: e.target.checked })} />
            Allow individual graduation projects
          </label>

          <h2 className="section-title">Proposal similarity thresholds (%)</h2>
          <p className="muted-copy">
            Scores below Potential are classified as Low; scores between Potential and High are Potential; scores at or above High are High (auto-rejected).
          </p>
          <div className="form-grid">
            <label className="form-field">
              <span className="form-label">Potential similarity threshold (%)</span>
              <input className="form-input" type="number" min={5} max={95} required
                value={form.potentialThresholdPercent}
                onChange={(e) => setForm({ ...form, potentialThresholdPercent: e.target.value })} />
            </label>
            <label className="form-field">
              <span className="form-label">High similarity threshold (%)</span>
              <input className="form-input" type="number" min={10} max={99} required
                value={form.highThresholdPercent}
                onChange={(e) => setForm({ ...form, highThresholdPercent: e.target.value })} />
            </label>
          </div>

          <button className="btn-primary" disabled={saveMutation.isPending}>
            <Save size={16} /> {saveMutation.isPending ? 'Saving rules…' : 'Save department rules'}
          </button>
        </form>
      )}
    </div>
  )
}
