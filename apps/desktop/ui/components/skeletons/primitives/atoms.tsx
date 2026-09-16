import React from 'react';
import { Skeleton, type SkeletonRadius } from '@astryxdesign/core/Skeleton';

export interface SkeletonLineProps {
  width?: number | string;
  height?: number | string;
  radius?: SkeletonRadius;
  index?: number;
  className?: string;
}

/** Geometry-stable inline loading silhouette. */
export function SkeletonLine({
  width = '100%',
  height = 12,
  radius = 1,
  index = 0,
  className = '',
}: SkeletonLineProps): React.JSX.Element {
  return (
    <div className={className} style={{ width }}>
      <Skeleton width="100%" height={height} radius={radius} index={index} />
    </div>
  );
}

export interface SkeletonCircleProps {
  size: number;
  index?: number;
  className?: string;
}

/** Geometry-stable round loading silhouette. */
export function SkeletonCircle({
  size,
  index = 0,
  className = '',
}: SkeletonCircleProps): React.JSX.Element {
  return (
    <div className={`shrink-0 ${className}`} style={{ width: size, height: size }}>
      <Skeleton width={size} height={size} radius="rounded" index={index} />
    </div>
  );
}

export interface SkeletonParagraphProps {
  lines?: number;
  widths?: (number | string)[];
  gap?: string;
  indexOffset?: number;
  className?: string;
}

/** A stable stack of text lines with a staggered skeleton index. */
export function SkeletonParagraph({
  lines = 3,
  widths = ['100%', '85%', '60%'],
  gap = 'gap-2',
  indexOffset = 0,
  className = '',
}: SkeletonParagraphProps): React.JSX.Element {
  return (
    <div className={`flex flex-col ${gap} ${className}`}>
      {Array.from({ length: lines }).map((_, i) => {
        const w = widths[i % widths.length] ?? '100%';
        return <SkeletonLine key={i} width={w} height={11} radius={1} index={indexOffset + i} />;
      })}
    </div>
  );
}
