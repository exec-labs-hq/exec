/** What an old saved lesson shows. Lessons now live in the chat that taught them, so the saved board format has no viewer. */
export function RetiredLesson({ title }: { title: string }): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <section aria-label="Saved lesson" className="w-full min-w-0 max-w-68 rounded-card border border-border bg-card p-4">
        <h3 className="text-base font-semibold tracking-tight text-foreground">{title}</h3>
        <p className="mt-1 type-caption text-muted-foreground">This lesson was saved in an older format and can no longer be shown. Ask your agent to teach it again.</p>
      </section>
    </div>
  );
}
