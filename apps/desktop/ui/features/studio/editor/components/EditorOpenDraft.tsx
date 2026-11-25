import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { FolderOpenGlyph } from '../../../../components/icons/index.js';
import { CanvasOpenPicker } from '../../components/chrome/CanvasOpenPicker.js';
import { ChromeButton } from '../../components/chrome/ChromeButton.js';
import type { CanvasOpenPickerProps } from '../../model/open-picker.js';
import { useLiveSession } from '../../runtime/useLiveSession.js';

export function EditorOpenDraft({ tab, openCanvas }: Pick<CanvasOpenPickerProps, 'tab' | 'openCanvas'>) {
  const live = useLiveSession(tab);
  const [isCurrent, setIsCurrent] = useState<(() => boolean) | null>(null);
  const open = () => {
    const session = live();
    if (!session?.isCurrent()) return;
    setIsCurrent(() => () => live() === session && session.isCurrent());
  };
  return <>
    <ChromeButton size="barText" aria-haspopup="dialog" onClick={open}>
      <Icon icon={FolderOpenGlyph} size="xsm" color="inherit" /> Open draft
    </ChromeButton>
    {isCurrent && <CanvasOpenPicker tab={tab} openCanvas={openCanvas} isCurrent={isCurrent} onDismiss={() => setIsCurrent(null)} initialScope="drafts" title="Open draft" />}
  </>;
}
