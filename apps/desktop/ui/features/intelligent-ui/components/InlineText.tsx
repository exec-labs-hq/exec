import { Fragment } from 'react';

const INLINE = /(\*\*[^*]+\*\*|`[^`]+`)/;

/** Text with the two inline marks the language allows: **bold** and `code`. Anything else is literal. */
export function InlineText({ value }: { value: string }): React.JSX.Element {
  return (
    <>
      {value.split(INLINE).map((part, index) => {
        if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
          return <strong key={index} className="font-semibold">{part.slice(2, -2)}</strong>;
        }
        if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
          return <code key={index} className="rounded-compact-control bg-muted px-1 type-mono">{part.slice(1, -1)}</code>;
        }
        return <Fragment key={index}>{part}</Fragment>;
      })}
    </>
  );
}
