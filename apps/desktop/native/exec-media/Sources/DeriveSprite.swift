import AVFoundation
import CoreGraphics
import CoreMedia
import Foundation

enum DeriveSprite {
    private static let tileWidth = 160
    private static let maxTiles = 120
    private static let jpegQuality = 0.78

    static func schedule(durationMs: Int) -> (timesSec: [Double], stepMs: Int) {
        let durSec = max(0.0, Double(durationMs) / 1000.0)
        guard durSec > 0 else { return ([0.0], 1000) }
        let stepSec = max(1, Int(ceil(durSec / Double(maxTiles))))
        let count = min(maxTiles, max(1, Int(ceil(durSec / Double(stepSec)))))
        let maxT = max(0.0, durSec - 0.001)
        let times = (0..<count).map { min(Double($0 * stepSec), maxT) }
        return (times, stepSec * 1000)
    }

    static func run(
        inputURL: URL, outURL: URL, allowedOutDirs: [String], progress: ProgressWriter
    ) throws -> DeriveResult {
        try Cancel.check()
        let jsonURL = outURL.deletingPathExtension().appendingPathExtension("json")
        _ = try Roots.validateOutputPath(jsonURL.path, allowedDirs: allowedOutDirs)

        let asset = try Derive.loadAsset(url: inputURL)
        guard let videoTrack = asset.tracks(withMediaType: .video).first else {
            throw HelperError(code: .noVideoTrack, message: "Source has no video track.")
        }
        let durSec = asset.duration.isValid && !asset.duration.isIndefinite ? max(0.0, asset.duration.seconds) : 0.0
        let durationMs = Int(round(durSec * 1000.0))
        let plan = schedule(durationMs: durationMs)
        let count = plan.timesSec.count
        let (dispW, dispH) = Derive.displaySize(of: videoTrack)
        let tileW = tileWidth
        let tileH = max(1, Int(round(Double(tileW) * Double(dispH) / Double(max(1, dispW)))))

        let stripW = count * tileW
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil, width: stripW, height: tileH, bitsPerComponent: 8, bytesPerRow: stripW * 4,
            space: cs, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ) else {
            throw HelperError(code: .internalError, message: "Could not allocate sprite canvas.")
        }
        ctx.setFillColor(red: 0, green: 0, blue: 0, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: stripW, height: tileH))
        ctx.interpolationQuality = .medium

        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        let maxDim = CGFloat(max(tileW, tileH))
        generator.maximumSize = CGSize(width: maxDim, height: maxDim)
        generator.requestedTimeToleranceBefore = CMTime(seconds: 0.25, preferredTimescale: 600)
        generator.requestedTimeToleranceAfter = CMTime(seconds: 0.25, preferredTimescale: 600)

        var cmTimes: [NSValue] = []
        var slotsByValue: [CMTimeValue: [Int]] = [:]
        for (idx, sec) in plan.timesSec.enumerated() {
            let cm = CMTime(value: CMTimeValue(round(sec * 600.0)), timescale: 600)
            cmTimes.append(NSValue(time: cm))
            slotsByValue[cm.value, default: []].append(idx)
        }

        let drawQueue = DispatchQueue(label: "exec-media.sprite.draw")
        let doneSem = DispatchSemaphore(value: 0)
        var remaining = count
        var completed = 0
        var drewAny = false
        var failedErr: Error?

        generator.generateCGImagesAsynchronously(forTimes: cmTimes) { reqTime, image, _, result, error in
            drawQueue.async {
                autoreleasepool {
                    let slot = slotsByValue[reqTime.value]?.isEmpty == false
                        ? slotsByValue[reqTime.value]!.removeFirst()
                        : nil
                    if Cancel.isCancelled {
                        generator.cancelAllCGImageGeneration()
                    } else if result == .succeeded, let img = image, let idx = slot {
                        ctx.draw(img, in: CGRect(x: idx * tileW, y: 0, width: tileW, height: tileH))
                        drewAny = true
                    } else if result == .failed && failedErr == nil {
                        failedErr = error
                    }
                    completed += 1
                    progress.emit(phase: .derive, pct: (completed * 90) / max(1, count))
                    remaining -= 1
                    if remaining <= 0 { doneSem.signal() }
                }
            }
        }

        while doneSem.wait(timeout: .now() + .milliseconds(50)) == .timedOut {
            if Cancel.isCancelled {
                generator.cancelAllCGImageGeneration()
            }
        }
        try Cancel.check()
        guard drewAny else {
            if failedErr != nil {
                throw HelperError(code: .corruptMedia, message: "Could not render sprite tiles.")
            }
            throw HelperError(code: .corruptMedia, message: "No video frames available for sprite.")
        }

        guard let stripImage = ctx.makeImage() else {
            throw HelperError(code: .internalError, message: "Could not finalize sprite image.")
        }
        let jpgData = try Derive.encodeImage(stripImage, uti: "public.jpeg", quality: jpegQuality)
        let meta: [String: Any] = [
            "count": count,
            "tileW": tileW,
            "tileH": tileH,
            "stepMs": plan.stepMs,
        ]
        let jsonData = try JSONSerialization.data(withJSONObject: meta, options: [.sortedKeys])
        try Cancel.check()

        try Outcome.writeAtomic(jpgData, to: outURL.path)
        try Outcome.writeAtomic(jsonData, to: jsonURL.path)

        return DeriveResult(
            outputs: [
                DeriveOutput(file: outURL.path, bytes: jpgData.count),
                DeriveOutput(file: jsonURL.path, bytes: jsonData.count),
            ],
            meta: meta
        )
    }
}
