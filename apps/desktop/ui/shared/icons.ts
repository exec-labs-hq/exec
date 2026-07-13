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
import {
  BookOpen,
  Database,
  ExternalLink,
  Minimize2,
  Pencil,
  Pin,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
} from 'lucide-react';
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
/** Memory nav destination — "remembered knowledge" reads as an open book. */
export const MemoryGlyph: IconType = BookOpen;
/** Memory page search field. */
export const SearchGlyph: IconType = Search;
/** Memory storage/status glyph. */
export const DatabaseGlyph: IconType = Database;
/** Local/encrypted status glyph. */
export const ShieldGlyph: IconType = ShieldCheck;
/** Pin action for important memories. */
export const PinGlyph: IconType = Pin;
/** Edit action for memory summaries. */
export const EditGlyph: IconType = Pencil;
/** Forget action for destructive memory removal. */
export const ForgetGlyph: IconType = Trash2;
/** Open source/provenance refs. */
export const OpenRefGlyph: IconType = ExternalLink;
