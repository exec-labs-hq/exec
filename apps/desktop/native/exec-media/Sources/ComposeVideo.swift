import AVFoundation
import CoreGraphics
import CoreMedia
import Darwin
import Foundation

struct PlacedTransition {
    let kind: TransitionKind
    let startTicks: Int64
    let endTicks: Int64
    let outgoingClipIndex: Int
}

struct PlacedVisualClip {
    let item: VisualItem
    let compTrack: AVMutableCompositionTrack
    let naturalSize: CGSize
    let baseFitTransform: CGAffineTransform
    let fittedRenderRect: CGRect
    let startTicks: Int64
    let endTicks: Int64
    let transition: PlacedTransition?
}

struct PlacedOverlay {
    let compTrack: AVMutableCompositionTrack
    let transform: CGAffineTransform
    let startTicks: Int64
    let endTicks: Int64
    let zOrder: Int?
}

enum ComposeVideo {
    static func buildTracks(
        into composition: AVMutableComposition,
        spec: ExportSpec,
        stillsDir: URL,
        stillCache: inout [String: AVURLAsset],
        assetStore: inout [AVURLAsset]
    ) throws -> (clipsByTrack: [Int: [PlacedVisualClip]], overlays: [PlacedOverlay], tracks: [AVMutableCompositionTrack]) {
        let fps = spec.settings.fps
        let renderSize = CGSize(width: spec.settings.width, height: spec.settings.height)
        let ticksPerFrame = Int64(Compose.timescale) / Int64(fps)

        var grouped: [Int: [VisualItem]] = [:]
        for item in spec.visual { grouped[item.track, default: []].append(item) }

        var clipsByTrack: [Int: [PlacedVisualClip]] = [:]
        var allTracks: [AVMutableCompositionTrack] = []

        for trackIdx in grouped.keys.sorted() {
            let sorted = (grouped[trackIdx] ?? []).sorted {
                ($0.startF, $0.durF, $0.id) < ($1.startF, $1.durF, $1.id)
            }
            var pairTracks: [AVMutableCompositionTrack?] = [nil, nil]
            var placedList: [PlacedVisualClip] = []

            for (clipIdx, item) in sorted.enumerated() {
                try Cancel.check()
                let slot = clipIdx % 2
                let compTrack: AVMutableCompositionTrack
                if let existing = pairTracks[slot] {
                    compTrack = existing
                } else {
                    guard let created = composition.addMutableTrack(
                        withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid
                    ) else {
                        throw HelperError(code: .exportFailed, message: "Could not allocate composition video track.")
                    }
                    pairTracks[slot] = created; allTracks.append(created); compTrack = created
                }

                let startTicks = Int64(item.startF) * ticksPerFrame
                let durTicks = Int64(item.durF) * ticksPerFrame
                let endTicks = startTicks + durTicks
                let timelineStart = CMTime(value: startTicks, timescale: Compose.timescale)
                let timelineDur = CMTime(value: durTicks, timescale: Compose.timescale)

                let natSize: CGSize
                let fitGeom: (transform: CGAffineTransform, fittedRect: CGRect)

                switch item.kind {
                case .video:
                    let (asset, srcTrack) = try loadSourceVideoTrack(item: item, roots: spec.roots)
                    assetStore.append(asset)
                    try insertVideoSegment(
                        item: item, srcTrack: srcTrack, asset: asset, into: compTrack,
                        at: timelineStart, targetDur: timelineDur, fps: fps
                    )
                    natSize = srcTrack.naturalSize
                    fitGeom = fitGeometry(
                        naturalSize: natSize, preferredTransform: srcTrack.preferredTransform,
                        renderSize: renderSize, fit: item.fit
                    )
                case .image:
                    let stillAsset = try ComposeStills.prepareStillAsset(
                        item: item, roots: spec.roots, stillsDir: stillsDir,
                        renderSize: renderSize, fps: fps, cache: &stillCache
                    )
                    guard let stillTrack = stillAsset.tracks(withMediaType: .video).first else {
                        throw HelperError(code: .corruptMedia, message: "Still clip '\(item.id)' had no video track.")
                    }
                    let oneDur = stillTrack.timeRange.duration
                    try compTrack.insertTimeRange(CMTimeRange(start: .zero, duration: oneDur), of: stillTrack, at: timelineStart)
                    compTrack.scaleTimeRange(CMTimeRange(start: timelineStart, duration: oneDur), toDuration: timelineDur)
                    natSize = renderSize
                    fitGeom = (.identity, CGRect(origin: .zero, size: renderSize))
                }

                var placedTr: PlacedTransition? = nil
                if let tr = item.transitionIn, clipIdx > 0 {
                    let prev = placedList[clipIdx - 1]
                    let trEnd = min(endTicks, min(prev.endTicks, startTicks + Int64(tr.frames) * ticksPerFrame))
                    if trEnd > startTicks {
                        placedTr = PlacedTransition(
                            kind: tr.kind, startTicks: startTicks, endTicks: trEnd, outgoingClipIndex: clipIdx - 1
                        )
                    }
                }
                placedList.append(PlacedVisualClip(
                    item: item, compTrack: compTrack, naturalSize: natSize,
                    baseFitTransform: fitGeom.transform, fittedRenderRect: fitGeom.fittedRect,
                    startTicks: startTicks, endTicks: endTicks, transition: placedTr
                ))
            }
            clipsByTrack[trackIdx] = placedList
        }

        let overlays = try buildOverlayTracks(
            into: composition, spec: spec, renderSize: renderSize,
            ticksPerFrame: ticksPerFrame, allTracks: &allTracks, assetStore: &assetStore
        )
        return (clipsByTrack, overlays, allTracks)
    }

    static func fitGeometry(
        naturalSize: CGSize, preferredTransform: CGAffineTransform, renderSize: CGSize, fit: FitMode
    ) -> (transform: CGAffineTransform, fittedRect: CGRect) {
        let rect = CGRect(origin: .zero, size: naturalSize).applying(preferredTransform)
        let dispW = max(1.0, abs(rect.width))
        let dispH = max(1.0, abs(rect.height))
        let scale = (fit == .cover) ? max(renderSize.width / dispW, renderSize.height / dispH)
                                    : min(renderSize.width / dispW, renderSize.height / dispH)
        let fittedW = dispW * scale
        let fittedH = dispH * scale
        let dx = (renderSize.width - fittedW) * 0.5
        let dy = (renderSize.height - fittedH) * 0.5
        let full = preferredTransform
            .concatenating(CGAffineTransform(translationX: -rect.minX, y: -rect.minY))
            .concatenating(CGAffineTransform(scaleX: scale, y: scale))
            .concatenating(CGAffineTransform(translationX: dx, y: dy))
        let visible = CGRect(x: max(0, dx), y: max(0, dy), width: min(renderSize.width, fittedW), height: min(renderSize.height, fittedH))
        return (full, visible)
    }

    private static func loadSourceVideoTrack(item: VisualItem, roots: [String]) throws -> (AVURLAsset, AVAssetTrack) {
        let url = try Roots.validateInputPath(item.path, roots: roots)
        var st = stat()
        guard stat(url.path, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG, st.st_size > 0 else {
            throw HelperError(code: .corruptMedia, message: "Source video for clip '\(item.id)' could not be read.")
        }
        let asset: AVURLAsset
        do { asset = try Probe.loadAVAssetValues(url: url, treatLoadFailAsCorrupt: true) }
        catch let err as HelperError where err.code == .cancelled || err.code == .notEnoughMemory { throw err }
        catch { throw HelperError(code: .corruptMedia, message: "Source video for clip '\(item.id)' could not be parsed.") }
        guard let vTrack = asset.tracks(withMediaType: .video).first else {
            throw HelperError(code: .corruptMedia, message: "Source for clip '\(item.id)' has no video track.")
        }
        if Probe.codecFourCC(track: vTrack)?.lowercased() == "av01" { throw HelperError.unsupportedFormat() }
        guard asset.isPlayable else {
            throw HelperError(code: .corruptMedia, message: "Source video for clip '\(item.id)' is not playable.")
        }
        return (asset, vTrack)
    }

    private static func insertVideoSegment(
        item: VisualItem, srcTrack: AVAssetTrack, asset: AVURLAsset,
        into compTrack: AVMutableCompositionTrack, at timelineStart: CMTime, targetDur: CMTime, fps: Int
    ) throws {
        _ = asset
        let reqEndSec = Double(item.inMs) / 1000.0 + (Double(item.durF) / Double(fps)) * item.speed
        let trackEnd = srcTrack.timeRange.start + srcTrack.timeRange.duration
        let trackEndSec = trackEnd.isValid && !trackEnd.isIndefinite ? trackEnd.seconds : 0.0
        guard trackEndSec > 0.0, reqEndSec <= trackEndSec + max(1.5 / Double(fps), 0.04) else {
            throw HelperError(code: .corruptMedia, message: "Source media for clip '\(item.id)' is shorter than the requested range.")
        }
        let isUnitSpeed = abs(item.speed - 1.0) <= 1e-6
        let srcStart = CMTime(value: Int64(item.inMs) * 240, timescale: Compose.timescale)
        let reqSrcDur = isUnitSpeed
            ? targetDur
            : CMTime(value: max(1, Int64(round(Double(targetDur.value) * item.speed))), timescale: Compose.timescale)
        let clampedEnd = CMTimeMinimum(trackEnd, srcStart + reqSrcDur)
        let insertDur = clampedEnd - srcStart
        guard insertDur.isValid && insertDur > .zero else {
            throw HelperError(code: .corruptMedia, message: "Source media for clip '\(item.id)' has no frames in range.")
        }
        do { try compTrack.insertTimeRange(CMTimeRange(start: srcStart, duration: insertDur), of: srcTrack, at: timelineStart) }
        catch { throw HelperError(code: .corruptMedia, message: "Could not insert video segment for clip '\(item.id)'.") }
        if !isUnitSpeed {
            if insertDur != targetDur {
                compTrack.scaleTimeRange(CMTimeRange(start: timelineStart, duration: insertDur), toDuration: targetDur)
            }
        } else if insertDur < targetDur {
            let remDur = targetDur - insertDur
            let minFrameDur = srcTrack.minFrameDuration
            let step = (minFrameDur.isValid && !minFrameDur.isIndefinite && minFrameDur > .zero)
                ? minFrameDur
                : CMTime(value: 1, timescale: Int32(fps))
            let holdSrcDur = CMTimeMinimum(insertDur, CMTimeMaximum(CMTime(value: 1, timescale: Compose.timescale), step))
            let holdSrcStart = clampedEnd - holdSrcDur
            let holdAt = timelineStart + insertDur
            do {
                try compTrack.insertTimeRange(CMTimeRange(start: holdSrcStart, duration: holdSrcDur), of: srcTrack, at: holdAt)
                compTrack.scaleTimeRange(CMTimeRange(start: holdAt, duration: holdSrcDur), toDuration: remDur)
            } catch {
                compTrack.scaleTimeRange(CMTimeRange(start: timelineStart, duration: insertDur), toDuration: targetDur)
            }
        }
    }

    private static func buildOverlayTracks(
        into composition: AVMutableComposition, spec: ExportSpec, renderSize: CGSize,
        ticksPerFrame: Int64, allTracks: inout [AVMutableCompositionTrack], assetStore: inout [AVURLAsset]
    ) throws -> [PlacedOverlay] {
        guard !spec.overlays.isEmpty else { return [] }
        let allowedRoots = spec.roots + [spec.jobDir]
        var lanes: [(track: AVMutableCompositionTrack, lastEnd: Int64)] = []
        var placed: [PlacedOverlay] = []

        for (idx, ov) in spec.overlays.enumerated() {
            try Cancel.check()
            let url = try Roots.validateInputPath(ov.file, roots: allowedRoots)
            var st = stat()
            guard stat(url.path, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG, st.st_size > 0 else {
                throw HelperError(code: .corruptMedia, message: "Overlay file '\(idx)' could not be read.")
            }
            let asset = try Probe.loadAVAssetValues(url: url, treatLoadFailAsCorrupt: true)
            assetStore.append(asset)
            guard let srcTrack = asset.tracks(withMediaType: .video).first else {
                throw HelperError(code: .corruptMedia, message: "Overlay file '\(idx)' has no video track.")
            }
            let startTicks = Int64(ov.startF) * ticksPerFrame
            let endTicks = Int64(ov.endF) * ticksPerFrame
            let targetDur = CMTime(value: endTicks - startTicks, timescale: Compose.timescale)
            let availDur = srcTrack.timeRange.duration
            guard availDur > .zero, availDur.seconds + max(1.5 / Double(spec.settings.fps), 0.04) >= targetDur.seconds else {
                throw HelperError(code: .corruptMedia, message: "Overlay file '\(idx)' is shorter than requested span.")
            }
            let compTrack: AVMutableCompositionTrack
            if let rIdx = lanes.firstIndex(where: { $0.lastEnd <= startTicks }) {
                compTrack = lanes[rIdx].track; lanes[rIdx].lastEnd = endTicks
            } else {
                guard let created = composition.addMutableTrack(
                    withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid
                ) else { throw HelperError(code: .exportFailed, message: "Could not allocate overlay track.") }
                allTracks.append(created); lanes.append((created, endTicks)); compTrack = created
            }
            let insertDur = CMTimeMinimum(availDur, targetDur)
            let startTime = CMTime(value: startTicks, timescale: Compose.timescale)
            try compTrack.insertTimeRange(CMTimeRange(start: .zero, duration: insertDur), of: srcTrack, at: startTime)
            if insertDur != targetDur {
                compTrack.scaleTimeRange(CMTimeRange(start: startTime, duration: insertDur), toDuration: targetDur)
            }
            let fit = fitGeometry(naturalSize: srcTrack.naturalSize, preferredTransform: srcTrack.preferredTransform, renderSize: renderSize, fit: .contain)
            placed.append(PlacedOverlay(compTrack: compTrack, transform: fit.transform, startTicks: startTicks, endTicks: endTicks, zOrder: ov.zOrder))
        }
        return placed
    }
}
