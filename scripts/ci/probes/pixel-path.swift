// Decodes the files kept by export_revision_tests (EXEC_CI_KEEP_ARTIFACTS) at every stage of the pixel
// path, so the same MP4 can be compared between the CI runner and a Mac:
//   mp4 --AVAssetReader--> raw BGRA  |  helper Frame --> png  |  sips --> bmp  |  test read
import AVFoundation
import AppKit
import CoreGraphics
import ImageIO

func rgbText(_ r: UInt8, _ g: UInt8, _ b: UInt8) -> String { "(\(r),\(g),\(b))" }

func readerPixel(_ url: URL, ms: Int) -> String {
    let asset = AVURLAsset(url: url)
    guard let track = asset.tracks(withMediaType: .video).first, let reader = try? AVAssetReader(asset: asset) else { return "no track" }
    let out = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
    reader.timeRange = CMTimeRange(start: CMTime(value: Int64(ms), timescale: 1000), duration: CMTime(value: 200, timescale: 1000))
    reader.add(out)
    guard reader.startReading(), let sample = out.copyNextSampleBuffer(), let pb = CMSampleBufferGetImageBuffer(sample) else { return "no sample" }
    CVPixelBufferLockBaseAddress(pb, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
    let w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb), stride = CVPixelBufferGetBytesPerRow(pb)
    let p = CVPixelBufferGetBaseAddress(pb)!.assumingMemoryBound(to: UInt8.self) + (h / 2) * stride + (w / 2) * 4
    let attach = CVBufferCopyAttachments(pb, .shouldPropagate) as? [String: Any]
    let matrix = attach?[kCVImageBufferYCbCrMatrixKey as String] ?? "none"
    return "\(rgbText(p[2], p[1], p[0])) matrix=\(matrix) primaries=\(attach?[kCVImageBufferColorPrimariesKey as String] ?? "none")"
}

func pngPixel(_ url: URL) -> String {
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil), let cg = CGImageSourceCreateImageAtIndex(src, 0, nil),
          let raw = cg.dataProvider?.data, let bytes = CFDataGetBytePtr(raw) else { return "unreadable" }
    let bpp = cg.bitsPerPixel / 8
    let p = bytes + (cg.height / 2) * cg.bytesPerRow + (cg.width / 2) * bpp
    let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [String: Any]
    let profile = props?[kCGImagePropertyProfileName as String] ?? "none"
    return "raw=\(rgbText(p[0], p[1], p[2])) space=\((cg.colorSpace?.name).map { $0 as String } ?? "unnamed") profile=\(profile) bpp=\(bpp)"
}

func bmpPixel(_ url: URL) -> String {
    guard let d = try? Data(contentsOf: url), d.count > 54 else { return "unreadable" }
    let b = [UInt8](d)
    let offset = Int(UInt32(b[10]) | UInt32(b[11]) << 8 | UInt32(b[12]) << 16 | UInt32(b[13]) << 24)
    let width = Int(Int32(bitPattern: UInt32(b[18]) | UInt32(b[19]) << 8 | UInt32(b[20]) << 16 | UInt32(b[21]) << 24))
    let height = abs(Int(Int32(bitPattern: UInt32(b[22]) | UInt32(b[23]) << 8 | UInt32(b[24]) << 16 | UInt32(b[25]) << 24)))
    let bpp = Int(UInt16(b[28]) | UInt16(b[29]) << 8) / 8
    let stride = (width * bpp + 3) / 4 * 4
    let p = offset + (height / 2) * stride + (width / 2) * bpp
    return rgbText(b[p + 2], b[p + 1], b[p])
}

setvbuf(stdout, nil, _IOLBF, 0)
let root = URL(fileURLWithPath: CommandLine.arguments.dropFirst().first ?? ".")
let tags = ((try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []).sorted()
for tag in tags {
    let dir = root.appendingPathComponent(tag)
    guard let ms = (try? String(contentsOf: dir.appendingPathComponent("at_ms"), encoding: .utf8)).flatMap({ Int($0) }) else { continue }
    let tested = (try? String(contentsOf: dir.appendingPathComponent("test_rgb"), encoding: .utf8)) ?? "?"
    print("\(tag) @\(ms)ms  mp4->BGRA \(readerPixel(dir.appendingPathComponent("export.mp4"), ms: ms))  | png \(pngPixel(dir.appendingPathComponent("frame.png")))  | bmp \(bmpPixel(dir.appendingPathComponent("frame.bmp")))  | test read \(tested)")
}
