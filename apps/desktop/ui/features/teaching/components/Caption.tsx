/**
 * The sentence being spoken, so a lesson can be followed with the sound off. Over the screen it sits
 * on a card so it stays readable on any wallpaper; on the Stage it is plain text on the page.
 */
export function Caption({ text, plain = false }: { text: string | null; plain?: boolean }): React.JSX.Element | null {
  if (text === null) return null;
  return (
    <p
      role="status"
      className={
        plain
          ? 'max-w-xl text-center text-sm text-foreground'
          : 'max-w-xl rounded-card bg-annotation-caption px-4 py-2 text-center text-sm text-overlay-foreground shadow-floating'
      }
    >
      {text}
    </p>
  );
}
