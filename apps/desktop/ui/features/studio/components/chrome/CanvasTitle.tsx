import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronDown, CloudCheck, FileUp, ImagePlus, Layers, Palette, Save } from "lucide-react";
import type { CanvasChromeProps } from "../../model/chrome.js";
import { ErrorNotice } from "../../../../components/ErrorNotice.js";
import { PopoverMenu, PopoverMenuRow } from "../../../../components/menu/PopoverMenu.js";
import { CopyGlyph, EditGlyph, FolderGlyph, XGlyph } from "../../../../components/icons/index.js";
import { useStudioWorkspace } from "../../runtime/workspace-context.js";
import { usePendingCanvasTitles } from "../../runtime/usePendingCanvasTitles.js";
import { useRenameDraft } from "../../runtime/useRenameDraft.js";
import { useCanEdit } from "../../runtime/useLiveSession.js";
import { useCanvasTitleActions } from "../../runtime/useCanvasTitleActions.js";
import { useExportScope } from "../../runtime/export-scope.js";
import { importFig } from "../../api/files.js";
import { styleScope } from "../../model/style-scope.js";
import { StyleDialog } from "../style/StyleDialog.js";
import { ChromeButton } from "./ChromeButton.js";
import { useCanvasPageActions } from "./CanvasPageActions.js";
import { CanvasNameHint } from "./CanvasNameHint.js";
import { CHROME_BAR } from "./chrome-bar.js";
import { RenameBusyError } from "../../runtime/workspace-titles.js";

const renameError = (error: unknown) => error instanceof RenameBusyError ? error.message : `This canvas could not be renamed. Try again.`;

export function CanvasTitle(
  props: Pick<CanvasChromeProps, "tab" | "view" | "onClose" | "onSettle" | "panels" | "onTogglePanel"> &
    Partial<Pick<CanvasChromeProps, "onImport" | "onCompose">>,
) {
  const owner = useStudioWorkspace();
  const pendingTitle = usePendingCanvasTitles().get(props.tab.id)?.title;
  const scope = useExportScope();
  const getCanEdit = useCanEdit(props.tab);
  const page = useCanvasPageActions(props);
  const [target, setTarget] = useState<{ x: number; y: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [styleOpen, setStyleOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // An unsaved canvas lives in the drafts cache until saved, so its folder actions have no folder to act on yet.
  const draft = props.tab.draft === true;
  const style = styleScope(props.tab);
  const actions = useCanvasTitleActions(props.tab, props.view.clientId, props.onSettle, () => owner.publishNamed(props.tab.id));
  // Escape cancels; the blur that follows cannot commit (shared rename draft).
  const rename = useRenameDraft((_id, value) => {
    const title = value.trim();
    if (!title || title === props.tab.title || !getCanEdit()) return;
    setError(null);
    owner.renameTab(props.tab.id, title).catch((error: unknown) => setError(renameError(error)));
  });
  // A save that needs a name asks here: edit the title in place, selected, with a hint underneath.
  const request = useSyncExternalStore(owner.nameRequests.subscribe, () => owner.nameRequests.get(props.tab.id));
  const { begin, cancel } = rename;
  useEffect(() => {
    if (request && getCanEdit()) begin(props.tab.id, props.tab.title);
    // Only a new request starts editing; typing or a title change must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.nonce]);
  const previousTitle = useRef(props.tab.title);
  useEffect(() => {
    if (previousTitle.current === props.tab.title) return;
    previousTitle.current = props.tab.title;
    owner.nameRequests.clear(props.tab.id);
  }, [owner, props.tab.id, props.tab.title]);
  /** Input settles first; the dialog, the file and the placement are native. A failure reaches the chrome status. */
  const importFigFile = () => {
    const projectId = scope?.projectId;
    if (!scope || !projectId || !getCanEdit()) return;
    setError(null);
    void props.onSettle()
      .then(() => scope.start("import_fig", () => importFig({ project_id: projectId, client_id: props.view.clientId })))
      .catch(() => {
        setError("Couldn't import Figma file. Try again.");
      });
  };
  return (
    <div className={`relative ${CHROME_BAR} text-foreground`}>
      <ChromeButton
        size="barIcon"
        aria-label="Layers panel"
        aria-pressed={props.panels.left}
        tooltip="Layers"
        tone={props.panels.left ? "pressed" : "quiet"}
        onClick={() => props.onTogglePanel("left")}
      >
        <Layers size={16} />
      </ChromeButton>
      <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
      {rename.target === props.tab.id ? (
        <input aria-label={`Canvas title`} maxLength={256} {...rename.inputProps()} className={`h-7 w-36 rounded-sm bg-muted px-2 type-button outline-none ${request ? "ring-1 ring-ring" : ""}`} />
      ) : (
        <ChromeButton size="barText" tooltip="Rename" className="min-w-0 max-w-48"
          onClick={() => !pendingTitle && getCanEdit() && rename.begin(props.tab.id, props.tab.title)}><span className="truncate">{pendingTitle ?? props.tab.title}</span></ChromeButton>
      )}
      <ChromeButton
        ref={trigger}
        size="barIcon"
        aria-label={`Canvas actions`}
        tooltip="Menu"
        aria-haspopup="menu"
        aria-expanded={!!target}
        // The menu ignores presses on its own trigger, so the trigger is what closes it again.
        onClick={() => {
          const rect = trigger.current!.getBoundingClientRect();
          setTarget((open) => (open ? null : { x: rect.left, y: rect.bottom + 6 }));
        }}
      >
        <ChevronDown size={14} />
      </ChromeButton>
      {draft && !props.tab.readOnly ? (
        <ChromeButton size="barIcon" aria-label={`Save canvas`} tooltip="Save"
          // A press must not blur the title input: the blur swaps it for the Rename button, the bar reflows, and
          // the release lands on a neighbour so the click never reaches Save. Commit the typed name here instead.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => { rename.commit(); void actions.save(); }}>
          <Save size={14} />
        </ChromeButton>
      ) : (
        <ChromeButton size="barIcon" aria-label={props.tab.readOnly ? `Canvas view only` : `Canvas saved`} tooltip={props.tab.readOnly ? "View only" : "Already saved"} disabled>
          <CloudCheck size={14} />
        </ChromeButton>
      )}
      <PopoverMenu target={target} width={224} ariaLabel={`Canvas actions`} trigger={() => trigger.current} onDismiss={() => setTarget(null)}>
        <div data-canvas-theme-scope>
          <PopoverMenuRow
            label="Rename"
            icon={EditGlyph}
            density="compact"
            disabled={!props.view.canEdit || Boolean(pendingTitle)}
            onClick={() => {
              setTarget(null);
              if (!pendingTitle && getCanEdit()) rename.begin(props.tab.id, props.tab.title);
            }}
          />
          {props.onImport && (
            <PopoverMenuRow
              label="Import image"
              icon={ImagePlus}
              density="compact"
              disabled={!props.view.canEdit}
              onClick={() => {
                setTarget(null);
                if (getCanEdit()) void props.onImport?.().catch(() => undefined);
              }}
            />
          )}
          <PopoverMenuRow label="Import Figma file" icon={FileUp} density="compact" disabled={!scope || !props.view.canEdit}
            onClick={() => { setTarget(null); importFigFile(); }} />
          {page.renderRows(() => setTarget(null))}
          <PopoverMenuRow label="Style" icon={Palette} density="compact" disabled={!style || !props.view.canEdit || !props.view.editor}
            onClick={() => { setTarget(null); if (getCanEdit()) setStyleOpen(true); }} />
          <PopoverMenuRow label={`Duplicate canvas`} icon={CopyGlyph} density="compact" disabled={draft || !props.view.canEdit}
            onClick={() => { setTarget(null); void actions.duplicate(); }} />
          <PopoverMenuRow label="Show in Finder" icon={FolderGlyph} density="compact" disabled={draft}
            onClick={() => { setTarget(null); void actions.reveal(); }} />
          <PopoverMenuRow label="Copy path" icon={CopyGlyph} density="compact" disabled={draft}
            onClick={() => { setTarget(null); void actions.copyPath(); }} />
          <PopoverMenuRow label="Close tab" icon={XGlyph} density="compact" onClick={() => { setTarget(null); props.onClose(); }} />
        </div>
      </PopoverMenu>
      {page.actionDialog}
      {styleOpen && props.view.editor && <StyleDialog tab={props.tab} editor={props.view.editor} canEdit={() => props.view.canEdit && getCanEdit()} onCompose={props.onCompose} onClose={() => setStyleOpen(false)} />}
      {page.exportError && <ErrorNotice title="This page could not be exported. Try again." />}
      {request && (
        <CanvasNameHint request={request} title={props.tab.title} onDismiss={() => { cancel(); owner.nameRequests.clear(props.tab.id); }} onUse={(name) => {
          cancel();
          owner.renameTab(props.tab.id, name).catch((error: unknown) => setError(renameError(error)));
        }} />
      )}
      {actions.notice && (
        actions.notice.tone === "error" ? (
          <ErrorNotice title={actions.notice.text} />
        ) : (
          <p role="status" className="absolute left-0 top-full mt-2 w-60 rounded-card bg-canvas-panel p-2 type-caption text-muted-foreground shadow-canvas-panel">
            {actions.notice.text}
          </p>
        )
      )}
      {error && <ErrorNotice title={error} onDismiss={() => setError(null)} />}
    </div>
  );
}
