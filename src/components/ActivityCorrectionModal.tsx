import React, { useState } from 'react';
import { History, X } from 'lucide-react';
import {
  formatDateTimeInTimezone,
  fromLocalDateTimeInput,
  toLocalDateTimeInput,
} from '../lib/activityEngine.ts';
import { useOS } from '../lib/store.tsx';
import type { ActivityRecord } from '../types/os.ts';
import { inputClass, labelClass, primaryBtnClass, secondaryBtnClass } from './ModulePrimitives.tsx';

export function ActivityCorrectionModal({
  record,
  onClose,
}: {
  record: ActivityRecord;
  onClose: () => void;
}) {
  const { data, correctActivitySession } = useOS();
  const tz = data.activityPreferences.timezone;

  const [title, setTitle] = useState(record.title);
  const [startVal, setStartVal] = useState(() => toLocalDateTimeInput(record.startedAt, tz));
  const [endVal, setEndVal] = useState(() =>
    record.endedAt ? toLocalDateTimeInput(record.endedAt, tz) : toLocalDateTimeInput(new Date().toISOString(), tz)
  );
  const [quality, setQuality] = useState(record.qualityRating ? String(record.qualityRating) : '');
  const [notes, setNotes] = useState(record.notes);
  const [reason, setReason] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const revisions = data.activityRevisions.filter((r) => r.activityId === record.id);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const startIso = fromLocalDateTimeInput(startVal, tz);
    const endIso = fromLocalDateTimeInput(endVal, tz);
    if (!startIso || !endIso || Date.parse(endIso) < Date.parse(startIso)) {
      setErrorMsg('End timestamp must be after start timestamp.');
      return;
    }
    if (!reason.trim()) {
      setErrorMsg('Provide a brief reason so the revision history stays auditable.');
      return;
    }
    correctActivitySession(
      record.id,
      {
        title: title.trim() || record.title,
        startedAt: startIso,
        endedAt: endIso,
        qualityRating: quality ? Math.min(5, Math.max(1, Number(quality))) : null,
        notes: notes.trim(),
        status: 'corrected',
      },
      reason.trim()
    );
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Correct Activity Record"
        className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1525] shadow-xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Correct Activity Record
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Original timestamps are preserved and every edit creates an audit revision.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close correction modal"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 overflow-y-auto space-y-3">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-3 text-xs text-slate-600 dark:text-slate-400 space-y-1">
            <div className="font-medium text-slate-800 dark:text-slate-200">
              Original Capture (Preserved · v{record.version})
            </div>
            <div className="font-mono tabular-nums">
              Start: {formatDateTimeInTimezone(record.originalStartedAt, tz)} · End:{' '}
              {formatDateTimeInTimezone(record.originalEndedAt, tz)}
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              {errorMsg}
            </div>
          )}

          <div>
            <label className={labelClass} htmlFor="corr-title">Title</label>
            <input id="corr-title" value={title} onChange={(e) => setTitle(e.target.value)} className={inputClass} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelClass} htmlFor="corr-start">Corrected start</label>
              <input id="corr-start" type="datetime-local" value={startVal} onChange={(e) => setStartVal(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className={labelClass} htmlFor="corr-end">Corrected end</label>
              <input id="corr-end" type="datetime-local" value={endVal} onChange={(e) => setEndVal(e.target.value)} className={inputClass} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass} htmlFor="corr-qual">Quality (1–5)</label>
              <input id="corr-qual" type="number" min={1} max={5} value={quality} onChange={(e) => setQuality(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className={labelClass} htmlFor="corr-reason">Reason for edit *</label>
              <input id="corr-reason" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Forgot to stop timer" className={inputClass} />
            </div>
          </div>

          <div>
            <label className={labelClass} htmlFor="corr-notes">Notes</label>
            <textarea id="corr-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className={inputClass} />
          </div>

          {revisions.length > 0 && (
            <div className="pt-2 space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                <History className="w-3.5 h-3.5" />
                <span>Revision history ({revisions.length})</span>
              </div>
              <ul className="max-h-28 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800 px-3 text-xs">
                {revisions.map((rev) => (
                  <li key={rev.id} className="py-2 text-slate-600 dark:text-slate-400">
                    <span className="font-medium text-slate-800 dark:text-slate-200">{rev.reason}</span> ·{' '}
                    <span className="font-mono tabular-nums">
                      {formatDateTimeInTimezone(rev.createdAt, tz)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex gap-2 pt-2">
            <button type="submit" className={`${primaryBtnClass} flex-1`}>
              Save Correction
            </button>
            <button type="button" onClick={onClose} className={secondaryBtnClass}>
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
