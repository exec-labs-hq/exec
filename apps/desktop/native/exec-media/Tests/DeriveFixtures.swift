import AVFoundation
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct DeriveFixtures {
    let outDir: URL
    let colorVideo: URL
    let video4K: URL
    let largeStill: URL

    static func create(under baseDir: URL, rootsDir: URL) throws -> DeriveFixtures {
        let outDir = baseDir.appendingPathComponent("derived-out", isDirectory: true)
        try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

        let colorVideo = rootsDir.appendingPathComponent("derive-color.mp4")
        let video4K = rootsDir.appendingPathComponent("derive-4k.mp4")
        let largeStill = rootsDir.appendingPathComponent("derive-still-800x600.png")

        try makeTriColorClip(url: colorVideo, width: 640, height: 360, frames: 36)
        try makeSolidClip(url: video4K, width: 3840, height: 2160, frames: 15)
        try makeLargePNG(url: largeStill, width: 800, height: 600)

        return DeriveFixtures(outDir: outDir, colorVideo: colorVideo, video4K: video4K, largeStill: largeStill)
    }
}

private func makeTriColorClip(url: URL, width: Int, height: Int, frames: Int) throws {
    try writeColorClip(url: url, width: width, height: height, frames: frames, includeAudio: true) { idx in
        if idx < frames / 3 { return (20, 20, 230) }        // BGR: Red
        if idx < (frames * 2) / 3 { return (20, 230, 20) }  // BGR: Green
        return (230, 20, 20)                                 // BGR: Blue
    }
}

private func makeSolidClip(url: URL, width: Int, height: Int, frames: Int) throws {
    try writeColorClip(url: url, width: width, height: height, frames: frames, includeAudio: false) { _ in
        (180, 120, 60)
    }
}

private func writeColorClip(
    url: URL, width: Int, height: Int, frames: Int, includeAudio: Bool,
    bgrForFrame: @escaping (Int) -> (UInt8, UInt8, UInt8)
) throws {
    try? FileManager.default.removeItem(at: url)
    let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
    let vIn = AVAssetWriterInput(mediaType: .video, outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
    ])
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: vIn, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
        kCVPixelBufferIOSurfacePropertiesKey as String: [:] as [String: Any],
    ])
    writer.add(vIn)

    var audioIn: AVAssetWriterInput?
    if includeAudio {
        let aIn = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000,
            AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 96_000,
        ])
        writer.add(aIn)
        audioIn = aIn
    }

    guard writer.startWriting() else {
        throw writer.error ?? TestFailure.assertion("startWriting failed for \(url.lastPathComponent)")
    }
    writer.startSession(atSourceTime: .zero)

    let pbAttrs: CFDictionary = [kCVPixelBufferIOSurfacePropertiesKey as String: [:] as [String: Any]] as CFDictionary
    let group = DispatchGroup()
    var vIdx = 0; var vDone = false
    group.enter()
    vIn.requestMediaDataWhenReady(on: DispatchQueue(label: "derive.fixture.video")) {
        while !vDone && vIn.isReadyForMoreMediaData {
            if vIdx >= frames || writer.status == .failed {
                vDone = true; vIn.markAsFinished(); group.leave(); return
            }
            var pb: CVPixelBuffer?
            let status = CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, pbAttrs, &pb)
            if status == kCVReturnSuccess, let px = pb {
                let (b, g, r) = bgrForFrame(vIdx)
                fillBGRA(px, width: width, height: height, b: b, g: g, r: r)
                adaptor.append(px, withPresentationTime: CMTime(value: CMTimeValue(vIdx), timescale: 30))
            }
            vIdx += 1
        }
    }

    if let aIn = audioIn {
        let fmtDesc = makeDerivePCMFormat()
        let totalSamples = (frames * 48000) / 30
        var offset = 0; var aDone = false
        group.enter()
        aIn.requestMediaDataWhenReady(on: DispatchQueue(label: "derive.fixture.audio")) {
            while !aDone && aIn.isReadyForMoreMediaData {
                if offset >= totalSamples || writer.status == .failed {
                    aDone = true; aIn.markAsFinished(); group.leave(); return
                }
                let count = min(1024, totalSamples - offset)
                if let sb = makeDeriveAudioBuffer(offset: offset, count: count, format: fmtDesc) {
                    aIn.append(sb)
                }
                offset += count
            }
        }
    }

    group.wait()
    writer.endSession(atSourceTime: CMTime(value: CMTimeValue(frames), timescale: 30))
    let sem = DispatchSemaphore(value: 0)
    writer.finishWriting { sem.signal() }
    sem.wait()
    guard writer.status == .completed else {
        throw writer.error ?? TestFailure.assertion("derive fixture failed for \(url.lastPathComponent)")
    }
}

private func fillBGRA(_ px: CVPixelBuffer, width: Int, height: Int, b: UInt8, g: UInt8, r: UInt8) {
    CVPixelBufferLockBaseAddress(px, [])
    defer { CVPixelBufferUnlockBaseAddress(px, []) }
    guard let base = CVPixelBufferGetBaseAddress(px) else { return }
    let stride = CVPixelBufferGetBytesPerRow(px)
    var row = [UInt8](repeating: 0, count: width * 4)
    for x in 0..<width {
        row[x * 4] = b; row[x * 4 + 1] = g; row[x * 4 + 2] = r; row[x * 4 + 3] = 255
    }
    row.withUnsafeBytes { raw in
        guard let src = raw.baseAddress else { return }
        for y in 0..<height { memcpy(base.advanced(by: y * stride), src, width * 4) }
    }
}

private func makeDerivePCMFormat() -> CMAudioFormatDescription? {
    var asbd = AudioStreamBasicDescription(
        mSampleRate: 48000, mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
        mBytesPerPacket: 8, mFramesPerPacket: 1, mBytesPerFrame: 8,
        mChannelsPerFrame: 2, mBitsPerChannel: 32, mReserved: 0
    )
    var desc: CMAudioFormatDescription?
    CMAudioFormatDescriptionCreate(
        allocator: nil, asbd: &asbd, layoutSize: 0, layout: nil,
        magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &desc
    )
    return desc
}

private func makeDeriveAudioBuffer(offset: Int, count: Int, format: CMAudioFormatDescription?) -> CMSampleBuffer? {
    var pcm = [Float](repeating: 0, count: count * 2)
    for i in 0..<count {
        let s = Float(0.35 * sin(2.0 * Double.pi * 440.0 * Double(offset + i) / 48000.0))
        pcm[i * 2] = s; pcm[i * 2 + 1] = s
    }
    var block: CMBlockBuffer?
    let byteLen = count * 8
    CMBlockBufferCreateWithMemoryBlock(
        allocator: nil, memoryBlock: nil, blockLength: byteLen, blockAllocator: nil,
        customBlockSource: nil, offsetToData: 0, dataLength: byteLen, flags: 0, blockBufferOut: &block
    )
    guard let bb = block else { return nil }
    pcm.withUnsafeBytes { _ = CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: bb, offsetIntoDestination: 0, dataLength: byteLen) }
    var timing = CMSampleTimingInfo(
        duration: CMTime(value: 1, timescale: 48000),
        presentationTimeStamp: CMTime(value: CMTimeValue(offset), timescale: 48000),
        decodeTimeStamp: .invalid
    )
    var sb: CMSampleBuffer?
    CMSampleBufferCreate(
        allocator: nil, dataBuffer: bb, dataReady: true, makeDataReadyCallback: nil, refcon: nil,
        formatDescription: format, sampleCount: count, sampleTimingEntryCount: 1,
        sampleTimingArray: &timing, sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &sb
    )
    return sb
}

private func makeLargePNG(url: URL, width: Int, height: Int) throws {
    let cs = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { throw TestFailure.assertion("failed to create CGContext") }
    ctx.setFillColor(red: 0.1, green: 0.7, blue: 0.3, alpha: 1.0)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    guard let img = ctx.makeImage(),
          let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
    else { throw TestFailure.assertion("failed to create PNG dest") }
    CGImageDestinationAddImage(dest, img, nil)
    guard CGImageDestinationFinalize(dest) else { throw TestFailure.assertion("failed to finalize PNG") }
}
