// Measures what a CI macOS runner can actually do, one capability at a time, so test
// infrastructure is designed from evidence. Prints one line per probe: PASS or FAIL + exact error.
import AVFoundation
import AppKit
import CoreVideo
import Metal
import VideoToolbox
import WebKit

func report(_ name: String, _ result: Result<String, Error>) {
    switch result {
    case .success(let d): print("PASS  \(name)  \(d)")
    case .failure(let e): print("FAIL  \(name)  \(e) | \((e as NSError).domain) \((e as NSError).code)")
    }
}
struct Msg: Error, CustomStringConvertible { let description: String }

func pixelBuffer(_ w: Int, _ h: Int, _ shade: UInt8) -> CVPixelBuffer {
    var pb: CVPixelBuffer?
    CVPixelBufferCreate(nil, w, h, kCVPixelFormatType_32BGRA,
        [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &pb)
    CVPixelBufferLockBaseAddress(pb!, [])
    memset(CVPixelBufferGetBaseAddress(pb!), Int32(shade), CVPixelBufferGetBytesPerRow(pb!) * h)
    CVPixelBufferUnlockBaseAddress(pb!, [])
    return pb!
}

func encode(_ codec: AVVideoCodecType, _ w: Int, _ h: Int) async -> Result<String, Error> {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("probe-\(codec.rawValue)-\(w).mp4")
    try? FileManager.default.removeItem(at: url)
    do {
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: codec, AVVideoWidthKey: w, AVVideoHeightKey: h])
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input,
            sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                                          kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h])
        guard writer.canAdd(input) else { throw Msg(description: "writer cannot add input") }
        writer.add(input)
        guard writer.startWriting() else { throw writer.error ?? Msg(description: "startWriting false") }
        writer.startSession(atSourceTime: .zero)
        for i in 0..<30 {
            while !input.isReadyForMoreMediaData { try await Task.sleep(nanoseconds: 5_000_000) }
            adaptor.append(pixelBuffer(w, h, UInt8(i * 8)), withPresentationTime: CMTime(value: Int64(i), timescale: 30))
        }
        input.markAsFinished()
        await writer.finishWriting()
        if writer.status != .completed { throw writer.error ?? Msg(description: "status \(writer.status.rawValue)") }
        let size = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0
        return .success("\(size) bytes")
    } catch { return .failure(error) }
}

func vtSession(hardware: Bool?) -> Result<String, Error> {
    var spec: [CFString: Any] = [:]
    if let hw = hardware {
        spec[kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder] = hw
        if hw { spec[kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder] = true }
    }
    var s: VTCompressionSession?
    let st = VTCompressionSessionCreate(allocator: nil, width: 1280, height: 720, codecType: kCMVideoCodecType_H264,
        encoderSpecification: spec as CFDictionary, imageBufferAttributes: nil, compressedDataAllocator: nil,
        outputCallback: nil, refcon: nil, compressionSessionOut: &s)
    if st != noErr { return .failure(Msg(description: "OSStatus \(st)")) }
    var using: Unmanaged<CFBoolean>?
    withUnsafeMutablePointer(to: &using) { VTSessionCopyProperty(s!, key: kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder, allocator: nil, valueOut: $0) }
    VTCompressionSessionInvalidate(s!)
    return .success("hardware=\(using.map { CFBooleanGetValue($0.takeRetainedValue()) }.map(String.init) ?? "unknown")")
}

func pixelTransfer() -> Result<String, Error> {
    var s: VTPixelTransferSession?
    let st = VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &s)
    if st != noErr { return .failure(Msg(description: "create OSStatus \(st)")) }
    let tr = VTPixelTransferSessionTransferImage(s!, from: pixelBuffer(1920, 1080, 90), to: pixelBuffer(1280, 720, 0))
    VTPixelTransferSessionInvalidate(s!)
    return tr == noErr ? .success("1080p->720p ok") : .failure(Msg(description: "transfer OSStatus \(tr)"))
}

@MainActor func webProbes() async {
    _ = NSApplication.shared
    NSApplication.shared.setActivationPolicy(.accessory)
    let rect = NSRect(x: 0, y: 0, width: 640, height: 360)
    let wv = WKWebView(frame: rect, configuration: WKWebViewConfiguration())
    let win = NSWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
    win.contentView = wv
    win.orderBack(nil)
    let html = """
    <body style="margin:0;background:#c33"><canvas id=c width=64 height=64></canvas><canvas id=g width=64 height=64></canvas>
    <script>
    var gl=document.getElementById('g').getContext('webgl2')||document.getElementById('g').getContext('webgl');
    window.glInfo=gl?(gl.getParameter(gl.VERSION)+' | '+(function(){var e=gl.getExtension('WEBGL_debug_renderer_info');return e?gl.getParameter(e.UNMASKED_RENDERER_WEBGL):'no-debug-info'})()):'NO_WEBGL';
    if(gl){gl.clearColor(0,1,0,1);gl.clear(gl.COLOR_BUFFER_BIT);var p=new Uint8Array(4);gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,p);window.glPixel=Array.from(p).join(',');}
    </script></body>
    """
    wv.loadHTMLString(html, baseURL: nil)
    try? await Task.sleep(nanoseconds: 1_500_000_000)
    do {
        let info = try await wv.evaluateJavaScript("window.glInfo")
        let pixel = try await wv.evaluateJavaScript("window.glPixel ?? 'none'")
        report("webgl context", "\(info ?? "nil")".contains("NO_WEBGL") ? .failure(Msg(description: "\(info ?? "nil")")) : .success("\(info ?? "nil") readPixel=\(pixel ?? "nil")"))
    } catch { report("webgl context", .failure(error)) }
    await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
        wv.takeSnapshot(with: nil) { img, err in
            if let img { report("webview 2D snapshot", .success("\(img.size)")) }
            else { report("webview 2D snapshot", .failure(err ?? Msg(description: "nil image"))) }
            c.resume()
        }
    }
}

@MainActor func main() async {
    let pi = ProcessInfo.processInfo
    print("INFO  cores=\(pi.activeProcessorCount) ramGB=\(pi.physicalMemory >> 30) os=\(pi.operatingSystemVersionString)")
    print("INFO  metal=\(MTLCreateSystemDefaultDevice()?.name ?? "NONE") displays=\(NSScreen.screens.count)")
    report("VT encoder default", vtSession(hardware: nil))
    report("VT encoder software-only", vtSession(hardware: false))
    report("VT encoder hardware-required", vtSession(hardware: true))
    report("VTPixelTransfer scale", pixelTransfer())
    report("AVAssetWriter h264 720p", await encode(.h264, 1280, 720))
    report("AVAssetWriter h264 1080p", await encode(.h264, 1920, 1080))
    report("AVAssetWriter hevc 1080p", await encode(.hevc, 1920, 1080))
    await webProbes()
    exit(0)
}
Task { await main() }
RunLoop.main.run()
