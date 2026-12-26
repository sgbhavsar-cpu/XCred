import { cn } from '@/lib/utils';

export function Card({ title, action, children, className, testId }: {
  title?: string; action?: React.ReactNode; children: React.ReactNode; className?: string; testId?: string;
}) {
  return (
    <section data-testid={testId} className={cn('bg-white rounded-xl border border-slate-200 p-4 sm:p-5 min-w-0', className)}>
      {title && (
        <div className="flex items-center justify-between gap-3 mb-3">
          <h2 className="font-semibold text-slate-800 text-sm">{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export const Empty = ({ children }: { children: React.ReactNode }) => <p className="text-sm text-slate-500 py-2">{children}</p>;

export const Spinner = () => (
  <div className="flex justify-center py-16"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600" /></div>
);
