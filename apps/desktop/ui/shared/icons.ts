/**
 * Shared icon glyphs for the hub/overlay windows — the ONE place UI feature
 * code pulls concrete icon components from lucide-react.
 * Why: Astryx is our icon system, but its <Icon> only resolves a fixed set of
 * *semantic* names (microphone, wrench, clock, …) from the theme's registry
 * (src/themes/neutral/icons.tsx). Sidebar destinations like Skills / Settings /
 * Profile have no semantic name, so — per the Astryx docs — we hand <Icon> an
 * SVG component instead: `<Icon icon={SettingsGlyph} />`. Parking every such
 * component here means feature files import Astryx's <Icon> plus a glyph from
 * this module and NEVER import lucide-react directly.
 * How it fits: lucide-react → this module → <Icon icon={Glyph}/> in Sidebar.
 */
import { Minimize2, Settings, Sparkles, User } from 'lucide-react';
import type { IconType } from '@astryxdesign/core/Icon';

// lucide components are ComponentType<SVGProps<SVGSVGElement>> supersets, which
// is exactly what Astryx's <Icon> component-mode accepts (docs: `<Icon
// icon={HeartIcon} />`). The annotation pins that contract at the boundary.

/** Skills nav destination — "capabilities" reads as sparkles. */
export const SkillsGlyph: IconType = Sparkles;
/** Settings nav destination. */
export const SettingsGlyph: IconType = Settings;
/** Profile nav destination. */
export const ProfileGlyph: IconType = User;
/** "Collapse to pill" — shrink the hub back down to the floating pill. */
export const CollapseGlyph: IconType = Minimize2;
