import { useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  NavigationGuardContext,
  type NavigationGuardValue,
} from "../../../components/navigation-guard/public.js";
import type { StudioWorkspaceProviderProps } from "../model/contracts.js";
import { createMediaHydration } from "../runtime/media-hydration.js";
import { createProjectSession } from "../runtime/project-session.js";
import { StudioAccountContext } from "../runtime/account-context.js";
import { StudioWorkspaceContext } from "../runtime/workspace-context.js";
import { createWorkspaceOwner } from "../runtime/workspace-owner.js";
import { CanvasDraftCloseDialog } from "./CanvasDiscardDialog.js";
import { CanvasRecoveryNotice } from "./CanvasRecoveryNotice.js";

function createLazyFontInstaller() {
  let activeIsCurrent: (() => boolean) | null = null;
  let uninstallLoaded: (() => void) | null = null;
  let loading: Promise<void> | null = null;
  let token = 0;

  return {
    install(isCurrent: () => boolean): () => void {
      const mine = ++token;
      activeIsCurrent = isCurrent;
      return () => {
        if (mine !== token) return;
        token += 1;
        activeIsCurrent = null;
        uninstallLoaded?.();
        uninstallLoaded = null;
      };
    },
    async activate(): Promise<void> {
      if (!activeIsCurrent || uninstallLoaded) return;
      loading ??= import("../runtime/font-loader.js")
        .then((mod) => {
          if (activeIsCurrent && !uninstallLoaded) {
            uninstallLoaded = mod.installStudioFontLoader(activeIsCurrent);
          }
        })
        .finally(() => {
          loading = null;
        });
      await loading;
    },
  };
}

/**
 * Mounted above switched pane content. The owner is keyed by account only:
 * a same-account lifetime change pauses entries into bounded cleanup.
 */
export function StudioWorkspaceProvider(props: StudioWorkspaceProviderProps) {
  const latest = useRef(props);
  latest.current = props;
  const outer = useContext(NavigationGuardContext);
  const { owner, media } = useMemo(() => {
    const accountKey = props.accountKey;
    const media = createMediaHydration();
    const fonts = createLazyFontInstaller();
    const owner = createWorkspaceOwner({
      lifetimeKey: latest.current.lifetimeKey,
      createSession: (tab, onTabChange) =>
        createProjectSession(tab, onTabChange, {
          media: { media, accountKey },
          beforeReplica: fonts.activate,
        }),
      getTabs: () => latest.current.tabs,
      onTabChange: (change) => latest.current.onTabChange(change),
      installFonts: fonts.install,
    });
    return { owner, media };
  }, [props.accountKey]);
  useEffect(() => owner.mount(), [owner]);
  // Synchronous fence on cleanup; the owner stays reusable if React replays the effect.
  useEffect(() => () => void media.dispose(), [media]);
  useEffect(() => owner.advance(props.lifetimeKey), [owner, props.lifetimeKey]);
  const snapshot = useSyncExternalStore(owner.subscribe, owner.getSnapshot);

  // Canvas settles first; the existing guard registration is forwarded as is.
  const guard = useMemo<NavigationGuardValue>(
    () => ({
      registerLeaveGuard: outer?.registerLeaveGuard ?? (() => {}),
      confirmLeave: async () =>
        (await owner.settleAll()) && (outer ? outer.confirmLeave() : true),
    }),
    [outer, owner],
  );
  return (
    <StudioAccountContext.Provider value={props.accountKey}>
      <StudioWorkspaceContext.Provider value={owner}>
        <NavigationGuardContext.Provider value={guard}>
          {props.children}
        </NavigationGuardContext.Provider>
        <CanvasDraftCloseDialog request={snapshot.draftClose} onAnswer={owner.answerDraftClose} />
        <CanvasRecoveryNotice
          entries={snapshot.recovery}
          onRetry={(projectId) => void owner.retryRecovery(projectId)}
        />
      </StudioWorkspaceContext.Provider>
    </StudioAccountContext.Provider>
  );
}
