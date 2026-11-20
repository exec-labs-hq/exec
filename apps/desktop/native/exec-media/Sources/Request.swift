import Darwin
import Foundation

enum HelperMode: String {
    case probe
    case derive
    case frame
    case audioExtract = "audio-extract"
    case capture
    case check
    case export
    case bounce

    var qosClass: qos_class_t? {
        switch self {
        case .derive, .audioExtract, .export, .bounce: return QOS_CLASS_BACKGROUND
        case .frame, .capture, .check: return QOS_CLASS_UTILITY
        case .probe: return nil
        }
    }
}

enum DeriveRecipe: String {
    case posterV1 = "poster-v1"
    case spriteV1 = "sprite-v1"
    case peaksV1 = "peaks-v1"
    case proxyV1 = "proxy-v1"
}

enum FramePosition: Equatable {
    case first
    case last
    case atMs(Int)
}

struct ProbeRequest {
    let v: Int
    let roots: [String]
    let jobDir: String
    let path: String
    let mode: String?
}

struct DeriveRequest {
    let v: Int
    let roots: [String]
    let jobDir: String
    let outDir: String?
    let recipe: DeriveRecipe
    let path: String
    let out: String
    let mode: String?

    var allowedOutputDirs: [String] {
        outDir.map { [jobDir, $0] } ?? [jobDir]
    }
}

struct FrameRequest {
    let v: Int
    let roots: [String]
    let jobDir: String
    let outDir: String?
    let path: String
    let position: FramePosition
    let out: String
    let maxWidth: Int?
    let mode: String?

    var allowedOutputDirs: [String] {
        outDir.map { [jobDir, $0] } ?? [jobDir]
    }
}

enum RequestParser {
    static let maxRequestBytes = 4 * 1024 * 1024
    private static let probeKeys: Set<String> = ["v", "roots", "jobDir", "path", "mode"]
    private static let deriveKeys: Set<String> = ["v", "roots", "jobDir", "outDir", "recipe", "path", "out", "mode"]
    private static let frameKeys: Set<String> = ["v", "roots", "jobDir", "outDir", "path", "atMs", "at", "out", "maxWidth", "mode"]

    static func decodeProbe(_ data: Data) throws -> ProbeRequest {
        let dict = try parseObject(data, allowedKeys: probeKeys)
        let common = try parseCommon(dict, expectedMode: .probe)
        let path = try requireNonEmptyString(dict["path"], field: "path")
        return ProbeRequest(v: common.v, roots: common.roots, jobDir: common.jobDir, path: path, mode: common.mode)
    }

    static func decodeDerive(_ data: Data) throws -> DeriveRequest {
        let dict = try parseObject(data, allowedKeys: deriveKeys)
        let common = try parseCommon(dict, expectedMode: .derive)
        let outDir = try optionalAbsoluteString(dict["outDir"], field: "outDir")
        let recipeRaw = try requireNonEmptyString(dict["recipe"], field: "recipe")
        guard let recipe = DeriveRecipe(rawValue: recipeRaw) else {
            throw HelperError(code: .invalidRequest, message: "Unsupported derive recipe '\(recipeRaw)'.")
        }
        let path = try requireNonEmptyString(dict["path"], field: "path")
        let out = try requireNonEmptyString(dict["out"], field: "out")
        return DeriveRequest(
            v: common.v, roots: common.roots, jobDir: common.jobDir, outDir: outDir,
            recipe: recipe, path: path, out: out, mode: common.mode
        )
    }

    static func decodeFrame(_ data: Data) throws -> FrameRequest {
        let dict = try parseObject(data, allowedKeys: frameKeys)
        let common = try parseCommon(dict, expectedMode: .frame)
        let outDir = try optionalAbsoluteString(dict["outDir"], field: "outDir")
        let path = try requireNonEmptyString(dict["path"], field: "path")
        let out = try requireNonEmptyString(dict["out"], field: "out")
        let position = try parseFramePosition(dict)
        var maxWidth: Int? = nil
        if let rawMax = dict["maxWidth"] {
            let value = try requireExactInt(rawMax, field: "maxWidth")
            guard value > 0 && value <= 16384 else {
                throw HelperError(code: .invalidRequest, message: "Field 'maxWidth' must be between 1 and 16384.")
            }
            maxWidth = value
        }
        return FrameRequest(
            v: common.v, roots: common.roots, jobDir: common.jobDir, outDir: outDir,
            path: path, position: position, out: out, maxWidth: maxWidth, mode: common.mode
        )
    }

    static func parseCLI(_ arguments: [String]) -> (cli: ParsedCLI?, resultPath: String?, error: HelperError?) {
        CLI.parse(arguments)
    }

    static func runCLI(_ arguments: [String]) -> Int32 {
        CLI.run(arguments)
    }

    static func parseObject(_ data: Data, allowedKeys: Set<String>) throws -> [String: Any] {
        guard data.count <= maxRequestBytes else {
            throw HelperError(code: .invalidRequest, message: "Request file exceeds size limit.")
        }
        let parsed: Any
        do {
            parsed = try JSONSerialization.jsonObject(with: data, options: [])
        } catch {
            throw HelperError(code: .invalidRequest, message: "Request JSON could not be parsed.")
        }
        guard let dict = parsed as? [String: Any] else {
            throw HelperError(code: .invalidRequest, message: "Request JSON must be an object.")
        }
        var unknownKey: String? = nil
        for key in dict.keys where !allowedKeys.contains(key) {
            if let cur = unknownKey {
                if key < cur { unknownKey = key }
            } else {
                unknownKey = key
            }
        }
        if let bad = unknownKey {
            throw HelperError(code: .invalidRequest, message: "Unknown field in request: \(bad).")
        }
        return dict
    }

    static func parseCommon(_ dict: [String: Any], expectedMode: HelperMode) throws -> (v: Int, roots: [String], jobDir: String, mode: String?) {
        let version = try requireExactInt(dict["v"], field: "v")
        guard version == 1 else {
            throw HelperError(code: .invalidRequest, message: "Unsupported request version \(version).")
        }
        let roots = try requireAbsoluteStringArray(dict["roots"], field: "roots")
        let jobDir = try requireAbsoluteString(dict["jobDir"], field: "jobDir")
        var mode: String? = nil
        if let rawMode = dict["mode"] {
            guard let modeStr = rawMode as? String, modeStr == expectedMode.rawValue else {
                throw HelperError(code: .invalidRequest, message: "Request mode does not match \(expectedMode.rawValue).")
            }
            mode = modeStr
        }
        return (version, roots, jobDir, mode)
    }

    private static func parseFramePosition(_ dict: [String: Any]) throws -> FramePosition {
        let rawMs = dict["atMs"]
        let rawAt = dict["at"]
        if rawMs != nil && rawAt != nil {
            throw HelperError(code: .invalidRequest, message: "Specify either 'atMs' or 'at', not both.")
        }
        if let msVal = rawMs {
            let ms = try requireExactInt(msVal, field: "atMs")
            guard ms >= 0 else {
                throw HelperError(code: .invalidRequest, message: "Field 'atMs' must be non-negative.")
            }
            return .atMs(ms)
        }
        if let atVal = rawAt {
            guard let atStr = atVal as? String else {
                throw HelperError(code: .invalidRequest, message: "Field 'at' must be 'first' or 'last'.")
            }
            if atStr == "first" { return .first }
            if atStr == "last" { return .last }
            throw HelperError(code: .invalidRequest, message: "Field 'at' must be 'first' or 'last'.")
        }
        throw HelperError(code: .invalidRequest, message: "Missing 'atMs' or 'at'.")
    }

    static func requireExactInt(_ raw: Any?, field: String) throws -> Int {
        guard let num = raw as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be an integer.")
        }
        let d = num.doubleValue
        let i = num.intValue
        guard d.isFinite && Double(i) == d else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be an integer.")
        }
        return i
    }

    static func requireNonEmptyString(_ raw: Any?, field: String) throws -> String {
        guard let str = raw as? String, !str.isEmpty, !str.contains("\0") else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be a non-empty string.")
        }
        return str
    }

    static func requireAbsoluteString(_ raw: Any?, field: String) throws -> String {
        let str = try requireNonEmptyString(raw, field: field)
        guard str.hasPrefix("/") else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be an absolute path.")
        }
        return str
    }

    static func optionalAbsoluteString(_ raw: Any?, field: String) throws -> String? {
        guard let raw else { return nil }
        return try requireAbsoluteString(raw, field: field)
    }

    static func requireAbsoluteStringArray(_ raw: Any?, field: String) throws -> [String] {
        guard let items = raw as? [Any] else {
            throw HelperError(code: .invalidRequest, message: "Field '\(field)' must be an array of paths.")
        }
        var out: [String] = []
        for item in items {
            out.append(try requireAbsoluteString(item, field: field))
        }
        return out
    }
}
