import { XIcon } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/utils';

/** Keyword list editor: type and press Enter or comma to add; Backspace on empty removes the last one. */
export function TagInput({
  id,
  value,
  onChange,
  placeholder,
  invalid,
  maxTags = 50,
}: {
  id: string;
  value: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
  invalid?: boolean;
  maxTags?: number;
}) {
  const [text, setText] = useState('');

  function add(raw: string) {
    const existing = new Set(value.map((t) => t.toLowerCase()));
    const next = [...value];
    for (const part of raw.split(',')) {
      const tag = part.trim().replace(/\s+/g, ' ').slice(0, 60);
      if (!tag || existing.has(tag.toLowerCase()) || next.length >= maxTags) continue;
      existing.add(tag.toLowerCase());
      next.push(tag);
    }
    if (next.length !== value.length) onChange(next);
    setText('');
  }

  function remove(index: number) {
    onChange(value.filter((_, i) => i !== index));
  }

  return (
    <div
      className={cn(
        'flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border border-input bg-transparent px-2 py-1.5 shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50',
        invalid && 'border-destructive',
      )}
      onClick={(e) => {
        if (e.target === e.currentTarget) document.getElementById(id)?.focus();
      }}
    >
      {value.map((tag, i) => (
        <span
          key={tag}
          className="inline-flex items-center gap-1 rounded-md bg-secondary py-0.5 pr-1 pl-2 text-sm text-secondary-foreground"
        >
          {tag}
          <button
            type="button"
            className="rounded-sm p-0.5 text-muted-foreground hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            aria-label={`Remove ${tag}`}
            onClick={() => remove(i)}
          >
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
      <input
        id={id}
        className="min-w-[8rem] flex-1 bg-transparent px-1 py-0.5 text-sm outline-none placeholder:text-muted-foreground"
        value={text}
        maxLength={300}
        placeholder={value.length === 0 ? placeholder : 'Add more…'}
        onChange={(e) => {
          const v = e.target.value;
          if (v.includes(',')) add(v);
          else setText(v);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            add(text);
          } else if (e.key === 'Backspace' && text === '' && value.length > 0) {
            remove(value.length - 1);
          }
        }}
        onBlur={() => text && add(text)}
      />
    </div>
  );
}
