import AVFoundation
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct MediaFixtures {
    let baseDir: URL
    let rootsDir: URL
    let outsideDir: URL
    let jobDir: URL
    let h264: URL
    let hevc: URL
    let rotated90: URL
    let vfr: URL
    let audioOnly: URL
    let stillImage: URL
    let av1: URL
    let textAsMp4: URL
    let truncatedMp4: URL
    let truncatedFastStartMp4: URL
    let missingInsideRoot: URL
    let outsideFile: URL
    let symlinkEscape: URL

    static func create() throws -> MediaFixtures {
        let base = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
            .appendingPathComponent("exec-media-tests-\(UUID().uuidString)")
        let rootsDir = base.appendingPathComponent("root", isDirectory: true)
        let outsideDir = base.appendingPathComponent("root-other", isDirectory: true)
        let jobDir = base.appendingPathComponent("job", isDirectory: true)
        let fm = FileManager.default
        for dir in [rootsDir, outsideDir, jobDir] {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        }

        let h264 = rootsDir.appendingPathComponent("sample-h264.mp4")
        let hevc = rootsDir.appendingPathComponent("sample-hevc.mp4")
        let rotated90 = rootsDir.appendingPathComponent("sample-rot90.mp4")
        let vfr = rootsDir.appendingPathComponent("sample-vfr.mp4")
        let fastStart = rootsDir.appendingPathComponent("sample-faststart.mp4")
        let audioOnly = rootsDir.appendingPathComponent("sample-audio.m4a")
        let stillImage = rootsDir.appendingPathComponent("sample-still.png")
        let av1 = rootsDir.appendingPathComponent("sample-av1.mp4")
        let textAsMp4 = rootsDir.appendingPathComponent("fake-text.mp4")
        let truncatedMp4 = rootsDir.appendingPathComponent("truncated.mp4")
        let truncatedFastStartMp4 = rootsDir.appendingPathComponent("truncated-faststart.mp4")
        let missingInsideRoot = rootsDir.appendingPathComponent("missing.mp4")
        let outsideFile = outsideDir.appendingPathComponent("secret.mp4")
        let symlinkEscape = rootsDir.appendingPathComponent("escape.mp4")

        try makeVideoClip(url: h264, width: 320, height: 180, codec: .h264, transform: .identity, vfr: false, fastStart: false)
        try makeVideoClip(url: hevc, width: 320, height: 180, codec: .hevc, transform: .identity, vfr: false, fastStart: false)
        let rot90 = CGAffineTransform(rotationAngle: .pi / 2).concatenating(CGAffineTransform(translationX: 180, y: 0))
        try makeVideoClip(url: rotated90, width: 320, height: 180, codec: .h264, transform: rot90, vfr: false, fastStart: false)
        try makeVideoClip(url: vfr, width: 320, height: 180, codec: .h264, transform: .identity, vfr: true, fastStart: false)
        try makeVideoClip(url: fastStart, width: 320, height: 180, codec: .h264, transform: .identity, vfr: false, fastStart: true)
        try makeAudioClip(url: audioOnly)
        try makeStillImage(url: stillImage, width: 240, height: 160)
        try makePatchedAV1(from: h264, to: av1)
        try Data("this is plain text, not an mp4\n".utf8).write(to: textAsMp4)
        let validBytes = try Data(contentsOf: h264)
        try validBytes.prefix(max(64, validBytes.count / 3)).write(to: truncatedMp4)
        let fastBytes = try Data(contentsOf: fastStart)
        try fastBytes.prefix(max(64, fastBytes.count / 2)).write(to: truncatedFastStartMp4)
        try fm.removeItem(at: fastStart)
        try fm.copyItem(at: h264, to: outsideFile)
        try fm.createSymbolicLink(at: symlinkEscape, withDestinationURL: outsideFile)

        return MediaFixtures(
            baseDir: base, rootsDir: rootsDir, outsideDir: outsideDir, jobDir: jobDir,
            h264: h264, hevc: hevc, rotated90: rotated90, vfr: vfr, audioOnly: audioOnly,
            stillImage: stillImage, av1: av1, textAsMp4: textAsMp4, truncatedMp4: truncatedMp4,
            truncatedFastStartMp4: truncatedFastStartMp4, missingInsideRoot: missingInsideRoot,
            outsideFile: outsideFile, symlinkEscape: symlinkEscape
        )
    }

    func cleanup() { try? FileManager.default.removeItem(at: baseDir) }
}

private func makeVideoClip(
    url: URL, width: Int, height: Int, codec: AVVideoCodecType,
    transform: CGAffineTransform, vfr: Bool, fastStart: Bool
) throws {
    try? FileManager.default.removeItem(at: url)
    let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
    writer.shouldOptimizeForNetworkUse = fastStart
    let vIn = AVAssetWriterInput(mediaType: .video, outputSettings: [
        AVVideoCodecKey: codec, AVVideoWidthKey: width, AVVideoHeightKey: height,
    ])
    vIn.transform = transform
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: vIn, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: width,
        kCVPixelBufferHeightKey as String: height,
        kCVPixelBufferIOSurfacePropertiesKey as String: [:] as [String: Any],
    ])
    let aIn = AVAssetWriterInput(mediaType: .audio, outputSettings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000,
        AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 96_000,
    ])
    writer.add(vIn); writer.add(aIn)
    guard writer.startWriting() else {
        throw writer.error ?? TestFailure.assertion("startWriting failed for \(url.lastPathComponent)")
    }
    writer.startSession(atSourceTime: .zero)

    var times: [CMTime] = []
    if vfr {
        var t: Int64 = 0
        let pattern: [Int64] = [18, 48, 34, 22, 44, 34]
        var i = 0
        while t < 1000 { times.append(CMTime(value: t, timescale: 1000)); t += pattern[i % pattern.count]; i += 1 }
    } else {
        for f in 0..<30 { times.append(CMTime(value: CMTimeValue(f), timescale: 30)) }
    }

    let pbAttrs: CFDictionary = [kCVPixelBufferIOSurfacePropertiesKey as String: [:] as [String: Any]] as CFDictionary
    let fmtDesc = makePCMFormatDesc()
    let group = DispatchGroup()
    var vIdx = 0; var vDone = false
    group.enter()
    vIn.requestMediaDataWhenReady(on: DispatchQueue(label: "fixture.video")) {
        while !vDone && vIn.isReadyForMoreMediaData {
            if vIdx >= times.count || writer.status == .failed { vDone = true; vIn.markAsFinished(); group.leave(); return }
            var pb: CVPixelBuffer?
            let status = CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, pbAttrs, &pb)
            if status == kCVReturnSuccess, let px = pb {
                CVPixelBufferLockBaseAddress(px, [])
                if let base = CVPixelBufferGetBaseAddress(px) { memset(base, 0x40, CVPixelBufferGetBytesPerRow(px) * height) }
                CVPixelBufferUnlockBaseAddress(px, [])
                adaptor.append(px, withPresentationTime: times[vIdx])
            }
            vIdx += 1
        }
    }

    let totalSamples = 48000; var offset = 0; var aDone = false
    group.enter()
    aIn.requestMediaDataWhenReady(on: DispatchQueue(label: "fixture.audio")) {
        while !aDone && aIn.isReadyForMoreMediaData {
            if offset >= totalSamples || writer.status == .failed { aDone = true; aIn.markAsFinished(); group.leave(); return }
            let count = min(1024, totalSamples - offset)
            if let sb = makeAudioSampleBuffer(offset: offset, count: count, format: fmtDesc) { aIn.append(sb) }
            offset += count
        }
    }
    group.wait()
    writer.endSession(atSourceTime: CMTime(value: 1000, timescale: 1000))
    let sem = DispatchSemaphore(value: 0)
    writer.finishWriting { sem.signal() }
    sem.wait()
    guard writer.status == .completed else {
        throw writer.error ?? TestFailure.assertion("video fixture failed for \(url.lastPathComponent)")
    }
}

private func makeAudioClip(url: URL) throws {
    try? FileManager.default.removeItem(at: url)
    let writer = try AVAssetWriter(outputURL: url, fileType: .m4a)
    let aIn = AVAssetWriterInput(mediaType: .audio, outputSettings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000,
        AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 96_000,
    ])
    writer.add(aIn)
    guard writer.startWriting() else {
        throw writer.error ?? TestFailure.assertion("audio startWriting failed")
    }
    writer.startSession(atSourceTime: .zero)
    let fmtDesc = makePCMFormatDesc()
    let totalSamples = 48000; var offset = 0; var done = false
    let group = DispatchGroup()
    group.enter()
    aIn.requestMediaDataWhenReady(on: DispatchQueue(label: "fixture.audio.only")) {
        while !done && aIn.isReadyForMoreMediaData {
            if offset >= totalSamples || writer.status == .failed { done = true; aIn.markAsFinished(); group.leave(); return }
            let count = min(1024, totalSamples - offset)
            if let sb = makeAudioSampleBuffer(offset: offset, count: count, format: fmtDesc) { aIn.append(sb) }
            offset += count
        }
    }
    group.wait()
    writer.endSession(atSourceTime: CMTime(value: 1000, timescale: 1000))
    let sem = DispatchSemaphore(value: 0)
    writer.finishWriting { sem.signal() }
    sem.wait()
    guard writer.status == .completed else {
        throw writer.error ?? TestFailure.assertion("audio fixture failed")
    }
}

private func makePCMFormatDesc() -> CMAudioFormatDescription? {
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

private func makeAudioSampleBuffer(offset: Int, count: Int, format: CMAudioFormatDescription?) -> CMSampleBuffer? {
    var pcm = [Float](repeating: 0, count: count * 2)
    for i in 0..<count {
        let t = Double(offset + i) / 48000.0
        let sample = Float(0.25 * sin(2.0 * Double.pi * 440.0 * t))
        pcm[i * 2] = sample; pcm[i * 2 + 1] = sample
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

private func makeStillImage(url: URL, width: Int, height: Int) throws {
    let cs = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { throw TestFailure.assertion("failed to allocate CGContext") }
    ctx.setFillColor(red: 0.2, green: 0.5, blue: 0.8, alpha: 1.0)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    guard let img = ctx.makeImage(),
          let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
    else { throw TestFailure.assertion("failed to create PNG destination") }
    CGImageDestinationAddImage(dest, img, nil)
    guard CGImageDestinationFinalize(dest) else { throw TestFailure.assertion("failed to finalize PNG") }
}

private func makePatchedAV1(from source: URL, to dest: URL) throws {
    var bytes = [UInt8](try Data(contentsOf: source))
    let needle: [UInt8] = [0x61, 0x76, 0x63, 0x31] // "avc1"
    let replacement: [UInt8] = [0x61, 0x76, 0x30, 0x31] // "av01"
    var replaced = 0
    if bytes.count >= 4 {
        for i in 0...(bytes.count - 4) {
            if bytes[i] == needle[0] && bytes[i + 1] == needle[1] && bytes[i + 2] == needle[2] && bytes[i + 3] == needle[3] {
                bytes[i] = replacement[0]; bytes[i + 1] = replacement[1]
                bytes[i + 2] = replacement[2]; bytes[i + 3] = replacement[3]
                replaced += 1
            }
        }
    }
    try require(replaced > 0, "expected avc1 fourcc in H.264 fixture")
    try Data(bytes).write(to: dest)
}
