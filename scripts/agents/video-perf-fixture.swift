// Writes one solid-colour H.264 clip: video-perf-fixture <out.mp4> <width> <height> <seconds> <fps>.
// Compiled and run only by scripts/agents/video-perf.mjs to build 1080p and 4K measurement fixtures.
import AVFoundation
import Foundation

let args = CommandLine.arguments
guard args.count == 6, let width = Int(args[2]), let height = Int(args[3]), let seconds = Int(args[4]), let fps = Int(args[5]) else {
    FileHandle.standardError.write(Data("usage: out width height seconds fps\n".utf8)); exit(2)
}
let url = URL(fileURLWithPath: args[1])
try? FileManager.default.removeItem(at: url)
let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
    AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
    AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: width * height * 3],
])
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
    kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
])
writer.add(input); writer.startWriting(); writer.startSession(atSourceTime: .zero)
let frames = seconds * fps
for f in 0..<frames {
    while !input.isReadyForMoreMediaData { usleep(1000) }
    var buffer: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &buffer)
    guard let px = buffer else { continue }
    CVPixelBufferLockBaseAddress(px, [])
    let base = CVPixelBufferGetBaseAddress(px)!.assumingMemoryBound(to: UInt8.self)
    let stride = CVPixelBufferGetBytesPerRow(px)
    // A moving band keeps the encoder honest without per-pixel work: fill rows by a cheap pattern.
    let shade = UInt8((f * 3) & 255)
    for y in 0..<height { memset(base + y * stride, Int32((y + Int(shade)) & 255), width * 4) }
    CVPixelBufferUnlockBaseAddress(px, [])
    adaptor.append(px, withPresentationTime: CMTime(value: CMTimeValue(f), timescale: CMTimeScale(fps)))
}
input.markAsFinished()
writer.endSession(atSourceTime: CMTime(value: CMTimeValue(frames), timescale: CMTimeScale(fps)))
let done = DispatchSemaphore(value: 0); writer.finishWriting { done.signal() }; done.wait()
exit(writer.status == .completed ? 0 : 1)
