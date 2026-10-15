import type { CanvasKit, Canvas, Typeface } from 'canvaskit-wasm'

import type { FrameStats } from './frame/stats'
import { HudRenderer } from './hud-renderer'
import type { PhaseTimer } from './phase-timer'

export class HudController {
  private hud: HudRenderer | null = null
  private typeface: Typeface | null = null

  constructor(private ck: CanvasKit) {}

  setTypeface(typeface: Typeface): void {
    if (this.typeface === typeface) return
    const previous = this.typeface
    this.hud?.setTypeface(typeface)
    this.typeface = typeface
    previous?.delete()
  }

  draw(canvas: Canvas, stats: FrameStats, phases: PhaseTimer, showRulers: boolean): void {
    if (!this.hud) {
      this.hud = new HudRenderer(this.ck)
      if (this.typeface) this.hud.setTypeface(this.typeface)
    }
    this.hud.draw(canvas, stats, phases.averages, showRulers)
  }

  destroy(): void {
    this.hud?.destroy()
    this.hud = null
    const typeface = this.typeface
    this.typeface = null
    typeface?.delete()
  }
}
