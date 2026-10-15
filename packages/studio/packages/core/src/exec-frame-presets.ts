// The five upstream records are copied verbatim from the approved pinned source.
const records = [
  { id: 'desktop', name: 'Desktop', width: 1440, height: 1024 },
  { id: 'macbook-air', name: 'MacBook Air', width: 1280, height: 832 },
  { id: 'ipad-pro-11', name: 'iPad Pro 11"', width: 834, height: 1194 },
  { id: 'iphone-16', name: 'iPhone 16', width: 393, height: 852 },
  { id: 'android-compact', name: 'Android Compact', width: 412, height: 917 },
] as const;

const mapping = {
  "desktop-1440": records[0],
  "laptop-1280": records[1],
  "tablet-834": records[2],
  "iphone-393": records[3],
  "android-412": records[4],
} as const;

export type CanvasPreset = keyof typeof mapping;

export function canvasFramePreset(preset: CanvasPreset): Readonly<{
  id: string;
  name: string;
  width: number;
  height: number;
}> {
  return mapping[preset];
}
