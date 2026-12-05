import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function FullPageLoader({ error, onRetry }: { error?: string; onRetry?: () => void }) {
  return (
    <div className="flex min-h-dvh items-center justify-center p-6">
      {error ? (
        <div className="max-w-sm space-y-3 text-center">
          <p className="font-medium">Could not load the dashboard</p>
          <p className="text-sm text-muted-foreground">{error}</p>
          {onRetry && (
            <Button variant="outline" onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      ) : (
        <Loader2Icon className="size-6 animate-spin text-muted-foreground" aria-label="Loading" />
      )}
    </div>
  );
}
