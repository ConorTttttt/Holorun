import { AlertTriangle } from 'lucide-react';

/** Privacy rule 5: deletion cannot erase copies other peers already received. */
export function DeletionRetentionNotice({ className = '' }: { className?: string }) {
  return (
    <p
      data-testid="delete-retention-warning"
      role="note"
      className={`flex items-start gap-1.5 text-[11px] leading-snug text-amber-700 dark:text-amber-300 ${className}`}
    >
      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" aria-hidden="true" />
      <span>
        Deleting withdraws it from feeds but cannot erase copies other peers already received.
      </span>
    </p>
  );
}
