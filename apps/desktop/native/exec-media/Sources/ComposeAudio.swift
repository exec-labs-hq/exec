import AVFoundation
import CoreMedia
import Darwin
import Foundation

enum ComposeAudio {
    static let maxLanes = 16

    static func allocateLanes(items: [AudioItem], fps: Int) throws -> [[AudioItem]] {
        _ = fps
        guard !items.isEmpty else { return [] }
        let sorted = items.sorted { a, b in
            if a.startF != b.startF { return a.startF < b.startF }
            if a.durF != b.durF { return a.durF < b.durF }
            return a.id < b.id
        }
        var lanes: [[AudioItem]] = []
        var laneEnds: [Int] = []
        for item in sorted {
            let endF = item.startF + item.durF
            if let idx = laneEnds.firstIndex(where: { $0 <= item.startF }) {
                lanes[idx].append(item)
                laneEnds[idx] = endF
            } else {
                guard lanes.count < maxLanes else {
                    throw HelperError(
                        code: .invalidRequest,
                        message: "Audio mix exceeds maximum of \(maxLanes) simultaneous audio lanes."
                    )
                }
                lanes.append([item])
                laneEnds.append(endF)
            }
        }
        return lanes
    }

    static func build(
        into composition: AVMutableComposition,
        items: [AudioItem],
        roots: [String],
        fps: Int,
        assetStore: inout [AVURLAsset]
    ) throws -> (tracks: [AVMutableCompositionTrack], mix: AVMutableAudioMix?) {
        guard !items.isEmpty else { return ([], nil) }
        let lanes = try allocateLanes(items: items, fps: fps)
        let ticksPerFrame = Int64(Compose.timescale) / Int64(fps)

        var compTracks: [AVMutableCompositionTrack] = []
        var mixParams: [AVMutableAudioMixInputParameters] = []

        for laneItems in lanes {
            try Cancel.check()
            guard let compTrack = composition.addMutableTrack(
                withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid
            ) else {
                throw HelperError(code: .exportFailed, message: "Could not allocate audio composition track.")
            }
            let params = AVMutableAudioMixInputParameters(track: compTrack)
            params.audioTimePitchAlgorithm = .spectral

            for item in laneItems {
                try Cancel.check()
                let (asset, srcTrack) = try loadAudioTrack(item: item, roots: roots, fps: fps)
                assetStore.append(asset)

                let startTicks = Int64(item.startF) * ticksPerFrame
                let durTicks = Int64(item.durF) * ticksPerFrame
                let timelineStart = CMTime(value: startTicks, timescale: Compose.timescale)
                let timelineDur = CMTime(value: durTicks, timescale: Compose.timescale)

                let isUnitSpeed = abs(item.speed - 1.0) <= 1e-6
                let srcStart = CMTime(value: Int64(item.inMs) * 240, timescale: Compose.timescale)
                let reqSrcDur = isUnitSpeed
                    ? timelineDur
                    : CMTime(value: max(1, Int64(round(Double(durTicks) * item.speed))), timescale: Compose.timescale)
                let trackEnd = srcTrack.timeRange.start + srcTrack.timeRange.duration
                let clampedEnd = CMTimeMinimum(trackEnd, srcStart + reqSrcDur)
                let insertDur = clampedEnd - srcStart
                guard insertDur.isValid && insertDur > .zero else {
                    throw HelperError(
                        code: .corruptMedia,
                        message: "Audio source for clip '\(item.id)' has no samples in the requested range."
                    )
                }
                do {
                    try compTrack.insertTimeRange(
                        CMTimeRange(start: srcStart, duration: insertDur), of: srcTrack, at: timelineStart
                    )
                } catch {
                    throw HelperError(code: .corruptMedia, message: "Could not insert audio clip '\(item.id)'.")
                }
                if !isUnitSpeed {
                    compTrack.scaleTimeRange(
                        CMTimeRange(start: timelineStart, duration: insertDur), toDuration: timelineDur
                    )
                } else if insertDur < timelineDur {
                    compTrack.insertEmptyTimeRange(
                        CMTimeRange(start: timelineStart + insertDur, duration: timelineDur - insertDur)
                    )
                }
                applyVolumePoints(item.points, startTicks: startTicks, durTicks: durTicks, to: params)
            }

            compTracks.append(compTrack)
            mixParams.append(params)
        }

        let mix = AVMutableAudioMix()
        mix.inputParameters = mixParams
        return (compTracks, mix)
    }

    private static func loadAudioTrack(item: AudioItem, roots: [String], fps: Int) throws -> (AVURLAsset, AVAssetTrack) {
        let url = try Roots.validateInputPath(item.path, roots: roots)
        var st = stat()
        guard stat(url.path, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG, st.st_size > 0 else {
            throw HelperError(code: .corruptMedia, message: "Audio source for clip '\(item.id)' could not be read.")
        }
        let asset: AVURLAsset
        do {
            asset = try Probe.loadAVAssetValues(url: url, treatLoadFailAsCorrupt: true)
        } catch let err as HelperError where err.code == .cancelled || err.code == .notEnoughMemory {
            throw err
        } catch {
            throw HelperError(code: .corruptMedia, message: "Audio source for clip '\(item.id)' could not be parsed.")
        }
        guard asset.isPlayable, let aTrack = asset.tracks(withMediaType: .audio).first else {
            throw HelperError(code: .corruptMedia, message: "Source for audio clip '\(item.id)' has no readable audio track.")
        }
        let reqEndSec = Double(item.inMs) / 1000.0 + (Double(item.durF) / Double(fps)) * item.speed
        let trackEnd = aTrack.timeRange.start + aTrack.timeRange.duration
        let availSec = trackEnd.isValid && !trackEnd.isIndefinite ? trackEnd.seconds : 0.0
        let tolSec = max(1.5 / Double(fps), 0.05)
        guard availSec > 0.0, reqEndSec <= availSec + tolSec else {
            throw HelperError(code: .corruptMedia, message: "Audio source for clip '\(item.id)' is shorter than the requested range.")
        }
        return (asset, aTrack)
    }

    private static func applyVolumePoints(
        _ points: [VolumePointSpec], startTicks: Int64, durTicks: Int64, to params: AVMutableAudioMixInputParameters
    ) {
        let endTicks = startTicks + durTicks
        let fullRange = CMTimeRange(
            start: CMTime(value: startTicks, timescale: Compose.timescale),
            end: CMTime(value: endTicks, timescale: Compose.timescale)
        )
        guard !points.isEmpty else {
            params.setVolumeRamp(fromStartVolume: 1.0, toEndVolume: 1.0, timeRange: fullRange)
            return
        }
        if points.count == 1 {
            let v = Float(min(3.98, max(0.0, points[0].v)))
            params.setVolumeRamp(fromStartVolume: v, toEndVolume: v, timeRange: fullRange)
            return
        }
        let mapped: [(tick: Int64, v: Float)] = points.map { pt in
            let rel = min(durTicks, max(0, Int64(round(pt.tMs * 240.0))))
            return (startTicks + rel, Float(min(3.98, max(0.0, pt.v))))
        }.sorted { $0.tick < $1.tick }

        if mapped[0].tick > startTicks {
            let preRange = CMTimeRange(
                start: CMTime(value: startTicks, timescale: Compose.timescale),
                end: CMTime(value: mapped[0].tick, timescale: Compose.timescale)
            )
            params.setVolumeRamp(fromStartVolume: mapped[0].v, toEndVolume: mapped[0].v, timeRange: preRange)
        }
        for i in 0..<(mapped.count - 1) {
            let a = mapped[i]
            let b = mapped[i + 1]
            if b.tick > a.tick {
                let segRange = CMTimeRange(
                    start: CMTime(value: a.tick, timescale: Compose.timescale),
                    end: CMTime(value: b.tick, timescale: Compose.timescale)
                )
                params.setVolumeRamp(fromStartVolume: a.v, toEndVolume: b.v, timeRange: segRange)
            } else {
                params.setVolume(b.v, at: CMTime(value: b.tick, timescale: Compose.timescale))
            }
        }
        if let last = mapped.last, last.tick < endTicks {
            let postRange = CMTimeRange(
                start: CMTime(value: last.tick, timescale: Compose.timescale),
                end: CMTime(value: endTicks, timescale: Compose.timescale)
            )
            params.setVolumeRamp(fromStartVolume: last.v, toEndVolume: last.v, timeRange: postRange)
        }
    }
}
