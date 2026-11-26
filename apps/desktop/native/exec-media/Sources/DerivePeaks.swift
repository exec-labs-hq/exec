import AVFoundation
import CoreGraphics
import CoreMedia
import Foundation

enum DerivePeaks {
    private static let sampleRate = 8000
    private static let samplesPerBucket = 160   // 20 ms at 8 kHz
    private static let chunkSamples = 4096
    private static let pngWidth = 480
    private static let pngHeight = 96

    static func run(
        inputURL: URL, outURL: URL, allowedOutDirs: [String], progress: ProgressWriter
    ) throws -> DeriveResult {
        try Cancel.check()
        let pngURL = outURL.deletingPathExtension().appendingPathExtension("png")
        _ = try Roots.validateOutputPath(pngURL.path, allowedDirs: allowedOutDirs)

        let asset = try Derive.loadAsset(url: inputURL)
        let durSec = asset.duration.isValid && !asset.duration.isIndefinite ? max(0.0, asset.duration.seconds) : 0.0
        let durationMs = Int(round(durSec * 1000.0))

        let peaks: [UInt8]
        if let audioTrack = asset.tracks(withMediaType: .audio).first {
            peaks = try extractPeaks(asset: asset, track: audioTrack, durationMs: durationMs, progress: progress)
        } else {
            let count = max(1, (durationMs + 19) / 20)
            peaks = [UInt8](repeating: 0, count: count)
        }
        try Cancel.check()

        let pngImage = try renderWaveform(peaks: peaks)
        let pngData = try Derive.encodeImage(pngImage, uti: "public.png", quality: nil)
        let binData = Data(peaks)
        try Cancel.check()

        try Outcome.writeAtomic(binData, to: outURL.path)
        try Outcome.writeAtomic(pngData, to: pngURL.path)

        return DeriveResult(
            outputs: [
                DeriveOutput(file: outURL.path, bytes: binData.count),
                DeriveOutput(file: pngURL.path, bytes: pngData.count),
            ],
            meta: [
                "bins": peaks.count,
                "bucketMs": 20,
                "width": pngWidth,
                "height": pngHeight,
            ]
        )
    }

    private static func extractPeaks(
        asset: AVURLAsset, track: AVAssetTrack, durationMs: Int, progress: ProgressWriter
    ) throws -> [UInt8] {
        let reader: AVAssetReader
        do {
            reader = try AVAssetReader(asset: asset)
        } catch {
            throw HelperError(code: .corruptMedia, message: "Could not open audio reader.")
        }
        defer { if reader.status == .reading { reader.cancelReading() } }

        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: sampleRate,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ]
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: settings)
        output.alwaysCopiesSampleData = false
        guard reader.canAdd(output) else {
            throw HelperError(code: .unsupportedFormat, message: "Audio format cannot be decoded.")
        }
        reader.add(output)
        guard reader.startReading() else {
            throw HelperError(code: .corruptMedia, message: "Could not decode audio track.")
        }

        var peaks: [UInt8] = []
        if durationMs > 0 {
            peaks.reserveCapacity(min(200_000, (durationMs / 20) + 8))
        }
        var chunk = [Int16](repeating: 0, count: chunkSamples)
        var bucketPeak: Int32 = 0
        var inBucket = 0
        let expectedBins = max(1, durationMs / 20)

        while true {
            try Cancel.check()
            var finished = false
            try autoreleasepool {
                guard let sb = output.copyNextSampleBuffer() else {
                    finished = true
                    return
                }
                guard let bb = CMSampleBufferGetDataBuffer(sb) else { return }
                let totalBytes = CMBlockBufferGetDataLength(bb)
                var byteOffset = 0
                let maxChunkBytes = chunkSamples * 2
                while byteOffset < totalBytes {
                    try Cancel.check()
                    let copyBytes = min(maxChunkBytes, totalBytes - byteOffset)
                    let sampleCount = copyBytes / 2
                    if sampleCount <= 0 { break }
                    let status = chunk.withUnsafeMutableBytes { dst -> OSStatus in
                        guard let ptr = dst.baseAddress else { return -1 }
                        return CMBlockBufferCopyDataBytes(bb, atOffset: byteOffset, dataLength: sampleCount * 2, destination: ptr)
                    }
                    guard status == kCMBlockBufferNoErr else {
                        throw HelperError(code: .corruptMedia, message: "Failed reading audio samples.")
                    }
                    for i in 0..<sampleCount {
                        let mag = min(Int32(32767), abs(Int32(chunk[i])))
                        if mag > bucketPeak { bucketPeak = mag }
                        inBucket += 1
                        if inBucket == samplesPerBucket {
                            peaks.append(UInt8(min(255, bucketPeak >> 7)))
                            bucketPeak = 0
                            inBucket = 0
                        }
                    }
                    byteOffset += sampleCount * 2
                }
            }
            if finished { break }
            progress.emit(phase: .derive, pct: min(90, (peaks.count * 90) / expectedBins))
        }

        if reader.status == .failed {
            throw HelperError(code: .corruptMedia, message: "Audio decoding failed.")
        }
        if inBucket > 0 {
            peaks.append(UInt8(min(255, bucketPeak >> 7)))
        }
        if peaks.isEmpty {
            peaks.append(0)
        }
        return peaks
    }

    private static func renderWaveform(peaks: [UInt8]) throws -> CGImage {
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil, width: pngWidth, height: pngHeight, bitsPerComponent: 8, bytesPerRow: pngWidth * 4,
            space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            throw HelperError(code: .internalError, message: "Could not allocate waveform canvas.")
        }
        ctx.setFillColor(red: 24.0 / 255.0, green: 24.0 / 255.0, blue: 27.0 / 255.0, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: pngWidth, height: pngHeight))

        let midY = CGFloat(pngHeight) / 2.0
        ctx.setFillColor(red: 63.0 / 255.0, green: 63.0 / 255.0, blue: 70.0 / 255.0, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: midY - 0.5, width: CGFloat(pngWidth), height: 1.0))

        ctx.setFillColor(red: 228.0 / 255.0, green: 228.0 / 255.0, blue: 231.0 / 255.0, alpha: 1.0)
        let barCount = pngWidth / 3
        let count = peaks.count
        for bar in 0..<barCount {
            let start = (bar * count) / barCount
            let end = max(start + 1, ((bar + 1) * count) / barCount)
            var maxVal: UInt8 = 0
            for idx in start..<min(end, count) {
                if peaks[idx] > maxVal { maxVal = peaks[idx] }
            }
            let barH = max(2.0, (Double(maxVal) / 255.0) * Double(pngHeight - 16))
            let x = CGFloat(bar * 3)
            let y = midY - CGFloat(barH / 2.0)
            ctx.fill(CGRect(x: x, y: y, width: 2.0, height: CGFloat(barH)))
        }
        guard let img = ctx.makeImage() else {
            throw HelperError(code: .internalError, message: "Could not finalize waveform image.")
        }
        return img
    }
}
