import { CanvasChrome } from "../../components/chrome/CanvasChrome.js";
import type { CanvasChromeProps, CanvasPanelsState } from "../../model/chrome.js";
import { fakeSession, renderLive, tab, workspace, type ChromeFixture } from "./chrome-fixture.js";

const HIDDEN: CanvasPanelsState = { left: false, inspector: false, focus: "inspector" };

/** Renders the canvas chrome with every panel closed, for the session's `canEdit` and the given owner. */
export async function mountChrome(
  fixture: ChromeFixture, props: Partial<CanvasChromeProps> = {}, owner: Parameters<typeof workspace>[1] = {}, canEdit = true,
) {
  const current = { session: fakeSession([], { canEdit }).session };
  const Provider = workspace(current, owner);
  await renderLive(fixture, (
    <Provider>
      <CanvasChrome
        tab={tab} view={fixture.view} input={null} bottomInset={0} hidden={false}
        showRulers={false} presetsOpen={false}
        contextMenu={null} onDismissContextMenu={() => {}} panels={HIDDEN} onTogglePanel={() => {}} onToggleChrome={() => {}}
        onToggleRulers={() => {}} onOpenPresets={() => {}} onDismissPresets={() => {}}
        onCreatePreset={() => {}} onImport={async () => {}} onCopySelection={async () => {}} onPasteAt={async () => {}} onSettle={async () => {}}
        onClose={() => {}} onObstaclesChange={() => {}} {...props}
      />
    </Provider>
  ));
}
