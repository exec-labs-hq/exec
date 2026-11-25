import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO

/// One instance per export, with tone state confined to the serial video pump.
final class VideoWatermark {
    let left: Int
    let top: Int
    let width: Int
    let height: Int
    private let silver: WatermarkInk
    private let charcoal: WatermarkInk
    private var globalUsesSilver: Bool?
    private var cellUsesSilver: [Bool?]

    init(frameWidth: Int, frameHeight: Int) throws {
        // Scale from the approved 1080p corner placement. Even bounds align with the 4:2:0 chroma grid.
        let evenW = max(2, frameWidth & ~1)
        let evenH = max(2, frameHeight & ~1)
        let shortEdge = min(frameWidth, frameHeight)
        let rightInset = max(2, (shortEdge * 44 / 1080) & ~1)
        let rawWidth = max(8, (shortEdge * 153 / 1080) & ~1)
        let rawHeight = max(2, (shortEdge * 44 / 1080) & ~1)
        let width = max(2, min(rawWidth, evenW) & ~1)
        let height = max(2, min(rawHeight, evenH) & ~1)
        self.width = width
        self.height = height
        left = max(0, (evenW - rightInset - width) & ~1)
        // Portrait frames inset below mobile status-bar chrome (~3.75% of H, 72px at 1080x1920), well above 9% top captions.
        let rawTop = frameHeight > frameWidth
            ? max(2, (frameHeight * 72 / 1920) & ~1)
            : max(2, (shortEdge * 20 / 1080) & ~1)
        top = max(0, min(rawTop, evenH - height) & ~1)
        cellUsesSilver = [Bool?](repeating: nil, count: width * height)

        guard let url = Bundle.main.url(forResource: "exec-export-watermark", withExtension: "png"),
              let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let atlas = CGImageSourceCreateImageAtIndex(source, 0, nil),
              atlas.width == 612, atlas.height == 352,
              let lightInk = atlas.cropping(to: CGRect(x: 0, y: 0, width: 612, height: 176)),
              let darkInk = atlas.cropping(to: CGRect(x: 0, y: 176, width: 612, height: 176)) else {
            throw HelperError(code: .exportFailed, message: "Could not load the Exec export watermark.")
        }
        silver = try WatermarkInk(lightInk, width: width, height: height)
        charcoal = try WatermarkInk(darkInk, width: width, height: height)
    }

    /// The caller owns a writable copy of the sample. Blend only the corner and leave its timing intact.
    func apply(to sample: CMSampleBuffer) -> Bool {
        guard let buffer = CMSampleBufferGetImageBuffer(sample),
              CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
              CVPixelBufferGetWidth(buffer) >= left + width, CVPixelBufferGetHeight(buffer) >= top + height,
              CVPixelBufferLockBaseAddress(buffer, []) == kCVReturnSuccess else { return false }
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let yBase = CVPixelBufferGetBaseAddressOfPlane(buffer, 0)?.assumingMemoryBound(to: UInt8.self),
              let uvBase = CVPixelBufferGetBaseAddressOfPlane(buffer, 1)?.assumingMemoryBound(to: UInt8.self)
        else { return false }

        let yStride = CVPixelBufferGetBytesPerRowOfPlane(buffer, 0)
        let uvStride = CVPixelBufferGetBytesPerRowOfPlane(buffer, 1)
        let y = yBase + top * yStride + left
        let uv = uvBase + (top / 2) * uvStride + left
        let weights = computeSilverWeights(y, stride: yStride)

        for row in 0..<height {
            let rowBase = row * width
            for column in 0..<width {
                let idx = rowBase + column
                let w = weights[idx]
                let sPx = silver.luma[idx]
                let cPx = charcoal.luma[idx]
                let alpha = (Int(sPx.alpha) * w + Int(cPx.alpha) * (256 - w) + 128) >> 8
                guard alpha > 0 else { continue }
                let val = (Int(sPx.value) * w + Int(cPx.value) * (256 - w) + 128) >> 8
                let offset = row * yStride + column
                y[offset] = UInt8(val + (Int(y[offset]) * (255 - alpha) + 127) / 255)
            }
        }

        for row in 0..<(height / 2) {
            for column in 0..<(width / 2) {
                let alpha = Int(silver.chromaAlpha[row * (width / 2) + column])
                guard alpha > 0 else { continue }
                let offset = row * uvStride + column * 2
                uv[offset] = Self.tintChroma(uv[offset], alpha: alpha)
                uv[offset + 1] = Self.tintChroma(uv[offset + 1], alpha: alpha)
            }
        }
        return true
    }

    private func computeSilverWeights(_ y: UnsafePointer<UInt8>, stride rowStride: Int) -> [Int] {
        let rx = max(2, min(5, width / 28))
        let ry = max(1, min(4, height / 10))
        let count = width * height
        var hBlur = [Int](repeating: 0, count: count)
        for r in 0..<height {
            let srcRow = y + r * rowStride
            let dstBase = r * width
            for c in 0..<width {
                let c0 = max(0, c - rx)
                let c1 = min(width - 1, c + rx)
                var s = 0
                for k in c0...c1 { s += Int(srcRow[k]) }
                let n = c1 - c0 + 1
                hBlur[dstBase + c] = (s + n / 2) / n
            }
        }
        var local = [Int](repeating: 0, count: count)
        var minL = 255
        var maxL = 0
        var sumL = 0
        for r in 0..<height {
            let r0 = max(0, r - ry)
            let r1 = min(height - 1, r + ry)
            let n = r1 - r0 + 1
            let dstBase = r * width
            for c in 0..<width {
                var s = 0
                for k in r0...r1 { s += hBlur[k * width + c] }
                let v = (s + n / 2) / n
                local[dstBase + c] = v
                if v < minL { minL = v }
                if v > maxL { maxL = v }
                sumL += v
            }
        }
        let meanL = sumL / max(1, count)
        let gThreshold = globalUsesSilver.map { $0 ? 150 : 121 } ?? 134
        let gSilver = meanL < gThreshold
        globalUsesSilver = gSilver
        if maxL - minL < 28 {
            for i in 0..<count { cellUsesSilver[i] = gSilver }
            return [Int](repeating: gSilver ? 256 : 0, count: count)
        }
        var raw = [Int](repeating: 0, count: count)
        for i in 0..<count {
            let thr = cellUsesSilver[i].map { $0 ? 150 : 121 } ?? 134
            let useSil = local[i] < thr
            cellUsesSilver[i] = useSil
            raw[i] = useSil ? 256 : 0
        }
        var feathered = [Int](repeating: 0, count: count)
        for r in 0..<height {
            let rPrev = max(0, r - 1) * width
            let rCurr = r * width
            let rNext = min(height - 1, r + 1) * width
            for c in 0..<width {
                let cPrev = max(0, c - 1)
                let cNext = min(width - 1, c + 1)
                let top3 = raw[rPrev + cPrev] + 2 * raw[rPrev + c] + raw[rPrev + cNext]
                let mid3 = raw[rCurr + cPrev] + 2 * raw[rCurr + c] + raw[rCurr + cNext]
                let bot3 = raw[rNext + cPrev] + 2 * raw[rNext + c] + raw[rNext + cNext]
                feathered[rCurr + c] = (top3 + 2 * mid3 + bot3 + 8) >> 4
            }
        }
        return feathered
    }

    private static func tintChroma(_ value: UInt8, alpha: Int) -> UInt8 {
        UInt8((Int(value) * (255 - alpha) + 128 * alpha + 127) / 255)
    }
}

/// Prepared once at export size. Chroma opacity is averaged over each 2x2 luma block.
private struct WatermarkInk {
    struct Pixel {
        let value: UInt8
        let alpha: UInt8
    }

    let luma: [Pixel]
    let chromaAlpha: [UInt8]

    init(_ image: CGImage, width: Int, height: Int) throws {
        let rowBytes = width * 4
        guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                  data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: rowBytes,
                  space: colorSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              ), let rgba = context.data?.assumingMemoryBound(to: UInt8.self) else {
            throw HelperError(code: .exportFailed, message: "Could not prepare the Exec export watermark.")
        }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        var luma: [Pixel] = []
        luma.reserveCapacity(width * height)
        for index in 0..<(width * height) {
            let offset = index * 4
            let alpha = Int(rgba[offset + 3])
            // RGB is already premultiplied. Include the video-range black pedestal in the premultiplied Y.
            let gray = (54 * Int(rgba[offset]) + 183 * Int(rgba[offset + 1]) + 19 * Int(rgba[offset + 2]) + 128) / 256
            let videoLuma = (16 * alpha + 219 * gray + 127) / 255
            luma.append(Pixel(value: UInt8(videoLuma), alpha: UInt8(alpha)))
        }
        var chromaAlpha: [UInt8] = []
        chromaAlpha.reserveCapacity(width * height / 4)
        for row in stride(from: 0, to: height, by: 2) {
            for column in stride(from: 0, to: width, by: 2) {
                let index = row * width + column
                let sum = Int(luma[index].alpha) + Int(luma[index + 1].alpha)
                    + Int(luma[index + width].alpha) + Int(luma[index + width + 1].alpha)
                chromaAlpha.append(UInt8((sum + 2) / 4))
            }
        }
        self.luma = luma
        self.chromaAlpha = chromaAlpha
    }
}
