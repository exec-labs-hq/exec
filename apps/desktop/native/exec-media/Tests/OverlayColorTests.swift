import AVFoundation
import Foundation

/// The overlay is an intermediate file that is decoded again during export. Untagged, it was read back with a
/// different matrix than the final video is tagged with, which shifted pure red from (253,0,0) to (226,30,0).
func overlayColorTests(jobDir: URL) -> [(String, () throws -> Void)] {
    func settings(forceProRes: Bool) throws -> [String: Any] {
        let url = jobDir.appendingPathComponent("overlay-color-\(forceProRes).mov")
        try? FileManager.default.removeItem(at: url)
        let writer = try AVAssetWriter(outputURL: url, fileType: .mov)
        return OverlayWriter.selectCodec(writer: writer, width: 64, height: 64, fps: 30, forceProRes: forceProRes).settings
    }
    func requireRec709(_ settings: [String: Any], _ label: String) throws {
        let color = settings[AVVideoColorPropertiesKey] as? [String: String]
        try require(color?[AVVideoColorPrimariesKey] == AVVideoColorPrimaries_ITU_R_709_2, "\(label) overlay primaries are not Rec.709")
        try require(color?[AVVideoTransferFunctionKey] == AVVideoTransferFunction_ITU_R_709_2, "\(label) overlay transfer is not Rec.709")
        try require(color?[AVVideoYCbCrMatrixKey] == AVVideoYCbCrMatrix_ITU_R_709_2, "\(label) overlay matrix is not Rec.709")
    }
    return [
        ("overlay codecs are tagged Rec.709 like the exported video", {
            try requireRec709(try settings(forceProRes: true), "ProRes 4444")
            try requireRec709(try settings(forceProRes: false), "default")
        }),
    ]
}
