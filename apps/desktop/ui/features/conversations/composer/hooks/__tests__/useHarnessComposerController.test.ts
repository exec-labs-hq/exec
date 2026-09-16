import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const controller = read('../useHarnessComposerController.ts');
const presentation = read('../useComposerPresentationState.ts');
const composerAdapter = read('../../components/HarnessComposer.tsx');

test('the final controller composes each existing state owner in send order', () => {
  expect(controller).toContain("from './useComposerDraftState.js'");
  expect(controller).toContain("from './useComposerTarget.js'");
  expect(controller).toContain("from './useComposerCommands.js'");
  expect(controller).toContain("from './useComposerAttachmentInput.js'");
  expect(controller).toContain("from './useComposerSubmission.js'");
  expect(controller).toContain("from './useComposerExternalRequests.js'");
  expect(controller).toContain('const captureMode = props.onCapture !== undefined && selectedRepositoryId !== null;');
  expect(controller).toContain('modelId: target.modelId,');
  expect(controller).toContain('selectedModel: target.selectedModel,');
  expect(controller).toContain('recordPreparedSession: target.recordPreparedSession,');
  expect(controller).toContain('clearPendingSwitch: target.clearPendingSwitch,');
});

test('the final controller retains derived Home, Docked, and leaf prop contracts', () => {
  expect(controller).toContain("const showWorkModeSelector = layout === 'home' && !!props.onCapture && !!props.onHomeWorkModeChange;");
  expect(controller).toContain("const pickerDestination = layout === 'docked' && !target.terminalAgent && showsPromptDestinationPicker(props.destination)");
  expect(controller).toContain('const terminalRequiresRepository = showWorkModeSelector && target.terminalAgent !== null && selectedRepositoryId === null;');
  expect(controller).toContain('attachments: { attachments, layout, onRemove: attachmentInput.remove }');
  expect(controller).toContain('commandPalette: commands.showCommandPalette ? {');
  expect(controller).toContain('dropOverlay: { active: attachmentInput.dragOver }');
  expect(controller).toContain('form: {');
  expect(controller).toContain('input: {');
  expect(controller).toContain('selector: {');
  expect(controller).toContain('statusStrip: {');
});

test('the final presentation state owns focus, picker cleanup, and notice expiry', () => {
  expect(presentation).toContain('const [picker, setPicker] = useState<ComposerPicker>(null);');
  expect(presentation).toContain('inputRef.current?.focus();');
  expect(presentation).toContain("document.addEventListener('pointerdown', closeWhenOutside);");
  expect(presentation).toContain("document.removeEventListener('keydown', closeOnEscape);");
  expect(presentation).toContain('window.setTimeout(() => setHomeNotice(null), 4_000);');
  expect(presentation).toContain('window.clearTimeout(timeout);');
});

test('the final Composer view is prop-compatible', () => {
  expect(composerAdapter).toContain("from '../hooks/useHarnessComposerController.js'");
  expect(composerAdapter).toContain('const controller = useHarnessComposerController(props);');
  expect(composerAdapter).toContain('<ComposerStatusStrip {...controller.statusStrip} />');
  expect(composerAdapter).toContain('<ComposerCommandPalette {...controller.commandPalette} />');
  expect(composerAdapter).toContain('<ComposerSelectorRow {...controller.selector} />');
  expect(composerAdapter).toContain('<ComposerDropOverlay {...controller.dropOverlay} />');
  expect(composerAdapter).toContain('<ComposerAttachments {...controller.attachments} />');
  expect(composerAdapter).toContain('<ComposerInput {...controller.input} />');
  expect(composerAdapter).not.toContain('useState(');
  expect(composerAdapter).not.toContain('useEffect(');
  expect(composerAdapter).not.toContain('useRef(');
});
