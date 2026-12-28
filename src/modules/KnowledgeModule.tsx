import React, { useState } from 'react';
import { ExternalLink, Plus, Search, Trash2 } from 'lucide-react';
import { useOS, type KnowledgeNote } from '../lib/store.tsx';
import {
  dangerBtnClass,
  EmptyState,
  inputClass,
  labelClass,
  PageHeader,
  Panel,
  primaryBtnClass,
} from '../components/ModulePrimitives.tsx';

function safeExternalUrl(raw: string): string | null {
  if (!raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function KnowledgeModule() {
  const { data, upsertItem, deleteItem } = useOS();
  const [query, setQuery] = useState('');
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<KnowledgeNote['kind']>('note');
  const [tags, setTags] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [content, setContent] = useState('');

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    upsertItem('knowledgeNotes', {
      title: title.trim(),
      kind,
      tags: tags.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean),
      sourceUrl: safeExternalUrl(sourceUrl) ?? '',
      content: content.trim(),
    });
    setTitle('');
    setTags('');
    setSourceUrl('');
    setContent('');
  };

  const q = query.trim().toLowerCase();
  const filtered = data.knowledgeNotes.filter((n) => {
    if (!q) return true;
    return (
      n.title.toLowerCase().includes(q) ||
      n.content.toLowerCase().includes(q) ||
      n.tags.some((t) => t.includes(q))
    );
  });

  return (
    <div>
      <PageHeader
        title="Knowledge"
        description="Store study notes, books, articles, and reference bookmarks with searchable tags."
      />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Panel title="Add Note / Resource">
          <form onSubmit={handleAdd} className="space-y-3">
            <div>
              <label className={labelClass} htmlFor="kn-title">Title</label>
              <input id="kn-title" required value={title} onChange={(e) => setTitle(e.target.value)} className={inputClass} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="kn-kind">Kind</label>
                <select id="kn-kind" value={kind} onChange={(e) => setKind(e.target.value as KnowledgeNote['kind'])} className={inputClass}>
                  <option value="note">Note</option>
                  <option value="book">Book</option>
                  <option value="article">Article</option>
                  <option value="course">Course</option>
                  <option value="reference">Reference</option>
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="kn-tags">Tags (comma separated)</label>
                <input id="kn-tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="sql, systems" className={inputClass} />
              </div>
            </div>
            <div>
              <label className={labelClass} htmlFor="kn-url">Source URL (http/https)</label>
              <input id="kn-url" type="url" value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://..." className={inputClass} />
            </div>
            <div>
              <label className={labelClass} htmlFor="kn-content">Summary / Content</label>
              <textarea id="kn-content" rows={4} value={content} onChange={(e) => setContent(e.target.value)} className={inputClass} />
            </div>
            <button type="submit" className={`${primaryBtnClass} w-full`}>
              <Plus className="w-4 h-4" />
              <span>Save Note</span>
            </button>
          </form>
        </Panel>

        <div className="lg:col-span-2">
          <Panel
            title="Library"
            action={
              <div className="relative w-48 sm:w-64">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search notes or tags..."
                  className={`${inputClass} pl-8 min-h-[36px] text-xs`}
                  aria-label="Search knowledge library"
                />
              </div>
            }
          >
            {filtered.length === 0 ? (
              <EmptyState title="No matching knowledge entries" description="Add notes, books, or reference links to build your searchable library." />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {filtered.map((note) => {
                  const href = safeExternalUrl(note.sourceUrl);
                  return (
                    <li key={note.id} className="py-4">
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{note.title}</h3>
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 capitalize">
                            {note.kind}
                            {note.tags.length > 0 ? ` · ${note.tags.join(', ')}` : ''}
                          </p>
                          {note.content && <p className="mt-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">{note.content}</p>}
                          {href && (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-2 inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline"
                            >
                              <span>Open source</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        <button type="button" onClick={() => deleteItem('knowledgeNotes', note.id, note.title)} className={dangerBtnClass}>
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
