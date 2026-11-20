export function penPressure(event: MouseEvent): number | undefined {
  const pen = event as Partial<PointerEvent>
  return pen.pointerType === 'pen' && typeof pen.pressure === 'number' && pen.pressure > 0 && pen.pressure <= 1
    ? pen.pressure
    : undefined
}
