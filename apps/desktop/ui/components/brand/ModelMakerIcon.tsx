import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { ImageFileGlyph } from '../icons/index.js';

/** Every logo in `maker-assets`, keyed by file name, as a bundled URL. Adding a maker is one file plus one alias. */
const LOGOS = Object.fromEntries(
  Object.entries(import.meta.glob<string>('./maker-assets/*.svg', { eager: true, query: '?url', import: 'default' }))
    .map(([path, url]) => [path.slice('./maker-assets/'.length, -'.svg'.length), url]),
);

/** Catalog maker names (lowercase, letters and digits only) that differ from their logo's file name. */
const ALIASES: Readonly<Record<string, string>> = {
  bfl: 'flux',
  blackforestlabs: 'flux',
  bytedanceseed: 'bytedance',
  seed: 'bytedance',
  alibaba: 'qwen',
  stabilityai: 'stability',
  mistralai: 'mistral',
  tencent: 'hunyuan',
  kuaishou: 'kling',
  lumaai: 'luma',
  runwayml: 'runway',
  recraftai: 'recraft',
  spacexai: 'xai',
  ideogramai: 'ideogram',
  googledeepmind: 'google',
  googleaistudio: 'google',
};

const normalize = (maker: string): string => maker.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The logo URL for a maker the catalog names, or null when there is none. */
export function makerLogo(maker: string): string | null {
  const key = normalize(maker);
  return LOGOS[ALIASES[key] ?? key] ?? null;
}

/**
 * A model maker's mark. Logos are single-colour masks that take the surrounding text colour, so they
 * stay legible in both themes; a maker without a logo shows `fallback` (the image glyph unless the caller
 * knows better, such as a note for music) at the same strength, never an initial or a blank.
 */
export function ModelMakerIcon({ maker, className = 'size-3.5', fallback = ImageFileGlyph }: {
  maker: string;
  className?: string;
  fallback?: IconType;
}): React.JSX.Element {
  const url = makerLogo(maker);
  if (!url) {
    return (
      <span aria-hidden="true" className={`${className} grid shrink-0 place-items-center`}>
        <Icon icon={fallback} size="xsm" color="inherit" />
      </span>
    );
  }
  const mask = `url("${url}") center / contain no-repeat`;
  return <span aria-hidden="true" className={`${className} block shrink-0 bg-current`} style={{ mask, WebkitMask: mask }} />;
}
