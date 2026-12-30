import { useState } from 'react';

export interface TextField {
  label: string;
  initial?: string;
  multiline?: boolean;
  placeholder?: string;
}

export interface TextDialogSpec {
  title: string;
  fields: TextField[];
  submitLabel: string;
  /** Return a message to keep the dialog open and show it. */
  onSubmit: (values: string[]) => string | void;
}

/** A small form dialog for the matrix's names: one or two text boxes and a submit button. */
export default function TextDialog({ spec, onClose }: { spec: TextDialogSpec; onClose: () => void }) {
  const [values, setValues] = useState(spec.fields.map(f => f.initial ?? ''));
  const [error, setError] = useState('');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (values.some(v => !v.trim())) { setError('Please fill in every box.'); return; }
    const problem = spec.onSubmit(values.map(v => v.trim()));
    if (problem) setError(problem); else onClose();
  };

  const input = 'w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500';

  return (
    <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <form role="dialog" aria-label={spec.title} onSubmit={submit} onClick={e => e.stopPropagation()}
        onKeyDown={e => { if (e.key === 'Escape') onClose(); }}
        className="bg-white rounded-xl shadow-xl max-w-sm w-full p-5 space-y-4">
        <h3 className="text-sm font-semibold text-slate-800">{spec.title}</h3>
        {spec.fields.map((field, i) => {
          const props = {
            value: values[i], placeholder: field.placeholder, className: input, autoFocus: i === 0,
            onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
              setValues(prev => prev.map((v, j) => j === i ? e.target.value : v)),
          };
          return (
            <label key={field.label} className="block text-sm font-medium text-slate-700 space-y-1">
              <span>{field.label}</span>
              {field.multiline ? <textarea rows={4} {...props} /> : <input {...props} />}
            </label>
          );
        })}
        {error && <p className="text-xs text-red-600">{error}</p>}
        <div className="flex gap-2">
          <button type="button" onClick={onClose}
            className="flex-1 py-2 border border-slate-200 rounded-lg text-sm text-slate-600 hover:bg-slate-50">Cancel</button>
          <button type="submit"
            className="flex-1 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700">{spec.submitLabel}</button>
        </div>
      </form>
    </div>
  );
}
