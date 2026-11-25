import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import Darwin
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct ExportFixtures {
    let outDir: URL
    let redClip: URL
    let greenClip: URL
    let blueClip: URL
    let longClip: URL
    let boxStill: URL
    let hevcOverlay: URL?
    let proresOverlay: URL
    let tone440: URL
    let tone880: URL
    let tone660: URL

    static func create(under baseDir: URL, rootsDir: URL) throws -> ExportFixtures {
        let outDir = baseDir.appendingPathComponent("export-out", isDirectory: true)
        try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

        let red = rootsDir.appendingPathComponent("exp-red.mp4")
        let green = rootsDir.appendingPathComponent("exp-green.mp4")
        let blue = rootsDir.appendingPathComponent("exp-blue.mp4")
        let longClip = rootsDir.appendingPathComponent("exp-long.mp4")
        let boxStill = rootsDir.appendingPathComponent("exp-box-still.png")
        let proresOv = rootsDir.appendingPathComponent("exp-overlay-prores.mov")
        let hevcCand = rootsDir.appendingPathComponent("exp-overlay-hevc.mov")
        let tone440 = rootsDir.appendingPathComponent("exp-tone440.wav")
        let tone880 = rootsDir.appendingPathComponent("exp-tone880.wav")
        let tone660 = rootsDir.appendingPathComponent("exp-tone660.wav")

        try writeSolidClip(url: red, width: 640, height: 360, frames: 60, rgb: (220, 20, 20))
        try writeSolidClip(url: green, width: 640, height: 360, frames: 60, rgb: (20, 220, 20))
        try writeSolidClip(url: blue, width: 640, height: 360, frames: 60, rgb: (20, 20, 220))
        try writeSolidClip(url: longClip, width: 1280, height: 720, frames: 300, rgb: (60, 120, 200))
        try writeBoxStill(url: boxStill, width: 640, height: 360, boxW: 320, boxH: 180)
        try writeOverlayMov(url: proresOv, width: 640, height: 360, frames: 30, codec: .proRes4444)
        let hevcURL: URL? = (try? writeOverlayMov(url: hevcCand, width: 640, height: 360, frames: 30, codec: .hevcWithAlpha)) != nil ? hevcCand : nil
        try writeToneWav(url: tone440, freq: 440.0, amp: 0.40, durSec: 6.0)
        try writeToneWav(url: tone880, freq: 880.0, amp: 0.35, durSec: 2.0)
        try writeToneWav(url: tone660, freq: 660.0, amp: 0.30, durSec: 1.0)

        return ExportFixtures(
            outDir: outDir, redClip: red, greenClip: green, blueClip: blue, longClip: longClip,
            boxStill: boxStill, hevcOverlay: hevcURL, proresOverlay: proresOv,
            tone440: tone440, tone880: tone880, tone660: tone660
        )
    }

    static func runCLI(_ mode: String, payload: [String: Any], jobDir: URL, tag: String) throws -> (Int32, [String: Any]) {
        let reqURL = jobDir.appendingPathComponent("exp-req-\(tag).json")
        let resURL = jobDir.appendingPathComponent("exp-res-\(tag).json")
        try? FileManager.default.removeItem(at: resURL)
        try JSONSerialization.data(withJSONObject: payload).write(to: reqURL)
        let prevQos = qos_class_self()
        let code = RequestParser.runCLI(["exec-media", mode, "--request", reqURL.path, "--result", resURL.path])
        pthread_set_qos_class_self_np(prevQos, 0)
        let obj = (try JSONSerialization.jsonObject(with: Data(contentsOf: resURL)) as? [String: Any]) ?? [:]
        return (code, obj)
    }

    static func writeAlphaCutoutStill(url: URL, width: Int, height: Int) throws {
        let cs = CGColorSpaceCreateDeviceRGB()
        let ctx = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )!
        ctx.clear(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.setFillColor(red: 20.0 / 255.0, green: 220.0 / 255.0, blue: 20.0 / 255.0, alpha: 1.0)
        ctx.fill(CGRect(x: width / 2, y: 0, width: width / 2, height: height))
        let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
        CGImageDestinationFinalize(dest)
    }

    static func writeSolidStill(url: URL, width: Int, height: Int, rgb: (CGFloat, CGFloat, CGFloat)) throws {
        let cs = CGColorSpaceCreateDeviceRGB()
        let ctx = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: cs, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        )!
        ctx.setFillColor(red: rgb.0, green: rgb.1, blue: rgb.2, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
        CGImageDestinationFinalize(dest)
    }

    static func writeUnequalAVClip(url: URL, videoFrames: Int, audioDurSec: Double, fps: Int = 30) throws {
        try? FileManager.default.removeItem(at: url)
        let w = 320, h = 180
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let vIn = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: w, AVVideoHeightKey: h,
        ])
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: vIn, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h,
        ])
        let aIn = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48_000,
            AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 128_000,
        ])
        writer.add(vIn); writer.add(aIn); writer.startWriting(); writer.startSession(atSourceTime: .zero)
        let totalSamples = Int(round(audioDurSec * 48_000.0))
        let fmt = AudioPCM.makeFormatDesc()!
        var samples = [Float](repeating: 0, count: totalSamples * 2)
        for i in 0..<totalSamples {
            let v = 0.35 * Float(sin(2.0 * Double.pi * 440.0 * Double(i) / 48_000.0))
            samples[i * 2] = v; samples[i * 2 + 1] = v
        }
        let aChunk = 4096
        var vIdx = 0, aOff = 0, vDone = false, aDone = false
        while !vDone || !aDone {
            let vSec = vDone ? Double.infinity : Double(vIdx) / Double(fps)
            let aSec = aDone ? Double.infinity : Double(aOff) / 48_000.0
            if !vDone && vSec <= aSec && vIn.isReadyForMoreMediaData {
                var pb: CVPixelBuffer?
                CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &pb)
                if let px = pb {
                    CVPixelBufferLockBaseAddress(px, [])
                    let base = CVPixelBufferGetBaseAddress(px)!.assumingMemoryBound(to: UInt8.self)
                    let stride = CVPixelBufferGetBytesPerRow(px)
                    let isSecondHalf = vIdx >= videoFrames / 2
                    for y in 0..<h {
                        let r = base + y * stride
                        for x in 0..<w {
                            r[x * 4] = 20; r[x * 4 + 1] = isSecondHalf ? 220 : 20
                            r[x * 4 + 2] = isSecondHalf ? 20 : 220; r[x * 4 + 3] = 255
                        }
                    }
                    CVPixelBufferUnlockBaseAddress(px, [])
                    adaptor.append(px, withPresentationTime: CMTime(value: CMTimeValue(vIdx), timescale: CMTimeScale(fps)))
                }
                vIdx += 1
                if vIdx >= videoFrames { vIn.markAsFinished(); vDone = true }
            } else if !aDone && aIn.isReadyForMoreMediaData {
                let n = min(aChunk, totalSamples - aOff)
                var bb: CMBlockBuffer?
                CMBlockBufferCreateWithMemoryBlock(
                    allocator: nil, memoryBlock: nil, blockLength: n * 8, blockAllocator: nil,
                    customBlockSource: nil, offsetToData: 0, dataLength: n * 8,
                    flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &bb
                )
                samples.withUnsafeBytes { raw in
                    _ = CMBlockBufferReplaceDataBytes(with: raw.baseAddress! + aOff * 8, blockBuffer: bb!, offsetIntoDestination: 0, dataLength: n * 8)
                }
                var timing = CMSampleTimingInfo(
                    duration: CMTime(value: 1, timescale: 48_000),
                    presentationTimeStamp: CMTime(value: CMTimeValue(aOff), timescale: 48_000),
                    decodeTimeStamp: .invalid
                )
                var sb: CMSampleBuffer?
                CMSampleBufferCreate(
                    allocator: nil, dataBuffer: bb, dataReady: true, makeDataReadyCallback: nil, refcon: nil,
                    formatDescription: fmt, sampleCount: n, sampleTimingEntryCount: 1,
                    sampleTimingArray: &timing, sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &sb
                )
                _ = aIn.append(sb!)
                aOff += n
                if aOff >= totalSamples { aIn.markAsFinished(); aDone = true }
            } else {
                if vIdx >= videoFrames && !vDone { vIn.markAsFinished(); vDone = true }
                if aOff >= totalSamples && !aDone { aIn.markAsFinished(); aDone = true }
                usleep(1000)
            }
        }
        let endSec = max(Double(videoFrames) / Double(fps), audioDurSec)
        writer.endSession(atSourceTime: CMTime(seconds: endSec, preferredTimescale: 48_000))
        let sem = DispatchSemaphore(value: 0); writer.finishWriting { sem.signal() }; sem.wait()
    }
}

private func writeSolidClip(url: URL, width: Int, height: Int, frames: Int, rgb: (UInt8, UInt8, UInt8)) throws {
    try? FileManager.default.removeItem(at: url)
    let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
    let vIn = AVAssetWriterInput(mediaType: .video, outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
        AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 4_000_000],
    ])
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: vIn, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
    ])
    writer.add(vIn); writer.startWriting(); writer.startSession(atSourceTime: .zero)
    var rowBuf = [UInt8](repeating: 255, count: width * 4)
    for x in 0..<width { rowBuf[x * 4] = rgb.2; rowBuf[x * 4 + 1] = rgb.1; rowBuf[x * 4 + 2] = rgb.0 }
    for f in 0..<frames {
        while !vIn.isReadyForMoreMediaData { usleep(1000) }
        var pb: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &pb)
        guard let px = pb else { continue }
        CVPixelBufferLockBaseAddress(px, [])
        let base = CVPixelBufferGetBaseAddress(px)!.assumingMemoryBound(to: UInt8.self)
        let stride = CVPixelBufferGetBytesPerRow(px)
        rowBuf.withUnsafeBytes { src in
            for y in 0..<height { memcpy(base + y * stride, src.baseAddress!, width * 4) }
        }
        CVPixelBufferUnlockBaseAddress(px, [])
        adaptor.append(px, withPresentationTime: CMTime(value: CMTimeValue(f), timescale: 30))
    }
    vIn.markAsFinished()
    writer.endSession(atSourceTime: CMTime(value: CMTimeValue(frames), timescale: 30))
    let sem = DispatchSemaphore(value: 0); writer.finishWriting { sem.signal() }; sem.wait()
}

private func writeBoxStill(url: URL, width: Int, height: Int, boxW: Int, boxH: Int) throws {
    let cs = CGColorSpaceCreateDeviceRGB()
    let ctx = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )!
    ctx.setFillColor(red: 0, green: 0, blue: 0, alpha: 1)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    ctx.fill(CGRect(x: (width - boxW) / 2, y: (height - boxH) / 2, width: boxW, height: boxH))
    let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
    CGImageDestinationFinalize(dest)
}

private func writeOverlayMov(url: URL, width: Int, height: Int, frames: Int, codec: AVVideoCodecType) throws {
    try? FileManager.default.removeItem(at: url)
    let writer = try AVAssetWriter(outputURL: url, fileType: .mov)
    let settings: [String: Any] = [AVVideoCodecKey: codec, AVVideoWidthKey: width, AVVideoHeightKey: height]
    guard writer.canApply(outputSettings: settings, forMediaType: .video) else { throw HelperError.unsupportedFormat() }
    let vIn = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: vIn, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
    ])
    writer.add(vIn)
    guard writer.startWriting() else { throw HelperError.unsupportedFormat() }
    writer.startSession(atSourceTime: .zero)
    for f in 0..<frames {
        while !vIn.isReadyForMoreMediaData { usleep(1000) }
        var pb: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &pb)
        guard let px = pb else { continue }
        CVPixelBufferLockBaseAddress(px, [])
        let base = CVPixelBufferGetBaseAddress(px)!.assumingMemoryBound(to: UInt8.self)
        let stride = CVPixelBufferGetBytesPerRow(px)
        memset(base, 0, stride * height)
        for y in (height / 4)..<(height * 3 / 4) {
            let row = base + y * stride
            for x in (width / 4)..<(width * 3 / 4) {
                let o = x * 4
                row[o] = 20; row[o + 1] = 120; row[o + 2] = 240; row[o + 3] = 255
            }
        }
        CVPixelBufferUnlockBaseAddress(px, [])
        adaptor.append(px, withPresentationTime: CMTime(value: CMTimeValue(f), timescale: 30))
    }
    vIn.markAsFinished()
    writer.endSession(atSourceTime: CMTime(value: CMTimeValue(frames), timescale: 30))
    let sem = DispatchSemaphore(value: 0); writer.finishWriting { sem.signal() }; sem.wait()
    guard writer.status == .completed else { throw HelperError.unsupportedFormat() }
}

private func writeToneWav(url: URL, freq: Double, amp: Float, durSec: Double, sr: Int = 48_000) throws {
    try? FileManager.default.removeItem(at: url)
    let fmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(sr), channels: 2, interleaved: true)!
    let file = try AVAudioFile(forWriting: url, settings: fmt.settings, commonFormat: .pcmFormatFloat32, interleaved: true)
    let total = Int(durSec * Double(sr))
    let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(total))!
    buf.frameLength = AVAudioFrameCount(total)
    let ptr = buf.audioBufferList.pointee.mBuffers.mData!.assumingMemoryBound(to: Float.self)
    for i in 0..<total {
        let s = amp * Float(sin(2.0 * Double.pi * freq * Double(i) / Double(sr)))
        ptr[i * 2] = s
        ptr[i * 2 + 1] = s
    }
    try file.write(from: buf)
}

/// AVAssetWriter's network-optimization pass writes `<name>.part.sb-<id>` beside the part file. None may survive.
func requireNoPartSiblings(prefix: String, in dir: String, _ when: String) throws {
    let stray = ((try? FileManager.default.contentsOfDirectory(atPath: dir)) ?? []).filter { $0.hasPrefix(prefix) && $0.contains(".part") }
    try require(stray.isEmpty, "part siblings left \(when): \(stray)")
}
