import { cn } from '@/lib/utils';

const TONES = {
  success: 'bg-success/12 text-[oklch(0.42_0.1_155)] ring-success/30',
  warning: 'bg-warning/15 text-[oklch(0.45_0.1_65)] ring-warning/40',
  danger: 'bg-destructive/10 text-destructive ring-destructive/25',
  muted: 'bg-muted text-muted-foreground ring-border',
  info: 'bg-accent text-accent-foreground ring-primary/20',
} as const;

export function StatusBadge({ tone, children }: { tone: keyof typeof TONES; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset',
        TONES[tone],
      )}
    >
      {children}
    </span>
  );
}
