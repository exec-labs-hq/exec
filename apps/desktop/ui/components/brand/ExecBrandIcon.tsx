import execBrandTileUrl from '../../../src-tauri/icons/variants/brand-tile/128x128.png';

export { execBrandTileUrl };

export function ExecBrandIcon({ size, className }: { size: number; className?: string }): React.JSX.Element {
  return <img src={execBrandTileUrl} alt="" width={size} height={size} className={className} draggable={false} />;
}
