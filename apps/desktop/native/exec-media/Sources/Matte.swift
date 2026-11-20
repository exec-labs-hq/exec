import Accelerate
import Foundation

final class Matte {
    private static let stripRows = 64

    // Maps BGRA (Wb, Wg, Wr, Wa) -> (0, 0, 0, clamp((766 - Wb - Wg - Wr) / 3, 0, 255))
    private static let whiteMatrix: [Int16] = [
        0, 0, 0, -1,
        0, 0, 0, -1,
        0, 0, 0, -1,
        0, 0, 0,  0,
    ]
    private static let whitePostBias: [Int32] = [0, 0, 0, 766]

    // Maps BGRA (Bb, Bg, Br, Ba) -> (Bb, Bg, Br, clamp((Bb + Bg + Br + 1) / 3, 0, 255))
    private static let blackMatrix: [Int16] = [
        3, 0, 0, 1,
        0, 3, 0, 1,
        0, 0, 3, 1,
        0, 0, 0, 0,
    ]
    private static let blackPostBias: [Int32] = [0, 0, 0, 1]

    let width: Int
    let height: Int
    let blackBuffer: UnsafeMutablePointer<UInt8>
    let whiteBuffer: UnsafeMutablePointer<UInt8>
    private let scratchStrip: UnsafeMutablePointer<UInt8>

    init(width: Int, height: Int) {
        self.width = width
        self.height = height
        let frameBytes = max(1, width * height * 4)
        let stripBytes = max(1, min(max(1, height), Self.stripRows) * width * 4)
        blackBuffer = .allocate(capacity: frameBytes)
        whiteBuffer = .allocate(capacity: frameBytes)
        scratchStrip = .allocate(capacity: stripBytes)
    }

    deinit {
        blackBuffer.deallocate()
        whiteBuffer.deallocate()
        scratchStrip.deallocate()
    }

    func solve(into dst: UnsafeMutablePointer<UInt8>, dstRowBytes: Int) {
        guard width > 0 && height > 0 else { return }
        let srcRowBytes = width * 4
        let flags = vImage_Flags(kvImageDoNotTile)
        var y = 0
        while y < height {
            let rows = min(Self.stripRows, height - y)
            let hCount = vImagePixelCount(rows)
            let wCount = vImagePixelCount(width)
            var srcW = vImage_Buffer(
                data: whiteBuffer.advanced(by: y * srcRowBytes),
                height: hCount, width: wCount, rowBytes: srcRowBytes
            )
            var srcB = vImage_Buffer(
                data: blackBuffer.advanced(by: y * srcRowBytes),
                height: hCount, width: wCount, rowBytes: srcRowBytes
            )
            var scratch = vImage_Buffer(
                data: scratchStrip,
                height: hCount, width: wCount, rowBytes: srcRowBytes
            )
            var out = vImage_Buffer(
                data: dst.advanced(by: y * dstRowBytes),
                height: hCount, width: wCount, rowBytes: dstRowBytes
            )

            _ = vImageMatrixMultiply_ARGB8888(&srcW, &scratch, Self.whiteMatrix, 3, nil, Self.whitePostBias, flags)
            _ = vImageMatrixMultiply_ARGB8888(&srcB, &out, Self.blackMatrix, 3, nil, Self.blackPostBias, flags)
            // scratch byte 0 is 0, so ARGB premultiplied blend leaves bytes 0..2 (B,G,R) intact and saturating-adds byte 3 (alpha).
            _ = vImagePremultipliedAlphaBlend_ARGB8888(&scratch, &out, &out, flags)
            y += rows
        }
    }
}
