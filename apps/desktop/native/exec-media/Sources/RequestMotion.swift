import CoreFoundation
import Foundation

enum OverlayCodec: String {
    case hevcAlpha = "hevcAlpha"
    case prores4444 = "prores4444"
}

struct OverlayOutput {
    let file: String
    let startF: Int
    let endF: Int
    let codec: OverlayCodec
    let bytes: Int

    func jsonObject() -> [String: Any] {
        ["file": file, "startF": startF, "endF": endF, "codec": codec.rawValue, "bytes": bytes]
    }
}

enum CaptureJob {
    case frames(times: [Double], outDir: String, maxWidth: Int?)
    case overlay(startF: Int, endF: Int, opaque: Bool, out: String, forceProRes: Bool, clipIds: [String]?)
}

struct CaptureRequest {
    let v: Int
    let roots: [String]
    let jobDir: String
    let outDir: String?
    let page: String
    let assets: [String: Any]
    let width: Int
    let height: Int
    let fps: Int
    let forceProRes: Bool
    let jobs: [CaptureJob]
    let mode: String?

    var hasOverlayJob: Bool {
        for job in jobs {
            if case .overlay = job { return true }
        }
        return false
    }

    var allowedOutputDirs: [String] {
        if let outDir { return [jobDir, outDir] }
        return [jobDir]
    }
}

struct CheckRequest {
    let v: Int
    let roots: [String]
    let jobDir: String
    let page: String
    let assets: [String: Any]
    let width: Int
    let height: Int
    let fps: Int
    let times: [Double]
    let mode: String?
}

extension RequestParser {
    private static let captureKeys: Set<String> = [
        "v", "mode", "roots", "jobDir", "outDir", "page", "assets",
        "width", "height", "fps", "jobs", "forceProRes",
    ]
    private static let checkKeys: Set<String> = [
        "v", "mode", "roots", "jobDir", "page", "assets",
        "width", "height", "fps", "times",
    ]

    static func decodeCapture(_ data: Data) throws -> CaptureRequest {
        let dict = try parseObject(data, allowedKeys: captureKeys)
        let common = try parseCommon(dict, expectedMode: .capture)
        let outDir = try optionalAbsoluteString(dict["outDir"], field: "outDir")
        let page = try requireAbsoluteString(dict["page"], field: "page")
        let assets = try parseAssetMap(dict["assets"])
        let (width, height, fps) = try parseDimensionsAndFps(dict)
        let topForceProRes = try optionalStrictBool(dict["forceProRes"], field: "forceProRes") ?? false
        let jobs = try parseCaptureJobs(dict["jobs"], defaultForceProRes: topForceProRes)
        return CaptureRequest(
            v: common.v, roots: common.roots, jobDir: common.jobDir, outDir: outDir,
            page: page, assets: assets, width: width, height: height, fps: fps,
            forceProRes: topForceProRes, jobs: jobs, mode: common.mode
        )
    }

    static func decodeCheck(_ data: Data) throws -> CheckRequest {
        let dict = try parseObject(data, allowedKeys: checkKeys)
        let common = try parseCommon(dict, expectedMode: .check)
        let page = try requireAbsoluteString(dict["page"], field: "page")
        let assets = try parseAssetMap(dict["assets"])
        let (width, height, fps) = try parseDimensionsAndFps(dict)
        let times = try parseTimesList(dict["times"], field: "times", maxCount: 64, maxVal: 1.0)
        return CheckRequest(
            v: common.v, roots: common.roots, jobDir: common.jobDir,
            page: page, assets: assets, width: width, height: height,
            fps: fps, times: times, mode: common.mode
        )
    }

    private static func parseDimensionsAndFps(_ dict: [String: Any]) throws -> (Int, Int, Int) {
        let width = try requireExactInt(dict["width"], field: "width")
        let height = try requireExactInt(dict["height"], field: "height")
        let fps = try requireExactInt(dict["fps"], field: "fps")
        guard width >= 2 && width <= 8192 && height >= 2 && height <= 8192 && fps >= 1 && fps <= 120 else {
            throw HelperError(code: .invalidRequest, message: "Invalid capture dimensions or fps.")
        }
        return (width, height, fps)
    }

    private static func parseAssetMap(_ raw: Any?) throws -> [String: Any] {
        guard let raw else { return [:] }
        guard let map = raw as? [String: Any], map.count <= 1024 else {
            throw HelperError(code: .invalidRequest, message: "Field 'assets' is invalid.")
        }
        for (key, val) in map {
            guard !key.isEmpty, !(key as NSString).contains("\0") else {
                throw HelperError(code: .invalidRequest, message: "Invalid key in 'assets'.")
            }
            _ = try requireAbsoluteString(val, field: "assets")
        }
        return map
    }

    private static func parseCaptureJobs(_ raw: Any?, defaultForceProRes: Bool) throws -> [CaptureJob] {
        guard let items = raw as? [Any], !items.isEmpty, items.count <= 256 else {
            throw HelperError(code: .invalidRequest, message: "Field 'jobs' must have 1 to 256 entries.")
        }
        var jobs: [CaptureJob] = []
        for item in items {
            guard let obj = item as? [String: Any] else {
                throw HelperError(code: .invalidRequest, message: "Capture job must be an object.")
            }
            let kind = try requireNonEmptyString(obj["kind"], field: "kind")
            if kind == "frames" {
                for k in obj.keys where k != "kind" && k != "times" && k != "outDir" && k != "maxWidth" {
                    throw HelperError(code: .invalidRequest, message: "Unknown field in frames job: \(k).")
                }
                let times = try parseTimesList(obj["times"], field: "times", maxCount: 600, maxVal: .greatestFiniteMagnitude)
                let outDir = try requireAbsoluteString(obj["outDir"], field: "outDir")
                var maxWidth: Int? = nil
                if let rawMax = obj["maxWidth"] {
                    let mw = try requireExactInt(rawMax, field: "maxWidth")
                    guard mw >= 2 && mw <= 8192 else {
                        throw HelperError(code: .invalidRequest, message: "Invalid maxWidth.")
                    }
                    maxWidth = mw
                }
                jobs.append(.frames(times: times, outDir: outDir, maxWidth: maxWidth))
            } else if kind == "overlay" {
                for k in obj.keys where k != "kind" && k != "startF" && k != "endF" && k != "opaque" && k != "out" && k != "forceProRes" && k != "clipIds" {
                    throw HelperError(code: .invalidRequest, message: "Unknown field in overlay job: \(k).")
                }
                let startF = try requireExactInt(obj["startF"], field: "startF")
                let endF = try requireExactInt(obj["endF"], field: "endF")
                guard startF >= 0 && endF > startF && (endF - startF) <= 36_000 else {
                    throw HelperError(code: .invalidRequest, message: "Invalid overlay frame range.")
                }
                let opaque = try requireStrictBool(obj["opaque"], field: "opaque")
                let out = try requireAbsoluteString(obj["out"], field: "out")
                let forceJob = try optionalStrictBool(obj["forceProRes"], field: "forceProRes") ?? false
                let clipIds = try parseOptionalClipIds(obj["clipIds"])
                jobs.append(.overlay(startF: startF, endF: endF, opaque: opaque, out: out, forceProRes: defaultForceProRes || forceJob, clipIds: clipIds))
            } else {
                throw HelperError(code: .invalidRequest, message: "Unsupported capture job kind.")
            }
        }
        return jobs
    }

    private static func parseTimesList(_ raw: Any?, field: String, maxCount: Int, maxVal: Double) throws -> [Double] {
        guard let list = raw as? [Any], !list.isEmpty, list.count <= maxCount else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' count is invalid.")
        }
        var out: [Double] = []
        for item in list {
            guard let num = item as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else {
                throw HelperError(code: .invalidRequest, message: "Field '\(field)' must contain numbers.")
            }
            let v = num.doubleValue
            guard v.isFinite && v >= 0.0 && v <= maxVal else {
                throw HelperError(code: .invalidRequest, message: "Field '\(field)' number out of range.")
            }
            out.append(v)
        }
        return out
    }

    private static func requireStrictBool(_ raw: Any?, field: String) throws -> Bool {
        guard let num = raw as? NSNumber, CFGetTypeID(num) == CFBooleanGetTypeID() else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be a boolean.")
        }
        return num.boolValue
    }

    private static func optionalStrictBool(_ raw: Any?, field: String) throws -> Bool? {
        guard let raw else { return nil }
        return try requireStrictBool(raw, field: field)
    }

    private static func parseOptionalClipIds(_ raw: Any?) throws -> [String]? {
        guard let raw, !(raw is NSNull) else { return nil }
        guard let arr = raw as? [Any], arr.count <= 2000 else {
            throw HelperError(code: .invalidRequest, message: "Field 'clipIds' must be an array of strings.")
        }
        return try arr.map { try requireNonEmptyString($0, field: "clipIds") }
    }
}
