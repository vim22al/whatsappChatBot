import { Fragment } from 'react';

// WhatsApp formatting: ```mono```, *bold*, _italic_, ~strike~ (one line each, like the app).
const TOKEN = /(```[\s\S]+?```|\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g;

/** Renders a WhatsApp message as React nodes (no HTML injection). Wrap it in whitespace-pre-wrap. */
export function WhatsAppText({ text }: { text: string }) {
  const parts = text.split(TOKEN);
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;
        if (part.startsWith('```')) {
          return (
            <code key={i} className="font-mono text-[0.92em]">
              {part.slice(3, -3)}
            </code>
          );
        }
        const inner = part.slice(1, -1);
        if (part.startsWith('*')) return <strong key={i}>{inner}</strong>;
        if (part.startsWith('_')) return <em key={i}>{inner}</em>;
        return <s key={i}>{inner}</s>;
      })}
    </>
  );
}
