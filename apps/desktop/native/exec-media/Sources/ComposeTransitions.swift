import AVFoundation
import CoreGraphics
import CoreMedia
import Foundation

enum ComposeTransitions {
    static func buildInstructions(
        clipsByTrack: [Int: [PlacedVisualClip]],
        overlays: [PlacedOverlay],
        totalDurationTicks: Int64,
        renderSize: CGSize,
        fallbackTrack: AVMutableCompositionTrack? = nil
    ) -> [AVMutableVideoCompositionInstruction] {
        let cuts = collectCutPoints(
            clipsByTrack: clipsByTrack, overlays: overlays,
            totalDurationTicks: totalDurationTicks, renderWidth: renderSize.width
        )
        var instructions: [AVMutableVideoCompositionInstruction] = []
        instructions.reserveCapacity(max(1, cuts.count - 1))

        let maxVisualTrack = clipsByTrack.keys.max()

        for idx in 0..<(cuts.count - 1) {
            let t0 = cuts[idx]
            let t1 = cuts[idx + 1]
            if t1 <= t0 { continue }
            let sliceRange = CMTimeRange(
                start: CMTime(value: t0, timescale: Compose.timescale),
                end: CMTime(value: t1, timescale: Compose.timescale)
            )
            var layers: [AVMutableVideoCompositionLayerInstruction] = []

            func appendOverlay(_ ov: PlacedOverlay) {
                let li = AVMutableVideoCompositionLayerInstruction(assetTrack: ov.compTrack)
                li.setTransform(ov.transform, at: sliceRange.start)
                layers.append(li)
            }

            let activeOverlays = overlays.reversed().filter { $0.startTicks <= t0 && $0.endTicks >= t1 }
            if let maxTrack = maxVisualTrack {
                for ov in activeOverlays where ov.zOrder == nil || ov.zOrder! > maxTrack {
                    appendOverlay(ov)
                }
                for trackIdx in (0...maxTrack).reversed() {
                    if let clips = clipsByTrack[trackIdx] {
                        let activeIndices = clips.indices.filter { clips[$0].startTicks <= t0 && clips[$0].endTicks >= t1 }
                        if activeIndices.count >= 2 {
                            let inIdx = activeIndices.last!
                            let incoming = clips[inIdx]
                            if let tr = incoming.transition,
                               activeIndices.contains(tr.outgoingClipIndex),
                               t0 >= tr.startTicks && t1 <= tr.endTicks {
                                let outgoing = clips[tr.outgoingClipIndex]
                                layers.append(contentsOf: buildTransitionPair(
                                    outgoing: outgoing, incoming: incoming, transition: tr,
                                    t0: t0, t1: t1, sliceRange: sliceRange, renderSize: renderSize
                                ))
                            } else {
                                layers.append(buildSingleLayer(
                                    clip: clips[inIdx], t0: t0, t1: t1, sliceRange: sliceRange, renderSize: renderSize
                                ))
                            }
                        } else if let onlyIdx = activeIndices.last {
                            layers.append(buildSingleLayer(
                                clip: clips[onlyIdx], t0: t0, t1: t1, sliceRange: sliceRange, renderSize: renderSize
                            ))
                        }
                    }
                    for ov in activeOverlays where ov.zOrder == trackIdx {
                        appendOverlay(ov)
                    }
                }
            } else {
                for ov in activeOverlays where ov.zOrder == nil { appendOverlay(ov) }
                for z in (0...4).reversed() {
                    for ov in activeOverlays where ov.zOrder == z { appendOverlay(ov) }
                }
                if let fb = fallbackTrack {
                    let li = AVMutableVideoCompositionLayerInstruction(assetTrack: fb)
                    li.setTransform(.identity, at: sliceRange.start)
                    layers.append(li)
                }
            }

            let inst = AVMutableVideoCompositionInstruction()
            inst.timeRange = sliceRange
            inst.enablePostProcessing = false
            inst.layerInstructions = layers
            instructions.append(inst)
        }
        return instructions
    }

    private static func collectCutPoints(
        clipsByTrack: [Int: [PlacedVisualClip]],
        overlays: [PlacedOverlay],
        totalDurationTicks: Int64,
        renderWidth: CGFloat
    ) -> [Int64] {
        var set: Set<Int64> = [0, totalDurationTicks]
        func addClamped(_ tick: Int64) {
            if tick > 0 && tick < totalDurationTicks { set.insert(tick) }
        }
        for ov in overlays {
            addClamped(ov.startTicks)
            addClamped(ov.endTicks)
        }
        for clips in clipsByTrack.values {
            for clip in clips {
                addClamped(clip.startTicks)
                addClamped(clip.endTicks)
                guard let tr = clip.transition else { continue }
                addClamped(tr.startTicks)
                addClamped(tr.endTicks)
                if tr.kind == .fadeBlack {
                    addClamped((tr.startTicks + tr.endTicks) / 2)
                } else if (tr.kind == .wipeLeft || tr.kind == .wipeRight), renderWidth > 0 {
                    let outgoing = clips[tr.outgoingClipIndex]
                    let fitRect = outgoing.fittedRenderRect
                    if fitRect.minX > 0.5 || fitRect.maxX < renderWidth - 0.5 {
                        let span = Double(tr.endTicks - tr.startTicks)
                        let fMin = Double(fitRect.minX / renderWidth)
                        let fMax = Double(fitRect.maxX / renderWidth)
                        if tr.kind == .wipeLeft {
                            addClamped(tr.startTicks + Int64(round(span * (1.0 - fMax))))
                            addClamped(tr.startTicks + Int64(round(span * (1.0 - fMin))))
                        } else {
                            addClamped(tr.startTicks + Int64(round(span * fMin)))
                            addClamped(tr.startTicks + Int64(round(span * fMax)))
                        }
                    }
                }
            }
        }
        return set.sorted()
    }

    private static func clipBaseTransform(
        clip: PlacedVisualClip, at tick: Int64, renderSize: CGSize
    ) -> CGAffineTransform {
        guard clip.item.stillMotion != .none else { return clip.baseFitTransform }
        let dur = max(1, clip.endTicks - clip.startTicks)
        let u = Double(tick - clip.startTicks) / Double(dur)
        return clip.baseFitTransform.concatenating(
            ComposeStills.motionTransform(kind: clip.item.stillMotion, progress: u, renderSize: renderSize)
        )
    }

    private static func buildSingleLayer(
        clip: PlacedVisualClip, t0: Int64, t1: Int64, sliceRange: CMTimeRange, renderSize: CGSize
    ) -> AVMutableVideoCompositionLayerInstruction {
        let li = AVMutableVideoCompositionLayerInstruction(assetTrack: clip.compTrack)
        if clip.item.stillMotion == .none {
            li.setTransform(clip.baseFitTransform, at: sliceRange.start)
        } else {
            let startT = clipBaseTransform(clip: clip, at: t0, renderSize: renderSize)
            let endT = clipBaseTransform(clip: clip, at: t1, renderSize: renderSize)
            li.setTransformRamp(fromStart: startT, toEnd: endT, timeRange: sliceRange)
        }
        return li
    }

    private static func buildTransitionPair(
        outgoing: PlacedVisualClip, incoming: PlacedVisualClip, transition: PlacedTransition,
        t0: Int64, t1: Int64, sliceRange: CMTimeRange, renderSize: CGSize
    ) -> [AVMutableVideoCompositionLayerInstruction] {
        let trSpan = Double(max(1, transition.endTicks - transition.startTicks))
        let p0 = min(1.0, max(0.0, Double(t0 - transition.startTicks) / trSpan))
        let p1 = min(1.0, max(0.0, Double(t1 - transition.startTicks) / trSpan))
        let w = renderSize.width
        let h = renderSize.height

        switch transition.kind {
        case .dissolve:
            let outLayer = buildSingleLayer(clip: outgoing, t0: t0, t1: t1, sliceRange: sliceRange, renderSize: renderSize)
            outLayer.setOpacityRamp(fromStartOpacity: Float(1.0 - p0), toEndOpacity: Float(1.0 - p1), timeRange: sliceRange)
            let inLayer = buildSingleLayer(clip: incoming, t0: t0, t1: t1, sliceRange: sliceRange, renderSize: renderSize)
            return [outLayer, inLayer]

        case .fadeBlack:
            let midTicks = (transition.startTicks + transition.endTicks) / 2
            if t1 <= midTicks {
                let outLayer = buildSingleLayer(clip: outgoing, t0: t0, t1: t1, sliceRange: sliceRange, renderSize: renderSize)
                let op0 = Float(max(0.0, 1.0 - p0 * 2.0))
                let op1 = Float(max(0.0, 1.0 - p1 * 2.0))
                outLayer.setOpacityRamp(fromStartOpacity: op0, toEndOpacity: op1, timeRange: sliceRange)
                return [outLayer]
            } else {
                let inLayer = buildSingleLayer(clip: incoming, t0: t0, t1: t1, sliceRange: sliceRange, renderSize: renderSize)
                let op0 = Float(min(1.0, max(0.0, (p0 - 0.5) * 2.0)))
                let op1 = Float(min(1.0, max(0.0, (p1 - 0.5) * 2.0)))
                inLayer.setOpacityRamp(fromStartOpacity: op0, toEndOpacity: op1, timeRange: sliceRange)
                return [inLayer]
            }

        case .slideLeft:
            let outLayer = AVMutableVideoCompositionLayerInstruction(assetTrack: outgoing.compTrack)
            let outT0 = clipBaseTransform(clip: outgoing, at: t0, renderSize: renderSize)
                .concatenating(CGAffineTransform(translationX: -CGFloat(p0) * w, y: 0))
            let outT1 = clipBaseTransform(clip: outgoing, at: t1, renderSize: renderSize)
                .concatenating(CGAffineTransform(translationX: -CGFloat(p1) * w, y: 0))
            outLayer.setTransformRamp(fromStart: outT0, toEnd: outT1, timeRange: sliceRange)

            let inLayer = AVMutableVideoCompositionLayerInstruction(assetTrack: incoming.compTrack)
            let inT0 = clipBaseTransform(clip: incoming, at: t0, renderSize: renderSize)
                .concatenating(CGAffineTransform(translationX: CGFloat(1.0 - p0) * w, y: 0))
            let inT1 = clipBaseTransform(clip: incoming, at: t1, renderSize: renderSize)
                .concatenating(CGAffineTransform(translationX: CGFloat(1.0 - p1) * w, y: 0))
            inLayer.setTransformRamp(fromStart: inT0, toEnd: inT1, timeRange: sliceRange)
            return [outLayer, inLayer]

        case .slideRight:
            let outLayer = AVMutableVideoCompositionLayerInstruction(assetTrack: outgoing.compTrack)
            let outT0 = clipBaseTransform(clip: outgoing, at: t0, renderSize: renderSize)
                .concatenating(CGAffineTransform(translationX: CGFloat(p0) * w, y: 0))
            let outT1 = clipBaseTransform(clip: outgoing, at: t1, renderSize: renderSize)
                .concatenating(CGAffineTransform(translationX: CGFloat(p1) * w, y: 0))
            outLayer.setTransformRamp(fromStart: outT0, toEnd: outT1, timeRange: sliceRange)

            let inLayer = AVMutableVideoCompositionLayerInstruction(assetTrack: incoming.compTrack)
            let inT0 = clipBaseTransform(clip: incoming, at: t0, renderSize: renderSize)
                .concatenating(CGAffineTransform(translationX: -CGFloat(1.0 - p0) * w, y: 0))
            let inT1 = clipBaseTransform(clip: incoming, at: t1, renderSize: renderSize)
                .concatenating(CGAffineTransform(translationX: -CGFloat(1.0 - p1) * w, y: 0))
            inLayer.setTransformRamp(fromStart: inT0, toEnd: inT1, timeRange: sliceRange)
            return [outLayer, inLayer]

        case .wipeLeft, .wipeRight:
            let inLayer = buildSingleLayer(clip: incoming, t0: t0, t1: t1, sliceRange: sliceRange, renderSize: renderSize)
            let outLayer = buildSingleLayer(clip: outgoing, t0: t0, t1: t1, sliceRange: sliceRange, renderSize: renderSize)
            let inv0 = clipBaseTransform(clip: outgoing, at: t0, renderSize: renderSize).inverted()
            let inv1 = clipBaseTransform(clip: outgoing, at: t1, renderSize: renderSize).inverted()
            let natBounds = CGRect(origin: .zero, size: outgoing.naturalSize)

            let r0: CGRect
            let r1: CGRect
            if transition.kind == .wipeLeft {
                r0 = CGRect(x: 0, y: 0, width: w * CGFloat(1.0 - p0), height: h)
                r1 = CGRect(x: 0, y: 0, width: w * CGFloat(1.0 - p1), height: h)
            } else {
                r0 = CGRect(x: w * CGFloat(p0), y: 0, width: w * CGFloat(1.0 - p0), height: h)
                r1 = CGRect(x: w * CGFloat(p1), y: 0, width: w * CGFloat(1.0 - p1), height: h)
            }
            let c0 = clampRectToBounds(r0.applying(inv0), bounds: natBounds)
            let c1 = clampRectToBounds(r1.applying(inv1), bounds: natBounds)
            outLayer.setCropRectangleRamp(fromStartCropRectangle: c0, toEndCropRectangle: c1, timeRange: sliceRange)
            return [outLayer, inLayer]
        }
    }

    private static func clampRectToBounds(_ rect: CGRect, bounds: CGRect) -> CGRect {
        let minX = min(max(rect.minX, bounds.minX), bounds.maxX)
        let maxX = min(max(rect.maxX, bounds.minX), bounds.maxX)
        let minY = min(max(rect.minY, bounds.minY), bounds.maxY)
        let maxY = min(max(rect.maxY, bounds.minY), bounds.maxY)
        return CGRect(x: minX, y: minY, width: max(0, maxX - minX), height: max(0, maxY - minY))
    }
}
