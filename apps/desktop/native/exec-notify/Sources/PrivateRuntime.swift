import Darwin
import Foundation

final class PrivateRuntime {
    let socketPath: String
    private var lockFd: Int32 = -1

    static var directory: URL {
        URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
            .appendingPathComponent("Library/Application Support/com.exec.app/notify", isDirectory: true)
    }

    init(directory: URL) throws {
        umask(0o077)
        // Inspect each existing component with lstat. Foundation may rewrite
        // /private/tmp to /tmp while resolving URLs even without an actual
        // symlink at that path, so string equality is not a security check.
        var ancestor = ""
        for component in directory.path.split(separator: "/") {
            guard component != ".", component != ".." else { throw NoticeError.unavailable }
            ancestor += "/" + component
            var before = stat()
            if lstat(ancestor, &before) != 0 {
                guard errno == ENOENT else { throw NoticeError.unavailable }
                break
            }
            guard before.st_mode & S_IFMT == S_IFDIR else { throw NoticeError.unavailable }
        }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                               attributes: [.posixPermissions: 0o700])
        var metadata = stat()
        guard lstat(directory.path, &metadata) == 0,
              metadata.st_uid == geteuid(), metadata.st_mode & S_IFMT == S_IFDIR,
              metadata.st_mode & 0o777 == 0o700 else { throw NoticeError.unavailable }
        socketPath = directory.appendingPathComponent("notice.sock").path
        guard socketPath.utf8.count < 104 else { throw NoticeError.unavailable }
        let lockPath = directory.appendingPathComponent("owner.lock").path
        let fd = open(lockPath, O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw NoticeError.unavailable }
        guard fstat(fd, &metadata) == 0, metadata.st_uid == geteuid(),
              metadata.st_mode & S_IFMT == S_IFREG, metadata.st_mode & 0o777 == 0o600,
              flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            close(fd)
            throw NoticeError.unavailable
        }
        lockFd = fd
        // Only this lock owner may remove a stale socket. Refuse symlinks and
        // unrelated files rather than following or deleting them.
        if lstat(socketPath, &metadata) == 0 {
            guard metadata.st_uid == geteuid(), metadata.st_mode & S_IFMT == S_IFSOCK else {
                throw NoticeError.unavailable
            }
            guard unlink(socketPath) == 0 else { throw NoticeError.unavailable }
        } else if errno != ENOENT { throw NoticeError.unavailable }
    }

    deinit {
        if lockFd >= 0 { close(lockFd) }
    }

    func removeSocket() { _ = unlink(socketPath) }
}
