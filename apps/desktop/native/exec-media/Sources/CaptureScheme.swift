import Darwin
import Foundation
import WebKit

final class CaptureScheme: NSObject, WKURLSchemeHandler {
    private static let maxIndexBytes = 16 * 1024 * 1024
    private static let maxAssetBytes = 128 * 1024 * 1024

    let token: String
    private let indexFile: URL
    private let roots: [String]
    private let exactAssets = NSMutableDictionary()
    private let hashAssets = NSMutableDictionary()
    private let lock = NSLock()
    private let stopped = NSMutableSet()
    private var recordedFailures: [String] = []

    static func makeToken() -> String {
        var hi: UInt64 = 0
        var lo: UInt64 = 0
        arc4random_buf(&hi, MemoryLayout<UInt64>.size)
        arc4random_buf(&lo, MemoryLayout<UInt64>.size)
        return String(hi, radix: 16) + String(lo, radix: 16) + "00000000"
    }

    init(token: String, indexFile: URL, rawAssets: [String: Any], roots: [String]) {
        self.token = token
        self.indexFile = indexFile
        self.roots = roots
        super.init()
        for (rawKey, rawVal) in rawAssets {
            guard let filePath = rawVal as? String,
                  let cleanKey = Self.cleanRelativePath(rawKey.hasPrefix("/") ? rawKey : "/" + rawKey)
            else { continue }
            exactAssets[cleanKey] = filePath
            let ns = cleanKey as NSString
            if !ns.contains("/") && !ns.contains(".") {
                hashAssets[cleanKey] = filePath
            }
        }
    }

    var failedPaths: [String] {
        lock.lock()
        defer { lock.unlock() }
        return recordedFailures
    }

    func resolveRequest(_ request: URLRequest) -> (status: Int, mime: String, data: Data) {
        let method = (request.httpMethod ?? "GET").uppercased()
        guard method == "GET",
              let url = request.url,
              url.scheme?.lowercased() == "execmedia",
              url.host == token,
              let relKey = Self.extractSafeRelativeKey(from: url)
        else {
            return (404, "text/plain", Data())
        }

        if relKey == "index.html" {
            guard let bytes = Self.readRegularFile(at: indexFile.path, maxBytes: Self.maxIndexBytes) else {
                recordFailure(relKey)
                return (404, "text/plain", Data())
            }
            return (200, "text/html; charset=utf-8", bytes)
        }

        guard let rawTarget = lookupMappedAssetPath(for: relKey),
              let validatedURL = try? Roots.validateInputPath(rawTarget, roots: roots),
              let bytes = Self.readRegularFile(at: validatedURL.path, maxBytes: Self.maxAssetBytes)
        else {
            recordFailure(relKey)
            return (404, "text/plain", Data())
        }

        return (200, Self.mimeType(forExtension: validatedURL.pathExtension), bytes)
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let key = NSValue(nonretainedObject: urlSchemeTask)
        let resolved = resolveRequest(urlSchemeTask.request)
        lock.lock()
        let wasStopped = stopped.contains(key)
        lock.unlock()
        if wasStopped { return }

        guard let url = urlSchemeTask.request.url,
              let response = HTTPURLResponse(
                  url: url,
                  statusCode: resolved.status,
                  httpVersion: "HTTP/1.1",
                  headerFields: [
                      "Content-Type": resolved.mime,
                      "Content-Length": "\(resolved.data.count)",
                      "Cache-Control": "no-store",
                      "X-Content-Type-Options": "nosniff",
                  ]
              )
        else { return }

        urlSchemeTask.didReceive(response)
        if !resolved.data.isEmpty {
            urlSchemeTask.didReceive(resolved.data)
        }
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let key = NSValue(nonretainedObject: urlSchemeTask)
        lock.lock()
        stopped.add(key)
        lock.unlock()
    }

    private func recordFailure(_ path: String) {
        lock.lock()
        if recordedFailures.count < 64 && !recordedFailures.contains(path) {
            recordedFailures.append(path)
        }
        lock.unlock()
    }

    private func lookupMappedAssetPath(for relKey: String) -> String? {
        if let exact = exactAssets[relKey] as? String { return exact }
        let ns = relKey as NSString
        let dir = ns.deletingLastPathComponent
        guard dir.isEmpty || dir == "assets" else { return nil }
        let name = ns.lastPathComponent
        if let directHash = hashAssets[name] as? String { return directHash }
        let ext = (name as NSString).pathExtension.lowercased()
        let stem = (name as NSString).deletingPathExtension
        if !ext.isEmpty, let mapped = hashAssets[stem] as? String,
           (mapped as NSString).pathExtension.lowercased() == ext {
            return mapped
        }
        return nil
    }

    private static func extractSafeRelativeKey(from url: URL) -> String? {
        let abs = url.absoluteString as NSString
        let schemeLoc = abs.range(of: "://")
        guard schemeLoc.location != NSNotFound else { return nil }
        let afterScheme = abs.substring(from: schemeLoc.location + 3) as NSString
        let slashLoc = afterScheme.range(of: "/")
        guard slashLoc.location != NSNotFound else { return nil }
        var rawPath = afterScheme.substring(from: slashLoc.location)
        let q = (rawPath as NSString).range(of: "?")
        if q.location != NSNotFound { rawPath = (rawPath as NSString).substring(to: q.location) }
        let h = (rawPath as NSString).range(of: "#")
        if h.location != NSNotFound { rawPath = (rawPath as NSString).substring(to: h.location) }
        return cleanRelativePath(rawPath)
    }

    private static func cleanRelativePath(_ rawPath: String) -> String? {
        let ns = rawPath as NSString
        let lower = rawPath.lowercased() as NSString
        if ns.length <= 1 || !rawPath.hasPrefix("/") || ns.contains("\\") || ns.contains("\0")
            || ns.contains("//") || lower.contains("%2e") || lower.contains("%2f")
            || lower.contains("%5c") || lower.contains("%00") {
            return nil
        }
        let trimmed = ns.substring(from: 1)
        if trimmed.hasSuffix("/") { return nil }
        for seg in (trimmed as NSString).components(separatedBy: "/") where seg.isEmpty || seg == "." || seg == ".." {
            return nil
        }
        return trimmed
    }

    private static func readRegularFile(at path: String, maxBytes: Int) -> Data? {
        let fd = Darwin.open(path, O_RDONLY | O_NOFOLLOW)
        guard fd >= 0 else { return nil }
        defer { _ = Darwin.close(fd) }
        var st = stat()
        guard fstat(fd, &st) == 0,
              (st.st_mode & S_IFMT) == S_IFREG,
              st.st_size >= 0,
              st.st_size <= Int64(maxBytes)
        else { return nil }
        return FileHandle(fileDescriptor: fd, closeOnDealloc: false).readDataToEndOfFile()
    }

    private static func mimeType(forExtension ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "gif": return "image/gif"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        case "ttf": return "font/ttf"
        case "otf": return "font/otf"
        default: return "application/octet-stream"
        }
    }
}
