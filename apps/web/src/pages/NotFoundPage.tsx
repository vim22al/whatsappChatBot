import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { usePageTitle } from '@/lib/hooks';

export function NotFoundPage() {
  usePageTitle('Not found');
  return (
    <div className="py-16 text-center">
      <p className="text-lg font-semibold">Page not found</p>
      <p className="mt-1 text-sm text-muted-foreground">The link may be old, or you may not have access to it.</p>
      <Button asChild variant="outline" className="mt-4">
        <Link to="/">Go to the dashboard</Link>
      </Button>
    </div>
  );
}
