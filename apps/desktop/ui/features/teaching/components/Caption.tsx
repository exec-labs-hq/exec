/**
 * The sentence being spoken over the screen, so a lesson can be followed with the sound off. It sits
 * on a card so it stays readable on any wallpaper. A saved lesson shows its sentence in `LessonFrame`.
 */
export function Caption({ text }: { text: string | null }): React.JSX.Element | null {
  if (text === null) return null;
  return (
    <p role="status" className="max-w-xl rounded-card bg-annotation-caption px-4 py-2 text-center text-sm text-overlay-foreground shadow-floating">
      {text}
    </p>
  );
}
