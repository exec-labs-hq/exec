import Darwin
import Foundation

enum WavStreamWriter {
    static let headerSize = 44

    static func openPart(at partPath: String) throws -> Int32 {
        let fd = open(partPath, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0o600)
        if fd < 0 {
            throw Outcome.mapErrno(errno, fallback: "Could not open temporary WAV file.")
        }
        let zeroHeader = [UInt8](repeating: 0, count: headerSize)
        do {
            try writeBytes(fd: fd, buffer: zeroHeader, count: headerSize)
        } catch {
            _ = close(fd)
            _ = unlink(partPath)
            throw error
        }
        return fd
    }

    static func writeBytes(fd: Int32, buffer: [UInt8], count: Int) throws {
        let errNo = buffer.withUnsafeBytes { raw -> Int32? in
            guard let base = raw.baseAddress else { return nil }
            var off = 0
            while off < count {
                let n = Darwin.write(fd, base.advanced(by: off), count - off)
                if n < 0 {
                    if errno == EINTR { continue }
                    return errno
                }
                off += n
            }
            return nil
        }
        if let errNo { throw Outcome.mapErrno(errNo, fallback: "Failed writing WAV data.") }
    }

    static func finalizeAndClose(fd: inout Int32, sampleRate: Int, pcmBytes: UInt32) throws {
        let header = makeHeader(sampleRate: sampleRate, pcmBytes: pcmBytes)
        let errNo = header.withUnsafeBytes { raw -> Int32? in
            guard let base = raw.baseAddress else { return nil }
            var off = 0
            while off < header.count {
                let n = Darwin.pwrite(fd, base.advanced(by: off), header.count - off, off_t(off))
                if n < 0 {
                    if errno == EINTR { continue }
                    return errno
                }
                off += n
            }
            return nil
        }
        if let errNo { throw Outcome.mapErrno(errNo, fallback: "Failed writing WAV header.") }
        let closed = close(fd)
        fd = -1
        if closed != 0 {
            throw Outcome.mapErrno(errno, fallback: "Could not close temporary WAV file.")
        }
    }

    private static func makeHeader(sampleRate: Int, pcmBytes: UInt32) -> [UInt8] {
        var h: [UInt8] = []
        h.reserveCapacity(headerSize)
        func putASCII(_ s: String) { h.append(contentsOf: s.utf8) }
        func put16(_ v: UInt16) { h.append(UInt8(v & 0xFF)); h.append(UInt8((v >> 8) & 0xFF)) }
        func put32(_ v: UInt32) {
            h.append(UInt8(v & 0xFF)); h.append(UInt8((v >> 8) & 0xFF))
            h.append(UInt8((v >> 16) & 0xFF)); h.append(UInt8((v >> 24) & 0xFF))
        }
        putASCII("RIFF")
        put32(36 &+ pcmBytes)
        putASCII("WAVE")
        putASCII("fmt ")
        put32(16)
        put16(1) // PCM
        put16(1) // mono
        put32(UInt32(sampleRate))
        put32(UInt32(sampleRate * 2))
        put16(2)
        put16(16)
        putASCII("data")
        put32(pcmBytes)
        return h
    }
}
