import AVFoundation
import CoreGraphics
import CoreMedia
import Foundation
import ImageIO

enum DerivePoster {
    private static let posterMaxWidth = 480
    private static let posterQuality = 0.8

    static func runPoster(inputURL: URL, outURL: URL, progress: ProgressWriter) throws -> DeriveResult {
        try Cancel.check()
        if let image = try decodeStillImage(url: inputURL, maxWidth: posterMaxWidth) {
            progress.emit(phase: .derive, pct: 70)
            let data = try Derive.encodeImage(image, uti: "public.jpeg", quality: posterQuality)
            try Cancel.check()
            try Outcome.writeAtomic(data, to: outURL.path)
            return DeriveResult(
                outputs: [DeriveOutput(file: outURL.path, bytes: data.count)],
                meta: ["recipe": "poster-v1", "width": image.width, "height": image.height]
            )
        }

        let asset = try Derive.loadAsset(url: inputURL)
        guard let videoTrack = asset.tracks(withMediaType: .video).first else {
            throw HelperError(code: .noVideoTrack, message: "Source has no video track.")
        }
        let durSec = asset.duration.isValid && !asset.duration.isIndefinite ? max(0.0, asset.duration.seconds) : 0.0
        let targetSec = min(1.0, durSec / 2.0)
        progress.emit(phase: .derive, pct: 25)

        let image = try extractVideoFrame(
            asset: asset, videoTrack: videoTrack,
            time: CMTime(seconds: targetSec, preferredTimescale: 600),
            maxWidth: posterMaxWidth,
            beforeTol: CMTime(seconds: 0.1, preferredTimescale: 600),
            afterTol: CMTime(seconds: 0.1, preferredTimescale: 600)
        )
        progress.emit(phase: .derive, pct: 80)
        let data = try Derive.encodeImage(image, uti: "public.jpeg", quality: posterQuality)
        try Cancel.check()
        try Outcome.writeAtomic(data, to: outURL.path)
        return DeriveResult(
            outputs: [DeriveOutput(file: outURL.path, bytes: data.count)],
            meta: ["recipe": "poster-v1", "width": image.width, "height": image.height]
        )
    }

    static func runFrame(_ request: FrameRequest) throws -> FrameResult {
        try Cancel.check()
        let inputURL = try Derive.validateRegularInput(request.path, roots: request.roots)
        let outURL = try Roots.validateOutputPath(request.out, allowedDirs: request.allowedOutputDirs)
        try Derive.ensureParentDir(of: outURL)
        try Cancel.check()

        if let still = try decodeStillImage(url: inputURL, maxWidth: request.maxWidth) {
            let pngData = try Derive.encodeImage(still, uti: "public.png", quality: nil)
            try Cancel.check()
            try Outcome.writeAtomic(pngData, to: outURL.path)
            return FrameResult(file: outURL.path, width: still.width, height: still.height)
        }

        let asset = try Derive.loadAsset(url: inputURL)
        guard let videoTrack = asset.tracks(withMediaType: .video).first else {
            throw HelperError(code: .noVideoTrack, message: "Source has no video track.")
        }
        let durSec = asset.duration.isValid && !asset.duration.isIndefinite ? max(0.0, asset.duration.seconds) : 0.0
        let frameStep = videoTrack.nominalFrameRate > 0 ? (1.0 / Double(videoTrack.nominalFrameRate)) : (1.0 / 30.0)
        let target: CMTime
        switch request.position {
        case .first:
            target = .zero
        case .last:
            target = CMTime(seconds: max(0.0, durSec - max(frameStep, 0.001)), preferredTimescale: 600)
        case .atMs(let ms):
            let clamped = durSec > 0 ? min(Double(ms) / 1000.0, max(0.0, durSec - 0.001)) : 0.0
            target = CMTime(seconds: clamped, preferredTimescale: 600)
        }

        let image = try extractVideoFrame(
            asset: asset, videoTrack: videoTrack,
            time: target, maxWidth: request.maxWidth,
            beforeTol: .zero, afterTol: .zero
        )
        let pngData = try Derive.encodeImage(image, uti: "public.png", quality: nil)
        try Cancel.check()
        try Outcome.writeAtomic(pngData, to: outURL.path)
        return FrameResult(file: outURL.path, width: image.width, height: image.height)
    }

    private static func decodeStillImage(url: URL, maxWidth: Int?) throws -> CGImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              CGImageSourceGetType(source) != nil else {
            return nil
        }
        guard CGImageSourceGetCount(source) > 0,
              CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete,
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let rawW = props[kCGImagePropertyPixelWidth] as? Int,
              let rawH = props[kCGImagePropertyPixelHeight] as? Int,
              rawW > 0, rawH > 0 else {
            throw HelperError(code: .corruptMedia, message: "Image file could not be read.")
        }
        let orient = props[kCGImagePropertyOrientation] as? Int ?? 1
        let swapped = orient >= 5 && orient <= 8
        let target = scaledDimensions(width: swapped ? rawH : rawW, height: swapped ? rawW : rawH, maxWidth: maxWidth)

        let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(target.width, target.height),
        ]
        guard let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, opts as CFDictionary) else {
            throw HelperError(code: .corruptMedia, message: "Image file is damaged.")
        }
        if thumb.width != target.width || thumb.height != target.height {
            return try Derive.scaleImage(thumb, width: target.width, height: target.height)
        }
        return thumb
    }

    private static func extractVideoFrame(
        asset: AVURLAsset, videoTrack: AVAssetTrack, time: CMTime,
        maxWidth: Int?, beforeTol: CMTime, afterTol: CMTime
    ) throws -> CGImage {
        try Cancel.check()
        let (dispW, dispH) = Derive.displaySize(of: videoTrack)
        let target = scaledDimensions(width: dispW, height: dispH, maxWidth: maxWidth)

        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        if target.width < dispW || target.height < dispH {
            let maxDim = CGFloat(max(target.width, target.height))
            generator.maximumSize = CGSize(width: maxDim, height: maxDim)
        }
        generator.requestedTimeToleranceBefore = beforeTol
        generator.requestedTimeToleranceAfter = afterTol

        let rawImage: CGImage = try autoreleasepool {
            do {
                return try generator.copyCGImage(at: time, actualTime: nil)
            } catch {
                try Cancel.check()
                generator.requestedTimeToleranceBefore = .positiveInfinity
                generator.requestedTimeToleranceAfter = CMTime(seconds: 0.5, preferredTimescale: 600)
                do {
                    return try generator.copyCGImage(at: time, actualTime: nil)
                } catch {
                    throw HelperError(code: .corruptMedia, message: "Could not extract video frame.")
                }
            }
        }
        try Cancel.check()
        if rawImage.width != target.width || rawImage.height != target.height {
            return try Derive.scaleImage(rawImage, width: target.width, height: target.height)
        }
        return rawImage
    }

    private static func scaledDimensions(width: Int, height: Int, maxWidth: Int?) -> (width: Int, height: Int) {
        guard let limit = maxWidth, width > limit else { return (width, height) }
        let scaledH = max(1, Int(round(Double(height) * Double(limit) / Double(width))))
        return (limit, scaledH)
    }
}
