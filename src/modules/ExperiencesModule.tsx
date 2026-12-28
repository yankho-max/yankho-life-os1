import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { todayISO } from '../lib/calculations.ts';
import { useOS, type ExperienceItem } from '../lib/store.tsx';
import {
  dangerBtnClass,
  EmptyState,
  inputClass,
  labelClass,
  PageHeader,
  Panel,
  primaryBtnClass,
} from '../components/ModulePrimitives.tsx';

export function ExperiencesModule() {
  const { data, upsertItem, deleteItem } = useOS();
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<ExperienceItem['category']>('milestone');
  const [occurredOn, setOccurredOn] = useState(todayISO());
  const [location, setLocation] = useState('');
  const [rating, setRating] = useState('5');
  const [notes, setNotes] = useState('');

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    upsertItem('experiences', {
      title: title.trim(),
      category,
      occurredOn,
      location: location.trim(),
      rating: Math.min(5, Math.max(1, Number(rating) || 5)),
      notes: notes.trim(),
    });
    setTitle('');
    setLocation('');
    setNotes('');
  };

  const sorted = [...data.experiences].sort((a, b) => b.occurredOn.localeCompare(a.occurredOn));

  return (
    <div>
      <PageHeader
        title="Experiences"
        description="Record meaningful milestones, trips, events, and reflections."
      />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Panel title="Log Experience">
          <form onSubmit={handleAdd} className="space-y-3">
            <div>
              <label className={labelClass} htmlFor="exp-title">Title</label>
              <input id="exp-title" required value={title} onChange={(e) => setTitle(e.target.value)} className={inputClass} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="exp-cat">Category</label>
                <select id="exp-cat" value={category} onChange={(e) => setCategory(e.target.value as ExperienceItem['category'])} className={inputClass}>
                  <option value="milestone">Milestone</option>
                  <option value="travel">Travel</option>
                  <option value="event">Event</option>
                  <option value="reflection">Reflection</option>
                  <option value="creative">Creative</option>
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="exp-date">Date</label>
                <input id="exp-date" type="date" value={occurredOn} onChange={(e) => setOccurredOn(e.target.value)} className={inputClass} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="exp-loc">Location</label>
                <input id="exp-loc" value={location} onChange={(e) => setLocation(e.target.value)} className={inputClass} />
              </div>
              <div>
                <label className={labelClass} htmlFor="exp-rating">Rating (1–5)</label>
                <input id="exp-rating" type="number" min={1} max={5} value={rating} onChange={(e) => setRating(e.target.value)} className={inputClass} />
              </div>
            </div>
            <div>
              <label className={labelClass} htmlFor="exp-notes">Reflection</label>
              <textarea id="exp-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} className={inputClass} />
            </div>
            <button type="submit" className={`${primaryBtnClass} w-full`}>
              <Plus className="w-4 h-4" />
              <span>Record Experience</span>
            </button>
          </form>
        </Panel>

        <div className="lg:col-span-2">
          <Panel title="Timeline">
            {sorted.length === 0 ? (
              <EmptyState title="No experiences logged" description="Capture meaningful moments, trips, and life milestones." />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {sorted.map((item) => (
                  <li key={item.id} className="py-4 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">{item.title}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 capitalize tabular-nums">
                        {item.occurredOn} · {item.category}
                        {item.location ? ` · ${item.location}` : ''}
                        {item.rating ? ` · ${item.rating}/5` : ''}
                      </div>
                      {item.notes && <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">{item.notes}</p>}
                    </div>
                    <button type="button" onClick={() => deleteItem('experiences', item.id, item.title)} className={dangerBtnClass}>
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
