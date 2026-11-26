import AVFoundation
import CoreGraphics
import CoreMedia
import Foundation

struct ComposedTimeline {
    let composition: AVMutableComposition
    let videoTracks: [AVMutableCompositionTrack]
    let videoComposition: AVMutableVideoComposition
    let audioTracks: [AVMutableCompositionTrack]
    let audioMix: AVMutableAudioMix?
    let retainedAssets: [AVURLAsset]
}

enum Compose {
    static let timescale: CMTimeScale = 240_000

    static func build(spec: ExportSpec, stillsDir: URL) throws -> ComposedTimeline {
        try Cancel.check()
        let fps = spec.settings.fps
        let renderSize = CGSize(width: spec.settings.width, height: spec.settings.height)
        let ticksPerFrame = Int64(timescale) / Int64(fps)
        let totalTicks = Int64(spec.durationF) * ticksPerFrame
        let totalDuration = CMTime(value: totalTicks, timescale: timescale)

        let composition = AVMutableComposition()
        var stillCache: [String: AVURLAsset] = [:]
        var retainedAssets: [AVURLAsset] = []

        let (clipsByTrack, overlays, initialTracks) = try ComposeVideo.buildTracks(
            into: composition, spec: spec, stillsDir: stillsDir,
            stillCache: &stillCache, assetStore: &retainedAssets
        )
        var videoTracks = initialTracks
        retainedAssets.append(contentsOf: stillCache.values)

        var fallbackTrack: AVMutableCompositionTrack? = nil
        if clipsByTrack.isEmpty {
            let blackAsset = try ComposeStills.prepareSolidBlackAsset(
                stillsDir: stillsDir, renderSize: renderSize, fps: fps
            )
            retainedAssets.append(blackAsset)
            guard let srcTrack = blackAsset.tracks(withMediaType: .video).first,
                  let created = composition.addMutableTrack(
                      withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid
                  ) else {
                throw HelperError(code: .exportFailed, message: "Could not initialize blank video track.")
            }
            let oneDur = srcTrack.timeRange.duration
            try created.insertTimeRange(CMTimeRange(start: .zero, duration: oneDur), of: srcTrack, at: .zero)
            created.scaleTimeRange(CMTimeRange(start: .zero, duration: oneDur), toDuration: totalDuration)
            videoTracks.append(created)
            fallbackTrack = created
        } else if let primary = videoTracks.first {
            let currentEnd = primary.timeRange.start + primary.timeRange.duration
            if currentEnd < totalDuration {
                primary.insertEmptyTimeRange(CMTimeRange(start: currentEnd, end: totalDuration))
            }
        }

        let instructions = ComposeTransitions.buildInstructions(
            clipsByTrack: clipsByTrack, overlays: overlays,
            totalDurationTicks: totalTicks, renderSize: renderSize, fallbackTrack: fallbackTrack
        )
        guard !instructions.isEmpty else {
            throw HelperError(code: .exportFailed, message: "Composition produced no video instructions.")
        }

        let vc = AVMutableVideoComposition()
        vc.instructions = instructions
        vc.frameDuration = CMTime(value: 1, timescale: Int32(fps))
        vc.renderSize = renderSize
        vc.colorPrimaries = AVVideoColorPrimaries_ITU_R_709_2
        vc.colorTransferFunction = AVVideoTransferFunction_ITU_R_709_2
        vc.colorYCbCrMatrix = AVVideoYCbCrMatrix_ITU_R_709_2

        let audioBuilt = try ComposeAudio.build(
            into: composition, items: spec.audio, roots: spec.roots,
            fps: fps, assetStore: &retainedAssets
        )

        return ComposedTimeline(
            composition: composition,
            videoTracks: videoTracks,
            videoComposition: vc,
            audioTracks: audioBuilt.tracks,
            audioMix: audioBuilt.mix,
            retainedAssets: retainedAssets
        )
    }
}
