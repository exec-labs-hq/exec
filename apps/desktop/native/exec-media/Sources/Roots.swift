import Darwin
import Foundation

enum Roots {
    static func validateInputPath(_ rawPath: String, roots: [String]) throws -> URL {
        try validate(rawPath, in: roots, forbidLeafSymlink: false)
    }

    static func validateOutputPath(_ rawPath: String, allowedDirs: [String]) throws -> URL {
        try validate(rawPath, in: allowedDirs, forbidLeafSymlink: true)
    }

    private static func validate(_ rawPath: String, in dirs: [String], forbidLeafSymlink: Bool) throws -> URL {
        guard rawPath.hasPrefix("/"), !rawPath.contains("\0") else {
            throw HelperError(code: .pathDenied, message: "Path must be absolute.")
        }
        let normalized = stripTrailingSlashes(rawPath)
        if forbidLeafSymlink && isSymlink(normalized) {
            throw HelperError(code: .pathDenied, message: "Output path cannot be a symlink.")
        }
        let allowed = try canonicalRoots(dirs)
        let candidate = try canonicalizeNormalized(normalized)
        guard isContained(candidate, inAnyOf: allowed) else {
            throw HelperError(code: .pathDenied, message: "Path is outside allowed directories.")
        }
        return URL(fileURLWithPath: candidate)
    }

    private static func canonicalRoots(_ dirs: [String]) throws -> [String] {
        var resolved: [String] = []
        for dir in dirs {
            guard dir.hasPrefix("/"), !dir.contains("\0") else {
                throw HelperError(code: .invalidRequest, message: "Allowed root directory must be absolute.")
            }
            if let canonical = canonicalizeExisting(dir) {
                var st = stat()
                if stat(canonical, &st) == 0 && (st.st_mode & S_IFMT) == S_IFDIR {
                    resolved.append(canonical)
                }
            }
        }
        return resolved
    }

    private static func canonicalizeExisting(_ path: String) -> String? {
        guard let cString = Darwin.realpath(path, nil) else { return nil }
        defer { free(cString) }
        return String(cString: cString)
    }

    private static func isSymlink(_ path: String) -> Bool {
        var st = stat()
        guard lstat(path, &st) == 0 else { return false }
        return (st.st_mode & S_IFMT) == S_IFLNK
    }

    private static func stripTrailingSlashes(_ path: String) -> String {
        var s = path
        while s != "/" && s.hasSuffix("/") { s.removeLast() }
        return s
    }

    private static func canonicalizeNormalized(_ normalized: String) throws -> String {
        if let resolved = canonicalizeExisting(normalized) {
            return resolved
        }
        if isSymlink(normalized) {
            throw HelperError(code: .pathDenied, message: "Symlink target cannot be resolved.")
        }

        // Peel trailing components until an existing ancestor resolves with realpath.
        var current = normalized
        var tail: [String] = []
        while current != "/" {
            let ns = current as NSString
            tail.append(ns.lastPathComponent)
            let parent = ns.deletingLastPathComponent
            current = parent.isEmpty ? "/" : stripTrailingSlashes(parent)

            if isSymlink(current) && canonicalizeExisting(current) == nil {
                throw HelperError(code: .pathDenied, message: "Symlink ancestor cannot be resolved.")
            }
            if let base = canonicalizeExisting(current) {
                return applyLexicalTail(tail.reversed(), onto: base)
            }
        }
        return applyLexicalTail(tail.reversed(), onto: "/")
    }

    private static func applyLexicalTail(_ components: [String], onto base: String) -> String {
        var stack = base == "/" ? [] : base.split(separator: "/").map(String.init)
        for comp in components {
            if comp.isEmpty || comp == "." {
                continue
            } else if comp == ".." {
                if !stack.isEmpty { stack.removeLast() }
            } else {
                stack.append(comp)
            }
        }
        return stack.isEmpty ? "/" : "/" + stack.joined(separator: "/")
    }

    private static func isContained(_ candidate: String, inAnyOf roots: [String]) -> Bool {
        for root in roots {
            if candidate == root { return true }
            let prefix = root == "/" ? "/" : root + "/"
            if candidate.hasPrefix(prefix) { return true }
        }
        return false
    }
}
