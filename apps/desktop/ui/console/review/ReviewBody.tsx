/**
 * A review finding's body, rendered as the reviewer was asked to write it.
 *
 * Prose remains text nodes and only the two explicitly labelled code fences
 * become read-only Monaco blocks. Older or nonconforming reports retain the
 * plain-text fallback, so rendering never depends on model compliance.
 */
import { ReviewCodeBlock } from './ReviewCodeBlock.js';
import { parseReviewBody } from './review-body-parser.js';

export { parseReviewBody } from './review-body-parser.js';
export type { ReviewBodyPart } from './review-body-parser.js';

export function ReviewBody({ body }: { body: string }): React.JSX.Element {
  const parts = parseReviewBody(body);
  if (parts.length === 0) return <></>;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {parts.map((part, index) => (
        part.kind === 'code' ? (
          <ReviewCodeBlock
            key={index}
            label={part.label === 'Evidence' ? 'Evidence' : 'Suggestion'}
            language={part.language}
            code={part.text}
          />
        ) : (
          <div key={index} className="min-w-0">
            {(part.label || part.text) && (
              <p className="break-words type-caption leading-[1.55] text-foreground/80">
                {part.label && (
                  <span className="font-medium text-foreground">{part.label}. </span>
                )}
                {part.text}
              </p>
            )}
            {part.bullets.length > 0 && (
              <ul className="mt-1 flex flex-col gap-0.5">
                {part.bullets.map((bullet, position) => (
                  <li key={position} className="flex min-w-0 gap-1.5">
                    <span aria-hidden="true" className="mt-[7px] h-0.5 w-0.5 shrink-0 rounded-pill bg-muted-foreground" />
                    <span className="min-w-0 break-words type-caption leading-[1.55] text-foreground/80">{bullet}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )
      ))}
    </div>
  );
}
