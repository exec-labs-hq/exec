import type { ReactNode } from 'react';
import { AnimatedExecWordmark } from './brand/AnimatedExecWordmark.js';

interface WorkspaceWelcomeCardProps {
  title: string;
  description: string;
  context?: ReactNode;
  children?: ReactNode;
}

/** Shared presentation for a workspace or conversation before its first task. */
export function WorkspaceWelcomeCard({ title, description, context, children }: WorkspaceWelcomeCardProps): React.JSX.Element {
  return (
    <section className="interactive-card mx-auto flex min-h-[304px] w-full max-w-[300px] flex-col items-center justify-center rounded-card border border-transparent bg-card px-6 py-6 text-center">
      <div aria-hidden="true" className="mb-5 flex justify-center">
        <AnimatedExecWordmark />
      </div>
      <h2 className="max-w-56 text-balance text-lg font-medium leading-tight tracking-tight text-foreground">{title}</h2>
      <p className="mt-2.5 max-w-56 type-caption leading-relaxed text-muted-foreground">{description}</p>
      {context && <div className="mt-3 flex min-w-0 max-w-full justify-center">{context}</div>}
      {children && <div className="mt-5 w-full">{children}</div>}
    </section>
  );
}
