import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { MenuItem } from '@/lib/types';
import { cn } from '@/lib/utils';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

/** Menu items in the order they appear in the welcome menu. The number is what the customer types. */
export function MenuItemsEditor({
  items,
  onChange,
  errorFor,
}: {
  items: MenuItem[];
  onChange: (items: MenuItem[]) => void;
  errorFor: (path: string) => string | undefined;
}) {
  const used = new Set(items.map((i) => i.key));
  const duplicates = new Set(items.map((i) => i.key).filter((k, idx, all) => all.indexOf(k) !== idx));

  function update(index: number, patch: Partial<MenuItem>) {
    onChange(items.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }
  function move(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
  }
  function remove(index: number) {
    onChange(items.filter((_, i) => i !== index));
  }
  function add() {
    const key = KEYS.find((k) => !used.has(k));
    if (!key) return;
    onChange([...items, { key, title: '', reply: '' }]);
    // Focus the new item's title once it renders
    requestAnimationFrame(() => document.getElementById(`menu-${items.length}-title`)?.focus());
  }

  return (
    <div className="space-y-3">
      {items.length === 0 && (
        <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
          No menu items. Customers who say hi get only the welcome text.
        </p>
      )}

      {items.map((item, i) => {
        const titleError = errorFor(`menuItems.${i}.title`);
        const replyError = errorFor(`menuItems.${i}.reply`);
        const keyError = errorFor(`menuItems.${i}.key`) ?? (duplicates.has(item.key) ? 'This number is used twice' : undefined);
        return (
          <div key={i} className="rounded-lg border bg-card p-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-20 space-y-1">
                <Label htmlFor={`menu-${i}-key`} className="text-xs text-muted-foreground">
                  Number
                </Label>
                <select
                  id={`menu-${i}-key`}
                  value={item.key}
                  onChange={(e) => update(i, { key: e.target.value })}
                  aria-invalid={keyError ? true : undefined}
                  className={cn(
                    'h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    keyError && 'border-destructive',
                  )}
                >
                  {KEYS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-40 flex-1 space-y-1">
                <Label htmlFor={`menu-${i}-title`} className="text-xs text-muted-foreground">
                  Title in the menu
                </Label>
                <Input
                  id={`menu-${i}-title`}
                  value={item.title}
                  maxLength={100}
                  aria-invalid={titleError ? true : undefined}
                  onChange={(e) => update(i, { title: e.target.value })}
                />
              </div>
              <div className="flex gap-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Move item ${item.key} up`}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Move item ${item.key} down`}
                  disabled={i === items.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDownIcon />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="text-muted-foreground hover:text-destructive"
                  aria-label={`Delete item ${item.key}`}
                  onClick={() => remove(i)}
                >
                  <Trash2Icon />
                </Button>
              </div>
            </div>
            {(keyError || titleError) && <p className="mt-1 text-sm text-destructive">{keyError ?? titleError}</p>}
            <div className="mt-2 space-y-1">
              <Label htmlFor={`menu-${i}-reply`} className="text-xs text-muted-foreground">
                Reply when the customer sends {item.key}
              </Label>
              <Textarea
                id={`menu-${i}-reply`}
                rows={4}
                maxLength={4000}
                value={item.reply}
                aria-invalid={replyError ? true : undefined}
                onChange={(e) => update(i, { reply: e.target.value })}
              />
              {replyError && <p className="text-sm text-destructive">{replyError}</p>}
            </div>
          </div>
        );
      })}

      <Button type="button" variant="outline" onClick={add} disabled={items.length >= KEYS.length}>
        <PlusIcon />
        Add menu item
      </Button>
    </div>
  );
}
