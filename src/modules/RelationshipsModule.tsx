import React, { useState } from 'react';
import { Check, Plus, Trash2 } from 'lucide-react';
import { todayISO } from '../lib/calculations.ts';
import { useOS, type RelationshipContact } from '../lib/store.tsx';
import {
  dangerBtnClass,
  EmptyState,
  inputClass,
  labelClass,
  PageHeader,
  Panel,
  primaryBtnClass,
  secondaryBtnClass,
} from '../components/ModulePrimitives.tsx';

export function RelationshipsModule() {
  const { data, upsertItem, deleteItem } = useOS();
  const [name, setName] = useState('');
  const [circle, setCircle] = useState<RelationshipContact['circle']>('friend');
  const [cadenceDays, setCadenceDays] = useState('30');
  const [contactHint, setContactHint] = useState('');
  const [notes, setNotes] = useState('');

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    upsertItem('relationships', {
      name: name.trim(),
      circle: circle || 'friend',
      cadenceDays: Math.max(1, Number(cadenceDays) || 30),
      lastContactedOn: todayISO(),
      contactHint: contactHint.trim(),
      notes: notes.trim(),
    });
    setName('');
    setContactHint('');
    setNotes('');
  };

  return (
    <div>
      <PageHeader
        title="Relationships"
        description="Stay connected with mentors, family, friends, and collaborators on an intentional cadence."
      />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Panel title="Add Contact">
          <form onSubmit={handleAdd} className="space-y-3">
            <div>
              <label className={labelClass} htmlFor="rel-name">Name</label>
              <input id="rel-name" required value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="rel-circle">Circle</label>
                <select id="rel-circle" value={circle} onChange={(e) => setCircle(e.target.value as RelationshipContact['circle'])} className={inputClass}>
                  <option value="family">Family</option>
                  <option value="mentor">Mentor</option>
                  <option value="friend">Friend</option>
                  <option value="academic">Academic</option>
                  <option value="professional">Professional</option>
                  <option value="community">Community</option>
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="rel-cadence">Cadence (days)</label>
                <input id="rel-cadence" type="number" min={1} max={365} value={cadenceDays} onChange={(e) => setCadenceDays(e.target.value)} className={inputClass} />
              </div>
            </div>
            <div>
              <label className={labelClass} htmlFor="rel-hint">Preferred channel</label>
              <input id="rel-hint" value={contactHint} onChange={(e) => setContactHint(e.target.value)} placeholder="Call, email, office hours" className={inputClass} />
            </div>
            <div>
              <label className={labelClass} htmlFor="rel-notes">Notes</label>
              <textarea id="rel-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className={inputClass} />
            </div>
            <button type="submit" className={`${primaryBtnClass} w-full`}>
              <Plus className="w-4 h-4" />
              <span>Save Contact</span>
            </button>
          </form>
        </Panel>

        <div className="lg:col-span-2">
          <Panel title="Contacts & Check-in Cadence">
            {data.relationships.length === 0 ? (
              <EmptyState title="No contacts added" description="Add mentors, family, and peers to track check-in cadence reminders." />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.relationships.map((person) => {
                  const daysSince = person.lastContactedOn
                    ? Math.floor((Date.now() - new Date(`${person.lastContactedOn}T00:00:00`).getTime()) / 86400000)
                    : null;
                  const due = daysSince !== null && daysSince >= person.cadenceDays;
                  return (
                    <li key={person.id} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{person.name}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 capitalize tabular-nums">
                          {person.circle} · Every {person.cadenceDays}d
                          {person.lastContactedOn ? ` · Last ${person.lastContactedOn}` : ''}
                          {due ? ' · Check-in due' : ''}
                        </div>
                        {person.notes && <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{person.notes}</p>}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => upsertItem('relationships', { ...person, lastContactedOn: todayISO() })}
                          className={secondaryBtnClass}
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Checked In</span>
                        </button>
                        <button type="button" onClick={() => deleteItem('relationships', person.id, person.name)} className={dangerBtnClass}>
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
