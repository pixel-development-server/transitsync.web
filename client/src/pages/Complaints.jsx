import { useEffect, useState } from 'react';

import { Icon } from '../components/Icon.jsx';
import { Badge, EmptyState, ErrorState, PageHeader, Panel, Spinner, StatusBadge } from '../components/ui.jsx';
import { FilterBar, FormError, FormGrid, Input, Select, Textarea } from '../components/form.jsx';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useApi, useDebounced } from '../lib/hooks.js';
import { useToast } from '../lib/toast.jsx';
import { useRealtime } from '../lib/stream-context.jsx';
import { formatDateTime, titleCase } from '../lib/format.js';

const STATUS_OPTIONS = [
  { value: 'all', label: 'All statuses' },
  { value: 'OPEN', label: 'Open' },
  { value: 'IN_PROGRESS', label: 'In progress' },
  { value: 'RESOLVED', label: 'Resolved' },
  { value: 'CLOSED', label: 'Closed' },
];

const CATEGORY_LABELS = {
  BUS_DELAY: 'Bus delay',
  OVERCROWDING: 'Overcrowding',
  RUDE_BEHAVIOR: 'Rude behavior',
  CARD_SCAN_ISSUE: 'Card scan issue',
  ROUTE_STOP_ISSUE: 'Route / stop issue',
  SAFETY: 'Safety',
  GENERAL_FEEDBACK: 'General feedback',
  OTHER: 'Other',
};

function statusTone(status) {
  if (status === 'OPEN') return 'warn';
  if (status === 'IN_PROGRESS') return 'info';
  if (status === 'RESOLVED') return 'good';
  return 'neutral';
}

export default function Complaints() {
  const { can } = useAuth();
  const toast = useToast();
  const { subscribe, unsubscribe } = useRealtime() || {};
  const [status, setStatus] = useState('all');
  const [anonymous, setAnonymous] = useState('all');
  const [search, setSearch] = useState('');
  const q = useDebounced(search, 300);
  const [selected, setSelected] = useState(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState(null);
  const [draft, setDraft] = useState({ status: 'OPEN', adminResponse: '', resolutionNotes: '' });

  const params = { status, anonymous, search: q || undefined, limit: 100 };
  const { data, error, loading, reload } = useApi('/complaints', { params, enabled: can('complaints:read') });
  const tickets = data?.tickets ?? [];

  useEffect(() => {
    if (!subscribe) return undefined;
    const handler = () => reload({ silent: true });
    subscribe('complaint_updated', handler);
    return () => unsubscribe?.('complaint_updated', handler);
  }, [subscribe, unsubscribe, reload]);

  function openTicket(t) {
    setSelected(t);
    setFormError(null);
    setDraft({ status: t.status, adminResponse: t.adminResponse || '', resolutionNotes: t.resolutionNotes || '' });
  }

  async function save() {
    if (!selected) return;
    setSaving(true); setFormError(null);
    try {
      await api.patch(`/complaints/${selected.id}`, draft);
      toast.success('Complaint updated.');
      await reload({ silent: true });
      setSelected(null);
    } catch (err) {
      setFormError(err.message || 'Failed to update complaint.');
    } finally { setSaving(false); }
  }

  const counts = {
    total: tickets.length,
    open: tickets.filter((t) => t.status === 'OPEN').length,
    inProgress: tickets.filter((t) => t.status === 'IN_PROGRESS').length,
    anonymous: tickets.filter((t) => t.isAnonymous).length,
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Student Complaints"
        subtitle="College-scoped issue tickets submitted by students. Anonymous tickets never expose student identity."
        icon="alert"
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Tickets</div>
          <div className="mt-2 text-2xl font-semibold text-slate-900">{counts.total}</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Open</div>
          <div className="mt-2 text-2xl font-semibold text-amber-600">{counts.open}</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">In progress</div>
          <div className="mt-2 text-2xl font-semibold text-sky-600">{counts.inProgress}</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Anonymous</div>
          <div className="mt-2 text-2xl font-semibold text-slate-900">{counts.anonymous}</div>
        </div>
      </div>

      <Panel title="Complaints / Reports" subtitle="Only tickets for your own college are shown." icon="chat">
        <FilterBar className="mb-4">
          <Input label="Search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Subject, student, bus, route..." />
          <Select label="Status" value={status} onChange={(e) => setStatus(e.target.value)} options={STATUS_OPTIONS} />
          <Select label="Identity" value={anonymous} onChange={(e) => setAnonymous(e.target.value)} options={[{value:'all',label:'All'},{value:'false',label:'Identified'},{value:'true',label:'Anonymous'}]} />
        </FilterBar>

        {error ? <ErrorState error={error} onRetry={() => reload()} /> : null}
        {loading && !data ? <div className="flex items-center gap-2 text-sm text-slate-500"><Spinner className="h-4 w-4" />Loading complaints...</div> : null}

        {!loading && tickets.length === 0 ? (
          <EmptyState icon="chat" title="No complaints found" message="Student issue tickets for this college will appear here." />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full min-w-[980px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <th className="px-3 py-3 pr-3">Ticket</th>
                  <th className="px-3 py-3 pr-3">Category</th>
                  <th className="px-3 py-3 pr-3">Submitted by</th>
                  <th className="px-3 py-3 pr-3">Route/Bus</th>
                  <th className="px-3 py-3 pr-3">Status</th>
                  <th className="px-3 py-3 pr-3">Created</th>
                  <th className="px-3 py-3">Action</th>
                </tr>
              </thead>
              <tbody>
                {tickets.map((t) => (
                  <tr key={t.id} className="border-b border-slate-100 align-top last:border-b-0 hover:bg-slate-50/70">
                    <td className="px-3 py-3 pr-3">
                      <div className="font-medium text-slate-900">#{t.id} {t.subject}</div>
                      <div className="mt-1 line-clamp-2 max-w-md text-xs text-slate-500">{t.description}</div>
                    </td>
                    <td className="px-3 py-3 pr-3 text-slate-700">{CATEGORY_LABELS[t.category] || t.category}</td>
                    <td className="px-3 py-3 pr-3">
                      {t.isAnonymous ? <Badge tone="neutral">Anonymous</Badge> : <span className="text-slate-800">{t.studentName || 'Student'}</span>}
                      {!t.isAnonymous && t.studentEmail ? <div className="text-xs text-slate-500">{t.studentEmail}</div> : null}
                    </td>
                    <td className="px-3 py-3 pr-3 text-xs text-slate-600">
                      <span>{t.routeCode || '?'}</span>
                      {t.busCode ? <span className="text-slate-400"> ? </span> : null}
                      {t.busCode ? <span>{t.busCode}</span> : null}
                    </td>
                    <td className="px-3 py-3 pr-3"><StatusBadge status={t.status} tone={statusTone(t.status)} /></td>
                    <td className="px-3 py-3 pr-3 text-xs text-slate-500">{formatDateTime(t.createdAt)}</td>
                    <td className="px-3 py-3">
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => openTicket(t)} disabled={!can('complaints:resolve')}>
                        {can('complaints:resolve') ? 'Review' : 'View'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {selected ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Student complaint</p>
                <h3 className="mt-1 text-lg font-semibold text-slate-900">Complaint #{selected.id}</h3>
                <p className="mt-1 text-sm text-slate-600">{selected.subject}</p>
              </div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelected(null)}>Close</button>
            </div>

            <div className="mt-4 space-y-4 text-sm">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="flex flex-wrap gap-2">
                  {selected.isAnonymous ? <Badge tone="neutral">Anonymous</Badge> : <Badge tone="info">Identified</Badge>}
                  <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700">
                    {CATEGORY_LABELS[selected.category] || selected.category}
                  </span>
                  <StatusBadge status={selected.status} tone={statusTone(selected.status)} />
                </div>
                <p className="mt-3 whitespace-pre-wrap text-slate-700">{selected.description}</p>
                <div className="mt-3 text-xs text-slate-500">
                  Submitted: {formatDateTime(selected.createdAt)}
                  {selected.routeCode ? <span> ? Route {selected.routeCode}</span> : null}
                  {selected.busCode ? <span> ? Bus {selected.busCode}</span> : null}
                </div>
                {!selected.isAnonymous ? (
                  <div className="mt-2 text-xs text-slate-600">
                    Student: {selected.studentName || '?'}{selected.studentEmail ? ` (${selected.studentEmail})` : ''}
                  </div>
                ) : (
                  <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    Student identity is hidden because this ticket was submitted anonymously.
                  </div>
                )}
              </div>

              {formError ? <FormError message={formError} /> : null}

              <FormGrid>
                <Select
                  label="Status"
                  value={draft.status}
                  onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}
                  options={STATUS_OPTIONS.filter((o) => o.value !== 'all')}
                />
              </FormGrid>

              <Textarea
                label="Admin response (visible to student)"
                value={draft.adminResponse}
                onChange={(e) => setDraft((d) => ({ ...d, adminResponse: e.target.value }))}
                rows={4}
                placeholder="Write a response the student can see..."
              />
              <Textarea
                label="Resolution notes"
                value={draft.resolutionNotes}
                onChange={(e) => setDraft((d) => ({ ...d, resolutionNotes: e.target.value }))}
                rows={3}
                placeholder="Internal/operational notes about how this was resolved..."
              />
            </div>

            <div className="mt-5 flex justify-end gap-2 border-t border-slate-200 pt-4">
              <button type="button" className="btn btn-secondary" onClick={() => setSelected(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" onClick={save} disabled={saving || !can('complaints:resolve')}>
                {saving ? 'Saving...' : 'Save update'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
