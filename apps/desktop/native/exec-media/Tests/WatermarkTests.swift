import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO

func watermarkTests(jobDir: URL, rootsDir: URL) -> [(String, () throws -> Void)] {
    [
        ("export adapts the Exec mark to the composed corner without a badge or flicker", {
            let paths = try [22, 138, 236].map { tone in
                let url = rootsDir.appendingPathComponent("watermark-\(tone).png")
                try writeWatermarkTestStill(at: url, level: CGFloat(tone) / 255)
                return url.path
            }
            for (width, height, markRow) in [(640, 360, 12), (360, 640, 31)] {
                let name = "watermark-\(width)x\(height)"
                let shots = [0, 1, 2, 1].enumerated().map { index, tone in
                    ["id": "shot-\(index)", "kind": "image", "path": paths[tone],
                     "track": 0, "startF": index * 4, "durF": 4, "inMs": 0, "speed": 1, "fit": "cover"] as [String: Any]
                }
                let (code, result) = try ExportFixtures.runCLI("export", payload: [
                    "v": 1, "roots": [rootsDir.path], "jobDir": jobDir.path,
                    "outDir": jobDir.path, "name": name, "durationF": 16,
                    "settings": ["width": width, "height": height, "fps": 30,
                                 "videoKbps": 4000, "audioKbps": 192, "keyframeSec": 2],
                    "visual": shots, "overlays": [], "audio": [],
                ], jobDir: jobDir, tag: name)
                try require(code == 0, "watermark export failed: \(result)")
                let output = jobDir.appendingPathComponent("\(name).mp4")
                let frames = try ExportFixtures.inspectFrames(
                    url: output, sampleIndices: [0, 5, 8, 13], sampleRow: markRow
                )
                try require(frames.count == 16, "expected 16 decoded frames")
                for (index, expected, silver) in [(0, 22, true), (5, 138, true), (8, 236, false), (13, 138, false)] {
                    guard let row = frames.rows[index] else { throw TestFailure.assertion("missing frame \(index)") }
                    let wordmark = row[(width - 49)..<(width - 15)].map { Int($0.0) }
                    let ink = silver ? wordmark.max() ?? 0 : wordmark.min() ?? 255
                    let center = Int(row[width / 2].0)
                    let edge = Int(row[width - 5].0)
                    try require(abs(center - expected) < 10 && abs(edge - center) < 5, "footage changed outside the mark")
                    try require(abs(Int(row[width - 52].0) - center) < 10, "gap between the icon and wordmark was filled")
                    try require(silver ? ink > 180 : ink < 110, "unexpected wordmark tone \(ink) on frame \(index)")
                }
                if height > width {
                    let statusFrames = try ExportFixtures.inspectFrames(url: output, sampleIndices: [0], sampleRow: 12)
                    let statusRow = statusFrames.rows[0]!
                    try require(abs(Int(statusRow[width - 30].0) - 22) < 8, "portrait status-bar zone should stay clear")
                }
            }
        }),
        ("watermark adapts locally across split dark/light backgrounds without mid-gray noise flicker", {
            let splitURL = rootsDir.appendingPathComponent("watermark-split.png")
            try writeSplitStill(at: splitURL, width: 1280, height: 720, splitX: 1214, leftTone: 20, rightTone: 235)
            let noisyA = rootsDir.appendingPathComponent("watermark-noisy-a.png")
            let noisyB = rootsDir.appendingPathComponent("watermark-noisy-b.png")
            try writeNoisyMidGrayStill(at: noisyA, width: 1280, height: 720, low: 128, high: 135, phase: 0)
            try writeNoisyMidGrayStill(at: noisyB, width: 1280, height: 720, low: 129, high: 136, phase: 1)

            let (sCode, sRes) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootsDir.path], "jobDir": jobDir.path, "outDir": jobDir.path,
                "name": "watermark-split-720p", "durationF": 6,
                "settings": ["width": 1280, "height": 720, "fps": 30, "videoKbps": 6000, "audioKbps": 192, "keyframeSec": 2],
                "visual": [["id": "sp", "kind": "image", "path": splitURL.path, "track": 0, "startF": 0, "durF": 6, "inMs": 0, "speed": 1, "fit": "cover"]],
                "overlays": [], "audio": [],
            ], jobDir: jobDir, tag: "wm-split")
            try require(sCode == 0, "split watermark export failed: \(sRes)")
            let splitOut = jobDir.appendingPathComponent("watermark-split-720p.mp4")
            let splitFrames = try ExportFixtures.inspectFrames(url: splitOut, sampleIndices: [2], sampleRow: 26)
            let sRow = splitFrames.rows[2]!
            let iconPeak = sRow[1150..<1172].map { Int($0.0) }.max() ?? 0
            let leftWordmarkPeak = sRow[1178..<1210].map { Int($0.0) }.max() ?? 0
            let rightWordmarkMin = sRow[1218..<1250].map { Int($0.0) }.min() ?? 255
            try require(iconPeak > 175, "icon on dark side lost contrast: \(iconPeak)")
            try require(leftWordmarkPeak > 175, "left wordmark on dark side should use silver, got \(leftWordmarkPeak)")
            try require(rightWordmarkMin < 115, "right wordmark on light side should use charcoal, got \(rightWordmarkMin)")

            let noisyVisual = (0..<6).map { i in
                ["id": "n\(i)", "kind": "image", "path": (i % 2 == 0 ? noisyA : noisyB).path,
                 "track": 0, "startF": i, "durF": 1, "inMs": 0, "speed": 1, "fit": "cover"] as [String: Any]
            }
            let (nCode, nRes) = try ExportFixtures.runCLI("export", payload: [
                "v": 1, "roots": [rootsDir.path], "jobDir": jobDir.path, "outDir": jobDir.path,
                "name": "watermark-noisy-720p", "durationF": 6,
                "settings": ["width": 1280, "height": 720, "fps": 30, "videoKbps": 6000, "audioKbps": 192, "keyframeSec": 2],
                "visual": noisyVisual, "overlays": [], "audio": [],
            ], jobDir: jobDir, tag: "wm-noisy")
            try require(nCode == 0, "noisy mid-gray watermark export failed: \(nRes)")
            let noisyOut = jobDir.appendingPathComponent("watermark-noisy-720p.mp4")
            let noisyFrames = try ExportFixtures.inspectFrames(url: noisyOut, sampleIndices: [0, 1, 2, 3, 4, 5], sampleRow: 26)
            for f in 0..<6 {
                let r = noisyFrames.rows[f]!
                let leftPeak = r[1178..<1210].map { Int($0.0) }.max() ?? 0
                let rightPeak = r[1218..<1250].map { Int($0.0) }.max() ?? 0
                try require(leftPeak > 170 && rightPeak > 170, "noisy mid-gray frame \(f) flickered or split: \(leftPeak), \(rightPeak)")
            }
        }),
        ("watermark clamps ultra-small frames and insets 9:16 portrait below status bar above 9% captions", {
            let tiny8 = try VideoWatermark(frameWidth: 8, frameHeight: 8)
            try require(tiny8.left >= 0 && tiny8.left + tiny8.width <= 8, "8x8 left/width out of bounds: \(tiny8.left)+\(tiny8.width)")
            try require(tiny8.top >= 0 && tiny8.top + tiny8.height <= 8, "8x8 top/height out of bounds: \(tiny8.top)+\(tiny8.height)")

            let tiny16 = try VideoWatermark(frameWidth: 16, frameHeight: 16)
            try require(tiny16.left >= 0 && tiny16.left + tiny16.width <= 16, "16x16 out of bounds")
            let sb16 = try makeNV12SampleBuffer(width: 16, height: 16, yVal: 40)
            try require(tiny16.apply(to: sb16), "VideoWatermark.apply failed on 16x16 NV12 frame")

            let portrait = try VideoWatermark(frameWidth: 1080, frameHeight: 1920)
            try require(portrait.top >= 68 && portrait.top <= 76, "1080x1920 top expected 68..76, got \(portrait.top)")
            try require(portrait.top + portrait.height <= 140, "1080x1920 watermark bottom must stay well above y=173")
        }),
    ]
}

private func writeWatermarkTestStill(at url: URL, level: CGFloat) throws {
    guard let context = CGContext(
        data: nil, width: 16, height: 16, bitsPerComponent: 8, bytesPerRow: 64,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ), let file = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else {
        throw TestFailure.assertion("could not create watermark fixture")
    }
    context.setFillColor(red: level, green: level, blue: level, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: 16, height: 16))
    guard let image = context.makeImage() else { throw TestFailure.assertion("could not draw watermark fixture") }
    CGImageDestinationAddImage(file, image, nil)
    try require(CGImageDestinationFinalize(file), "could not write watermark fixture")
}

private func writeSplitStill(at url: URL, width: Int, height: Int, splitX: Int, leftTone: Int, rightTone: Int) throws {
    guard let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ), let file = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else {
        throw TestFailure.assertion("could not create split fixture")
    }
    let l = CGFloat(leftTone) / 255.0
    let r = CGFloat(rightTone) / 255.0
    context.setFillColor(red: l, green: l, blue: l, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: splitX, height: height))
    context.setFillColor(red: r, green: r, blue: r, alpha: 1)
    context.fill(CGRect(x: splitX, y: 0, width: width - splitX, height: height))
    guard let image = context.makeImage() else { throw TestFailure.assertion("could not draw split fixture") }
    CGImageDestinationAddImage(file, image, nil)
    try require(CGImageDestinationFinalize(file), "could not write split fixture")
}

private func writeNoisyMidGrayStill(at url: URL, width: Int, height: Int, low: UInt8, high: UInt8, phase: Int) throws {
    var pixels = [UInt8](repeating: 255, count: width * height * 4)
    for y in 0..<height {
        for x in 0..<width {
            let v = ((x / 2 + y / 2 + phase) & 1) == 0 ? low : high
            let o = (y * width + x) * 4
            pixels[o] = v; pixels[o + 1] = v; pixels[o + 2] = v; pixels[o + 3] = 255
        }
    }
    let cs = CGColorSpaceCreateDeviceRGB()
    guard let provider = CGDataProvider(data: Data(pixels) as CFData),
          let image = CGImage(
              width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
              space: cs, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
              provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent
          ),
          let file = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else {
        throw TestFailure.assertion("could not create noisy fixture")
    }
    CGImageDestinationAddImage(file, image, nil)
    try require(CGImageDestinationFinalize(file), "could not write noisy fixture")
}

private func makeNV12SampleBuffer(width: Int, height: Int, yVal: UInt8) throws -> CMSampleBuffer {
    var pb: CVPixelBuffer?
    let status = CVPixelBufferCreate(
        nil, width, height, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, nil, &pb
    )
    guard status == kCVReturnSuccess, let buf = pb else { throw TestFailure.assertion("NV12 alloc failed") }
    CVPixelBufferLockBaseAddress(buf, [])
    if let yBase = CVPixelBufferGetBaseAddressOfPlane(buf, 0) {
        memset(yBase, Int32(yVal), CVPixelBufferGetBytesPerRowOfPlane(buf, 0) * height)
    }
    if let uvBase = CVPixelBufferGetBaseAddressOfPlane(buf, 1) {
        memset(uvBase, 128, CVPixelBufferGetBytesPerRowOfPlane(buf, 1) * (height / 2))
    }
    CVPixelBufferUnlockBaseAddress(buf, [])
    var fmt: CMVideoFormatDescription?
    _ = CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: buf, formatDescriptionOut: &fmt)
    var timing = CMSampleTimingInfo(
        duration: CMTime(value: 1, timescale: 30), presentationTimeStamp: .zero, decodeTimeStamp: .invalid
    )
    var sb: CMSampleBuffer?
    _ = CMSampleBufferCreateForImageBuffer(
        allocator: nil, imageBuffer: buf, dataReady: true, makeDataReadyCallback: nil,
        refcon: nil, formatDescription: fmt!, sampleTiming: &timing, sampleBufferOut: &sb
    )
    return sb!
}
