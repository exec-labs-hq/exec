import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { useEffect, useRef, useState } from 'react';
import { ChevronRightGlyph, MotionGlyph, PlanGlyph, VideoEditorGlyph } from '../../../../components/icons/index.js';
import { showErrorToast } from '../../../../components/toast.js';
import type { TurnEditor, TurnPlan, TurnResourcesPort } from '../model/turn-resources.js';
import { useTurnResourcesPort } from '../runtime/turn-resources-context.js';

interface LoadedEditors {
  port: TurnResourcesPort;
  editors: readonly TurnEditor[];
  motionIds: readonly string[];
  byId: ReadonlyMap<string, TurnEditor>;
}

export function TurnResourceCards({ planId, editors, motionIds }: {
  planId: string | null;
  editors: readonly TurnEditor[];
  motionIds: readonly string[];
}): React.JSX.Element | null {
  const port = useTurnResourcesPort();
  const [loaded, setLoaded] = useState<LoadedEditors | null>(null);
  const [loadedPlan, setLoadedPlan] = useState<{ port: TurnResourcesPort; id: string; plan: TurnPlan | null } | null>(null);
  const scope = useRef<{ port: TurnResourcesPort } | null>(null);
  useEffect(() => {
    if (!port) return;
    scope.current = { port };
    return () => { scope.current = null; };
  }, [port]);

  useEffect(() => {
    if (!port || !planId) return;
    let current = true;
    void port.resolvePlan(planId).catch(() => null).then((plan) => {
      if (current) setLoadedPlan({ port, id: planId, plan });
    });
    return () => { current = false; };
  }, [port, planId]);

  useEffect(() => {
    if (!port || (!editors.length && !motionIds.length)) return;
    const ids = [...editors.map(editor => editor.projectId), ...motionIds];
    let revision = 0;
    const refresh = () => {
      const captured = ++revision;
      void port.resolveEditors(ids).then(rows => {
        if (captured === revision) setLoaded({ port, editors, motionIds, byId: new Map(rows.map(row => [row.projectId, row])) });
      }, () => undefined);
    };
    const stop = port.subscribeEditors(refresh);
    refresh();
    return () => { revision += 1; stop(); };
  }, [port, editors, motionIds]);

  if (!port) return null;
  const plan = loadedPlan?.port === port && loadedPlan.id === planId ? loadedPlan.plan : null;
  const catalogue = loaded?.port === port && loaded.editors === editors && loaded.motionIds === motionIds ? loaded.byId : null;
  const motion = motionIds.flatMap(id => catalogue?.get(id) ?? []);
  if (!plan && editors.length === 0 && motion.length === 0) return null;

  const openEditor = (editor: TurnEditor) => {
    const clickedScope = scope.current;
    if (clickedScope?.port !== port) return;
    const isCurrent = () => scope.current === clickedScope;
    void port.openEditor(editor, isCurrent).catch(() => {
      if (isCurrent()) showErrorToast("Couldn't open this video. Try again.", 'turn-resource:editor');
    });
  };
  return (
    <div className="flex w-full min-w-0 flex-wrap gap-2">
      {plan && <ResourceCard icon={PlanGlyph} title={plan.title} detail={`Plan - ${plan.id}`}
        label={`Open plan ${plan.id} ${plan.title}`} onOpen={() => port.openPlan(plan)} />}
      {editors.map(editor => catalogue?.get(editor.projectId) ?? editor).map((editor) => <ResourceCard key={editor.projectId} icon={VideoEditorGlyph} title={editor.title}
        detail="Video editor" label={`Open video ${editor.title}`} onOpen={() => openEditor(editor)} />)}
      {motion.map((editor) => <ResourceCard key={editor.projectId} icon={MotionGlyph} title={editor.title}
        detail="Motion graphics" label={`Open motion graphics in ${editor.title}`} onOpen={() => openEditor(editor)} />)}
    </div>
  );
}

function ResourceCard({ icon, title, detail, label, onOpen }: {
  icon: IconType;
  title: string;
  detail: string;
  label: string;
  onOpen: () => void;
}): React.JSX.Element {
  return (
    <button type="button" aria-label={label} onClick={onOpen}
      className="interactive-card group flex w-72 min-w-0 max-w-full items-center gap-3 rounded-card border border-border bg-card/60 px-3 py-2.5 text-left shadow-inset-hairline outline-none focus-visible:ring-1 focus-visible:ring-primary/50">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-muted/50 text-muted-foreground">
        <Icon icon={icon} size="xsm" color="inherit" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate type-caption font-medium text-foreground">{title}</span>
        <span className="truncate type-hint normal-case tracking-normal text-muted-foreground">{detail}</span>
      </span>
      <span className="shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transition-none motion-reduce:transform-none">
        <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
      </span>
    </button>
  );
}
