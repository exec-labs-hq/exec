import AVFoundation
import CoreMedia
import Foundation

enum AudioPCM {
    static let sampleRate = 48_000
    static let silentChunkFrames = 4096

    static let readerSettings: [String: Any] = [
        AVFormatIDKey: kAudioFormatLinearPCM,
        AVSampleRateKey: sampleRate,
        AVNumberOfChannelsKey: 2,
        AVLinearPCMBitDepthKey: 32,
        AVLinearPCMIsFloatKey: true,
        AVLinearPCMIsBigEndianKey: false,
        AVLinearPCMIsNonInterleaved: false,
    ]

    static func makeFormatDesc() -> CMAudioFormatDescription? {
        var asbd = AudioStreamBasicDescription(
            mSampleRate: Float64(sampleRate), mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
            mBytesPerPacket: 8, mFramesPerPacket: 1, mBytesPerFrame: 8,
            mChannelsPerFrame: 2, mBitsPerChannel: 32, mReserved: 0
        )
        var desc: CMAudioFormatDescription?
        CMAudioFormatDescriptionCreate(
            allocator: nil, asbd: &asbd, layoutSize: 0, layout: nil,
            magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &desc
        )
        return desc
    }

    static func makeSilentSampleBuffer(
        startFrame: Int64, frameCount: Int, format: CMAudioFormatDescription?
    ) -> CMSampleBuffer? {
        let byteLen = frameCount * 8
        var block: CMBlockBuffer?
        let status = CMBlockBufferCreateWithMemoryBlock(
            allocator: nil, memoryBlock: nil, blockLength: byteLen, blockAllocator: nil,
            customBlockSource: nil, offsetToData: 0, dataLength: byteLen,
            flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block
        )
        guard status == kCMBlockBufferNoErr, let bb = block else { return nil }
        _ = CMBlockBufferFillDataBytes(with: 0, blockBuffer: bb, offsetIntoDestination: 0, dataLength: byteLen)
        var timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: Int32(sampleRate)),
            presentationTimeStamp: CMTime(value: startFrame, timescale: Int32(sampleRate)),
            decodeTimeStamp: .invalid
        )
        var sb: CMSampleBuffer?
        CMSampleBufferCreate(
            allocator: nil, dataBuffer: bb, dataReady: true, makeDataReadyCallback: nil, refcon: nil,
            formatDescription: format, sampleCount: frameCount, sampleTimingEntryCount: 1,
            sampleTimingArray: &timing, sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &sb
        )
        return sb
    }

    static func inspectAndTrimPCM(
        _ sb: CMSampleBuffer, currentFrames: Int64, targetFrames: Int64,
        format: CMAudioFormatDescription?, sumSq: inout Double
    ) -> (buffer: CMSampleBuffer?, frames: Int64) {
        let remaining = targetFrames - currentFrames
        guard remaining > 0, let bb = CMSampleBufferGetDataBuffer(sb) else { return (nil, 0) }
        let totalFrames = Int64(CMBlockBufferGetDataLength(bb) / 8)
        guard totalFrames > 0 else { return (nil, 0) }

        let rawPTS = CMSampleBufferGetPresentationTimeStamp(sb)
        let leadFrames: Int64 = (rawPTS.isValid && rawPTS.seconds.isFinite && rawPTS < .zero)
            ? min(totalFrames, max(0, Int64(round(-rawPTS.seconds * Double(sampleRate)))))
            : 0
        let availFrames = totalFrames - leadFrames
        guard availFrames > 0 else { return (nil, 0) }
        let keepFrames = Int(min(availFrames, remaining))

        var samples = [Float](repeating: 0, count: keepFrames * 2)
        let copyStatus = samples.withUnsafeMutableBytes { dst -> OSStatus in
            CMBlockBufferCopyDataBytes(
                bb, atOffset: Int(leadFrames) * 8, dataLength: keepFrames * 8, destination: dst.baseAddress!
            )
        }
        guard copyStatus == kCMBlockBufferNoErr else { return (nil, 0) }
        var chunkSq = 0.0
        for s in samples {
            let d = Double(s)
            chunkSq += d * d
        }
        sumSq += chunkSq

        let expectedPTS = CMTime(value: currentFrames, timescale: Int32(sampleRate))
        var timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: Int32(sampleRate)),
            presentationTimeStamp: expectedPTS,
            decodeTimeStamp: .invalid
        )
        if leadFrames == 0 && Int64(keepFrames) == totalFrames {
            if rawPTS == expectedPTS && CMSampleBufferGetNumSamples(sb) == keepFrames {
                return (sb, Int64(keepFrames))
            }
            var retimed: CMSampleBuffer?
            let status = CMSampleBufferCreateCopyWithNewTiming(
                allocator: nil, sampleBuffer: sb, sampleTimingEntryCount: 1,
                sampleTimingArray: &timing, sampleBufferOut: &retimed
            )
            return status == noErr ? (retimed, Int64(keepFrames)) : (nil, 0)
        }

        var trimmedBlock: CMBlockBuffer?
        let byteLen = keepFrames * 8
        CMBlockBufferCreateWithMemoryBlock(
            allocator: nil, memoryBlock: nil, blockLength: byteLen, blockAllocator: nil,
            customBlockSource: nil, offsetToData: 0, dataLength: byteLen,
            flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &trimmedBlock
        )
        guard let outBB = trimmedBlock else { return (nil, 0) }
        samples.withUnsafeBytes { raw in
            _ = CMBlockBufferReplaceDataBytes(with: raw.baseAddress!, blockBuffer: outBB, offsetIntoDestination: 0, dataLength: byteLen)
        }
        let fmtDesc = format ?? CMSampleBufferGetFormatDescription(sb)
        var trimmedSB: CMSampleBuffer?
        CMSampleBufferCreate(
            allocator: nil, dataBuffer: outBB, dataReady: true, makeDataReadyCallback: nil, refcon: nil,
            formatDescription: fmtDesc, sampleCount: keepFrames, sampleTimingEntryCount: 1,
            sampleTimingArray: &timing, sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &trimmedSB
        )
        return (trimmedSB, Int64(keepFrames))
    }

    static func computeLoudnessDBFS(sumSq: Double, totalFrames: Int64) -> Double {
        guard totalFrames > 0, sumSq > 0 else { return -120.0 }
        let meanSq = sumSq / Double(totalFrames * 2)
        let rms = sqrt(meanSq)
        guard rms > 1e-6 else { return -120.0 }
        let db = 20.0 * log10(rms)
        return (max(-120.0, min(12.0, db)) * 100.0).rounded() / 100.0
    }
}
