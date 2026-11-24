import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import {
  CheckGlyph,
  ChevronRightGlyph,
  ComputerGlyph,
  SettingsGlyph,
} from '../../../../components/icons/index.js';
import { VIEWPORT_PRESETS, type ViewportPreset } from '../model/types.js';
import type { BrowserProfilesController } from '../runtime/useBrowserProfiles.js';
import { BrowserProfileMenuSection } from './BrowserProfileMenuSection.js';

interface BrowserOptionsMenuProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  /** Opens the import from Chrome flow. */
  onNewProfile?: () => void;
  profiles: BrowserProfilesController;
  viewportPreset: ViewportPreset;
  onSelectViewportPreset: (preset: ViewportPreset) => void;
}

export function BrowserOptionsMenu({
  isOpen,
  onClose,
  onOpenSettings,
  onNewProfile,
  profiles,
  viewportPreset,
  onSelectViewportPreset,
}: BrowserOptionsMenuProps): React.JSX.Element | null {
  const menuRef = useRef<HTMLDivElement>(null);
  const [viewportSubmenuOpen, setViewportSubmenuOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setViewportSubmenuOpen(false);
      return;
    }
    const handleOutsideClick = (e: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Browser options"
      className="absolute right-2 top-10 z-50 min-w-[240px] rounded-card border border-border bg-popover p-1.5 text-[12px] text-foreground shadow-floating animate-in fade-in zoom-in-95 duration-(--duration-fast)"
    >
      <BrowserProfileMenuSection controller={profiles} onClose={onClose} onImport={onNewProfile} />

      {/* Viewport Size with Submenu / Accordion */}
      <div className="relative">
        <button
          type="button"
          role="menuitem"
          aria-haspopup="true"
          aria-expanded={viewportSubmenuOpen}
          onClick={() => setViewportSubmenuOpen((v) => !v)}
          className="flex w-full items-center justify-between rounded-sm px-2.5 py-1.5 text-left text-foreground transition-colors interactive-surface"
        >
          <div className="flex items-center gap-2">
            <span className="text-icon-secondary">
              <Icon icon={ComputerGlyph} size="xsm" color="inherit" />
            </span>
            <span>Viewport Size</span>
          </div>
          <span className={`text-icon-secondary transition-transform ${viewportSubmenuOpen ? 'rotate-90' : ''}`}>
            <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
          </span>
        </button>

        {viewportSubmenuOpen && (
          <div className="my-1 space-y-0.5 rounded-sm bg-muted/40 p-1 pl-6">
            {(Object.keys(VIEWPORT_PRESETS) as ViewportPreset[]).map((key) => {
              const preset = VIEWPORT_PRESETS[key];
              const isSelected = viewportPreset === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    onSelectViewportPreset(key);
                    onClose();
                  }}
                  className={`flex w-full items-center justify-between rounded-sm px-2 py-1 text-left text-[11px] transition-colors ${
                    isSelected ? 'font-semibold text-primary' : 'text-foreground interactive-surface'
                  }`}
                >
                  <span>{preset.label}</span>
                  {isSelected && (
                    <span className="text-primary">
                      <Icon icon={CheckGlyph} size="xsm" color="inherit" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="my-1 h-px bg-border" role="separator" />

      {/* Browser Settings */}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onClose();
          onOpenSettings();
        }}
        className="flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-foreground transition-colors interactive-surface"
      >
        <span className="text-icon-secondary">
          <Icon icon={SettingsGlyph} size="xsm" color="inherit" />
        </span>
        <span>Browser Settings...</span>
      </button>
    </div>
  );
}
