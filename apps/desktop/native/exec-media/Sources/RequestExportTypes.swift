import Foundation

enum VisualItemKind: String {
    case video
    case image
}

enum FitMode: String {
    case cover
    case contain
}

enum StillMotionKind: String {
    case none
    case zoomIn = "zoom-in"
    case zoomOut = "zoom-out"
    case panLeft = "pan-left"
    case panRight = "pan-right"
}

enum TransitionKind: String {
    case dissolve
    case fadeBlack = "fade-black"
    case wipeLeft = "wipe-left"
    case wipeRight = "wipe-right"
    case slideLeft = "slide-left"
    case slideRight = "slide-right"
}

struct TransitionSpec: Equatable {
    let kind: TransitionKind
    let frames: Int
}

struct ExportSettings: Equatable {
    let width: Int
    let height: Int
    let fps: Int
    let videoKbps: Int
    let audioKbps: Int
    let keyframeSec: Int
}

struct VisualItem {
    let id: String
    let track: Int
    let kind: VisualItemKind
    let path: String
    let startF: Int
    let durF: Int
    let inMs: Int
    let speed: Double
    let fit: FitMode
    let stillMotion: StillMotionKind
    let transitionIn: TransitionSpec?
}

struct OverlayItem {
    let file: String
    let startF: Int
    let endF: Int
    let zOrder: Int?

    init(file: String, startF: Int, endF: Int, zOrder: Int? = nil) {
        self.file = file
        self.startF = startF
        self.endF = endF
        self.zOrder = zOrder
    }
}

struct VolumePointSpec: Equatable {
    let tMs: Double
    let v: Double
}

struct AudioItem {
    let id: String
    let path: String
    let startF: Int
    let durF: Int
    let inMs: Int
    let speed: Double
    let points: [VolumePointSpec]
}

struct ExportSpec {
    let v: Int
    let mode: String?
    let roots: [String]
    let jobDir: String
    let outDir: String
    let name: String
    let settings: ExportSettings
    let durationF: Int
    let visual: [VisualItem]
    let overlays: [OverlayItem]
    let audio: [AudioItem]

    var outputFilePath: String {
        let fileName = name.lowercased().hasSuffix(".mp4") ? name : "\(name).mp4"
        return (outDir as NSString).appendingPathComponent(fileName)
    }
}

struct BounceRequest {
    let v: Int
    let mode: String?
    let roots: [String]
    let jobDir: String
    let allowedOutputDirs: [String]
    let outPath: String
    let fps: Int
    let durationF: Int
    let audioKbps: Int
    let audio: [AudioItem]
}
