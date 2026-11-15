import { InlineText } from './InlineText.js';
import { TONE_TEXT, oneOf, text, tone, type Props } from './props.js';

const HEADING = { sm: 'text-[13px]', md: 'text-[14.5px]', lg: 'text-[17px]' } as const;
const BADGE = {
  default: 'bg-muted text-foreground', muted: 'bg-muted text-muted-foreground', accent: 'bg-primary/10 text-primary',
  success: 'bg-success/10 text-success', warning: 'bg-warning/10 text-warning', danger: 'bg-destructive/10 text-destructive',
} as const;

export function Heading({ props }: { props: Props }): React.JSX.Element {
  const size = oneOf(props.size, ['sm', 'md', 'lg'] as const, 'md');
  return <h4 className={`break-words font-semibold leading-snug text-foreground [overflow-wrap:anywhere] ${HEADING[size]}`}><InlineText value={text(props.content)} /></h4>;
}

export function Paragraph({ props }: { props: Props }): React.JSX.Element {
  const small = props.size === 'sm';
  return (
    <p className={`break-words [overflow-wrap:anywhere] ${small ? 'text-[12.5px]' : 'text-transcript'} ${props.bold === true ? 'font-semibold' : ''} ${TONE_TEXT[tone(props.tone)]}`}>
      <InlineText value={text(props.content)} />
    </p>
  );
}

export const Caption = ({ props }: { props: Props }): React.JSX.Element => (
  <p className="break-words text-[12px] text-muted-foreground [overflow-wrap:anywhere]"><InlineText value={text(props.content)} /></p>
);

export const Badge = ({ props }: { props: Props }): React.JSX.Element => (
  <span className={`inline-flex w-fit max-w-full items-center rounded-compact-control px-1.5 py-0.5 text-[11.5px] font-medium ${BADGE[tone(props.tone)]}`}>
    <span className="truncate"><InlineText value={text(props.content)} /></span>
  </span>
);
