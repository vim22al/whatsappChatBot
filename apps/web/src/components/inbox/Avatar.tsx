import { initials } from '@/lib/format';
import { cn } from '@/lib/utils';

export function Avatar({ contact, className }: { contact: { name: string | null; phone: string | null }; className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-accent-foreground',
        className,
      )}
    >
      {initials(contact)}
    </div>
  );
}
