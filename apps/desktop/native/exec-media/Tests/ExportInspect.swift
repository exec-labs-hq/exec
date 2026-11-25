import AVFoundation
import CoreMedia
import CoreVideo
import Foundation

extension ExportFixtures {
    static func inspectFrames(
        url: URL, sampleIndices: Set<Int> = [], measureBoxMidRow: Bool = false, sampleRow: Int? = nil
    ) throws -> (count: Int, rows: [Int: [(UInt8, UInt8, UInt8)]], boxWidths: [Int], boxCenters: [Double]) {
        let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
        guard let vTrack = asset.tracks(withMediaType: .video).first else {
            throw TestFailure.assertion("no video track in \(url.lastPathComponent)")
        }
        let reader = try AVAssetReader(asset: asset)
        let out = AVAssetReaderTrackOutput(track: vTrack, outputSettings: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        ])
        reader.add(out)
        guard reader.startReading() else {
            throw TestFailure.assertion("startReading failed for \(url.lastPathComponent)")
        }
        var count = 0
        var rows: [Int: [(UInt8, UInt8, UInt8)]] = [:]
        var widths: [Int] = []
        var centers: [Double] = []
        while let sb = out.copyNextSampleBuffer() {
            autoreleasepool {
                if let pb = CMSampleBufferGetImageBuffer(sb) {
                    let w = CVPixelBufferGetWidth(pb)
                    let h = CVPixelBufferGetHeight(pb)
                    if sampleIndices.contains(count) || measureBoxMidRow {
                        CVPixelBufferLockBaseAddress(pb, .readOnly)
                        let base = CVPixelBufferGetBaseAddress(pb)!.assumingMemoryBound(to: UInt8.self)
                        let stride = CVPixelBufferGetBytesPerRow(pb)
                        let midRow = base + (h / 2) * stride
                        if sampleIndices.contains(count) {
                            let row = sampleRow.map { base + $0 * stride } ?? midRow
                            var pixels: [(UInt8, UInt8, UInt8)] = []
                            pixels.reserveCapacity(w)
                            for x in 0..<w {
                                let o = x * 4
                                pixels.append((row[o + 2], row[o + 1], row[o]))
                            }
                            rows[count] = pixels
                        }
                        if measureBoxMidRow {
                            var whiteCount = 0
                            var sumX = 0
                            for x in 0..<w where midRow[x * 4 + 2] > 160 && midRow[x * 4 + 1] > 160 {
                                whiteCount += 1
                                sumX += x
                            }
                            widths.append(whiteCount)
                            centers.append(whiteCount > 0 ? Double(sumX) / Double(whiteCount) : 0.0)
                        }
                        CVPixelBufferUnlockBaseAddress(pb, .readOnly)
                    }
                }
            }
            count += 1
        }
        return (count, rows, widths, centers)
    }

    static func pixelRGB(url: URL, frameIndex: Int, x: Int, y: Int) throws -> (Int, Int, Int) {
        let asset = AVURLAsset(url: url)
        let vTrack = asset.tracks(withMediaType: .video)[0]
        let reader = try AVAssetReader(asset: asset)
        let out = AVAssetReaderTrackOutput(track: vTrack, outputSettings: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        ])
        reader.add(out)
        guard reader.startReading() else { throw TestFailure.assertion("pixelRGB startReading failed") }
        var idx = 0
        while let sb = out.copyNextSampleBuffer() {
            if idx == frameIndex, let pb = CMSampleBufferGetImageBuffer(sb) {
                CVPixelBufferLockBaseAddress(pb, .readOnly)
                defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
                let p = CVPixelBufferGetBaseAddress(pb)!.assumingMemoryBound(to: UInt8.self)
                let o = y * CVPixelBufferGetBytesPerRow(pb) + x * 4
                reader.cancelReading()
                return (Int(p[o + 2]), Int(p[o + 1]), Int(p[o]))
            }
            idx += 1
        }
        throw TestFailure.assertion("frame \(frameIndex) not found in \(url.lastPathComponent)")
    }

    static func decodeStereoPCM(url: URL) throws -> (left: [Float], right: [Float], channels: Int) {
        let asset = AVURLAsset(url: url)
        guard let aTrack = asset.tracks(withMediaType: .audio).first else {
            throw TestFailure.assertion("missing audio track in \(url.lastPathComponent)")
        }
        var chCount = 2
        if let desc = aTrack.formatDescriptions.first {
            let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(desc as! CMAudioFormatDescription)
            if let c = asbd?.pointee.mChannelsPerFrame, c > 0 { chCount = Int(c) }
        }
        let reader = try AVAssetReader(asset: asset)
        let out = AVAssetReaderTrackOutput(track: aTrack, outputSettings: [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 32, AVLinearPCMIsFloatKey: true, AVLinearPCMIsNonInterleaved: false,
        ])
        reader.add(out)
        guard reader.startReading() else { throw TestFailure.assertion("audio startReading failed") }
        var left: [Float] = []
        var right: [Float] = []
        while let sb = out.copyNextSampleBuffer(), let bb = CMSampleBufferGetDataBuffer(sb) {
            let frames = CMBlockBufferGetDataLength(bb) / 8
            if frames <= 0 { continue }
            var interleaved = [Float](repeating: 0, count: frames * 2)
            _ = interleaved.withUnsafeMutableBytes { dst in
                CMBlockBufferCopyDataBytes(bb, atOffset: 0, dataLength: frames * 8, destination: dst.baseAddress!)
            }
            for i in 0..<frames {
                left.append(interleaved[i * 2])
                right.append(interleaved[i * 2 + 1])
            }
        }
        return (left, right, chCount)
    }

    static func dominantFrequencyHz(samples: [Float], sampleRate: Double = 48_000) -> Double {
        let start = min(samples.count / 4, 4800)
        let len = min(8192, max(0, samples.count - start * 2))
        guard len >= 512 else { return 0 }
        var bestHz = 0.0
        var bestPower = -1.0
        var hz = 100.0
        while hz <= 2000.0 {
            let omega = 2.0 * Double.pi * hz / sampleRate
            var re = 0.0; var im = 0.0
            for n in 0..<len {
                let s = Double(samples[start + n])
                re += s * cos(omega * Double(n))
                im -= s * sin(omega * Double(n))
            }
            let p = re * re + im * im
            if p > bestPower { bestPower = p; bestHz = hz }
            hz += 2.0
        }
        return bestHz
    }
}
