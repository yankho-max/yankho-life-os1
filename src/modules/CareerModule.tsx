import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useOS, type CareerItem } from '../lib/store.tsx';
import {
  dangerBtnClass,
  EmptyState,
  inputClass,
  labelClass,
  PageHeader,
  Panel,
  primaryBtnClass,
} from '../components/ModulePrimitives.tsx';

export function CareerModule() {
  const { data, upsertItem, deleteItem } = useOS();
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<CareerItem['kind']>('opportunity');
  const [organization, setOrganization] = useState('');
  const [status, setStatus] = useState<CareerItem['status']>('tracking');
  const [targetDate, setTargetDate] = useState('');
  const [notes, setNotes] = useState('');

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    upsertItem('careerItems', {
      title: title.trim(),
      kind,
      organization: organization.trim(),
      status,
      targetDate: targetDate || null,
      notes: notes.trim(),
    });
    setTitle('');
    setOrganization('');
    setTargetDate('');
    setNotes('');
  };

  return (
    <div>
      <PageHeader
        title="Career"
        description="Track job opportunities, interviews, technical skills, and professional milestones."
      />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Panel title="Add Career Item">
          <form onSubmit={handleAdd} className="space-y-3">
            <div>
              <label className={labelClass} htmlFor="car-title">Title</label>
              <input id="car-title" required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Role, skill, or milestone" className={inputClass} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="car-kind">Type</label>
                <select id="car-kind" value={kind} onChange={(e) => setKind(e.target.value as CareerItem['kind'])} className={inputClass}>
                  <option value="opportunity">Opportunity</option>
                  <option value="skill">Skill</option>
                  <option value="interview">Interview</option>
                  <option value="milestone">Milestone</option>
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="car-status">Status</label>
                <select id="car-status" value={status} onChange={(e) => setStatus(e.target.value as CareerItem['status'])} className={inputClass}>
                  <option value="tracking">Tracking</option>
                  <option value="applied">Applied</option>
                  <option value="interviewing">Interviewing</option>
                  <option value="offer">Offer</option>
                  <option value="completed">Completed</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="car-org">Organization</label>
                <input id="car-org" value={organization} onChange={(e) => setOrganization(e.target.value)} className={inputClass} />
              </div>
              <div>
                <label className={labelClass} htmlFor="car-date">Target date</label>
                <input id="car-date" type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} className={inputClass} />
              </div>
            </div>
            <div>
              <label className={labelClass} htmlFor="car-notes">Notes</label>
              <textarea id="car-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className={inputClass} />
            </div>
            <button type="submit" className={`${primaryBtnClass} w-full`}>
              <Plus className="w-4 h-4" />
              <span>Save Item</span>
            </button>
          </form>
        </Panel>

        <div className="lg:col-span-2">
          <Panel title="Pipeline & Skills">
            {data.careerItems.length === 0 ? (
              <EmptyState title="No career entries yet" description="Log applications, interviews, or skills to track your professional growth." />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.careerItems.map((item) => (
                  <li key={item.id} className="py-3.5 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{item.title}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 capitalize tabular-nums">
                        {item.kind} · {item.status}
                        {item.organization ? ` · ${item.organization}` : ''}
                        {item.targetDate ? ` · ${item.targetDate}` : ''}
                      </div>
                      {item.notes && <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{item.notes}</p>}
                    </div>
                    <button type="button" onClick={() => deleteItem('careerItems', item.id, item.title)} className={dangerBtnClass}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
