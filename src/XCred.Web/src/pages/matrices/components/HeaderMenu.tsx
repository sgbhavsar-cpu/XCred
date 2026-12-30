import { useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreVertical } from 'lucide-react';

export interface MenuItem { label: string; onClick: () => void; danger?: boolean }

/** The "⋮" menu on a matrix row, column or group header. Portaled so the table's scroll box cannot clip it. */
export default function HeaderMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);

  const open = (e: React.MouseEvent<HTMLButtonElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const height = items.length * 34 + 8;
    setAt({
      top: box.bottom + height > window.innerHeight ? Math.max(8, box.top - height) : box.bottom + 2,
      left: Math.min(box.left, window.innerWidth - 190),
    });
  };

  return (
    <>
      <button type="button" onClick={open} aria-label={`Options for ${label}`}
        className="p-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200 shrink-0">
        <MoreVertical className="w-3.5 h-3.5" />
      </button>
      {at && createPortal(
        <div className="fixed inset-0 z-50" onClick={() => setAt(null)}>
          <div role="menu" style={at} className="absolute w-44 bg-white border border-slate-200 rounded-lg shadow-lg py-1">
            {items.map(item => (
              <button key={item.label} role="menuitem" type="button" onClick={item.onClick}
                className={`block w-full text-left px-3 py-1.5 text-sm hover:bg-slate-50 ${item.danger ? 'text-red-600' : 'text-slate-700'}`}>
                {item.label}
              </button>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
