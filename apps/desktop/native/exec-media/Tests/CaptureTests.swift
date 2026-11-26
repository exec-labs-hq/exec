import AVFoundation
import CoreGraphics
import Darwin
import Foundation
import ImageIO

func captureTests(fixtures: MediaFixtures, captureFixtures: CaptureFixtures) -> [(String, () throws -> Void)] {
    return [
        ("Matte Accelerate solver processes 150 frames at 1920x1080 under 2.5 CPU-s with exact premultiplied BGRA", {
            try verifyMatteSolverBudget()
        }),
        ("capture writes PNG frames, transparent overlay with clean premultiplied alpha, and forced prores4444", {
            try verifyCaptureFramesAndOverlays(fixtures: fixtures, captureFixtures: captureFixtures)
        }),
        ("capture filters overlay spans by clipIds, awaits rAF canvas paint, and releases WebView on close", {
            try verifyCaptureClipIdsAndClose(fixtures: fixtures, captureFixtures: captureFixtures)
        }),
    ]
}

private func cpuSecondsSelf() -> Double {
    var ru = rusage()
    getrusage(RUSAGE_SELF, &ru)
    return Double(ru.ru_utime.tv_sec) + Double(ru.ru_utime.tv_usec) / 1e6
        + Double(ru.ru_stime.tv_sec) + Double(ru.ru_stime.tv_usec) / 1e6
}

private func verifyMatteSolverBudget() throws {
    let W = 1920, H = 1080
    let matte = Matte(width: W, height: H)
    memset(matte.blackBuffer, 0, W * H * 4)
    memset(matte.whiteBuffer, 255, W * H * 4)

    let opIdx = (200 * W + 300) * 4
    matte.blackBuffer[opIdx] = 20; matte.blackBuffer[opIdx + 1] = 120
    matte.blackBuffer[opIdx + 2] = 240; matte.blackBuffer[opIdx + 3] = 255
    matte.whiteBuffer[opIdx] = 20; matte.whiteBuffer[opIdx + 1] = 120
    matte.whiteBuffer[opIdx + 2] = 240; matte.whiteBuffer[opIdx + 3] = 255

    let swIdx = (400 * W + 500) * 4
    matte.blackBuffer[swIdx] = 128; matte.blackBuffer[swIdx + 1] = 128
    matte.blackBuffer[swIdx + 2] = 128; matte.blackBuffer[swIdx + 3] = 255
    matte.whiteBuffer[swIdx] = 255; matte.whiteBuffer[swIdx + 1] = 255
    matte.whiteBuffer[swIdx + 2] = 255; matte.whiteBuffer[swIdx + 3] = 255

    let sbIdx = (600 * W + 700) * 4
    matte.blackBuffer[sbIdx] = 0; matte.blackBuffer[sbIdx + 1] = 0
    matte.blackBuffer[sbIdx + 2] = 0; matte.blackBuffer[sbIdx + 3] = 255
    matte.whiteBuffer[sbIdx] = 128; matte.whiteBuffer[sbIdx + 1] = 128
    matte.whiteBuffer[sbIdx + 2] = 128; matte.whiteBuffer[sbIdx + 3] = 255

    let dstStride = W * 4 + 64
    let dst = UnsafeMutablePointer<UInt8>.allocate(capacity: dstStride * H)
    defer { dst.deallocate() }
    memset(dst, 99, dstStride * H)

    let cpu0 = cpuSecondsSelf()
    for _ in 0..<150 {
        matte.solve(into: dst, dstRowBytes: dstStride)
    }
    let cpuUsed = cpuSecondsSelf() - cpu0
    try require(cpuUsed < 2.5, "Matte 150 frames CPU \(cpuUsed)s exceeded 2.5 CPU-s budget")

    try require(dst[0] == 0 && dst[1] == 0 && dst[2] == 0 && dst[3] == 0, "corner must be (0,0,0,0)")
    let dOp = 200 * dstStride + 300 * 4
    try require(dst[dOp] == 20 && dst[dOp + 1] == 120 && dst[dOp + 2] == 240 && dst[dOp + 3] == 255, "opaque orange mismatch")
    let dSw = 400 * dstStride + 500 * 4
    try require(dst[dSw] == 128 && dst[dSw + 1] == 128 && dst[dSw + 2] == 128 && dst[dSw + 3] == 128, "50% white premult mismatch")
    let dSb = 600 * dstStride + 700 * 4
    try require(dst[dSb] == 0 && dst[dSb + 1] == 0 && dst[dSb + 2] == 0 && abs(Int(dst[dSb + 3]) - 127) <= 1, "50% black shadow mismatch")
}

private func readOverlayFrameBGRA(url: URL, frameIndex: Int) throws -> (width: Int, height: Int, count: Int, pixels: [UInt8]) {
    let asset = AVURLAsset(url: url)
    guard let track = asset.tracks(withMediaType: .video).first else {
        throw TestFailure.assertion("overlay has no video track: \(url.path)")
    }
    let reader = try AVAssetReader(asset: asset)
    let out = AVAssetReaderTrackOutput(
        track: track,
        outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
    )
    reader.add(out)
    guard reader.startReading() else { throw TestFailure.assertion("overlay reader failed to start") }
    var idx = 0
    var chosen: [UInt8] = []
    var outW = 0, outH = 0
    while let sb = out.copyNextSampleBuffer() {
        if idx == frameIndex, let pb = CMSampleBufferGetImageBuffer(sb) {
            CVPixelBufferLockBaseAddress(pb, .readOnly)
            outW = CVPixelBufferGetWidth(pb)
            outH = CVPixelBufferGetHeight(pb)
            let stride = CVPixelBufferGetBytesPerRow(pb)
            let src = CVPixelBufferGetBaseAddress(pb)!.assumingMemoryBound(to: UInt8.self)
            chosen = [UInt8](repeating: 0, count: outW * outH * 4)
            for y in 0..<outH {
                memcpy(&chosen[y * outW * 4], src.advanced(by: y * stride), outW * 4)
            }
            CVPixelBufferUnlockBaseAddress(pb, .readOnly)
        }
        idx += 1
    }
    try require(!chosen.isEmpty, "frame \(frameIndex) missing in overlay (total=\(idx))")
    return (outW, outH, idx, chosen)
}

private func verifyCaptureFramesAndOverlays(fixtures: MediaFixtures, captureFixtures: CaptureFixtures) throws {
    let fm = FileManager.default
    let rootPath = fixtures.rootsDir.path
    let jobPath = fixtures.jobDir.path
    let outDirPath = captureFixtures.outDir.path
    let framesDir = captureFixtures.outDir.appendingPathComponent("frames-run", isDirectory: true)
    let ovAlpha = captureFixtures.outDir.appendingPathComponent("ov-alpha.mov")
    let ovOpaque = captureFixtures.outDir.appendingPathComponent("ov-opaque.mov")
    let ovProRes = captureFixtures.outDir.appendingPathComponent("ov-prores.mov")

    let reqURL = fixtures.jobDir.appendingPathComponent("cap-req-full.json")
    let resURL = fixtures.jobDir.appendingPathComponent("cap-res-full.json")
    let jobs: [[String: Any]] = [
        ["kind": "frames", "times": [0.0, 0.5, 1.0], "outDir": framesDir.path, "maxWidth": 320],
        ["kind": "overlay", "startF": 0, "endF": 12, "opaque": false, "out": ovAlpha.path],
        ["kind": "overlay", "startF": 0, "endF": 6, "opaque": true, "out": ovOpaque.path],
        ["kind": "overlay", "startF": 0, "endF": 6, "opaque": false, "out": ovProRes.path, "forceProRes": true],
    ]
    let payload: [String: Any] = [
        "v": 1, "mode": "capture", "roots": [rootPath], "jobDir": jobPath, "outDir": outDirPath,
        "page": captureFixtures.titlePageDir.path,
        "assets": ["assets/badge.png": captureFixtures.mappedBadgeAsset.path],
        "width": 640, "height": 360, "fps": 30, "jobs": jobs,
    ]
    try JSONSerialization.data(withJSONObject: payload).write(to: reqURL)
    let prevQos = qos_class_self()
    let code = RequestParser.runCLI(["exec-media", "capture", "--request", reqURL.path, "--result", resURL.path])
    pthread_set_qos_class_self_np(prevQos, 0)
    let res = (try JSONSerialization.jsonObject(with: Data(contentsOf: resURL)) as? [String: Any]) ?? [:]
    try require(code == 0 && res["ok"] as? Bool == true, "capture failed: \(res)")

    let framePaths = res["frames"] as? [String] ?? []
    try require(framePaths.count == 3, "expected 3 frame paths, got \(framePaths.count)")
    for fp in framePaths {
        try require(fm.fileExists(atPath: fp) && !fm.fileExists(atPath: fp + ".part"), "frame missing or .part left: \(fp)")
        guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: fp) as CFURL, nil),
              let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
            throw TestFailure.assertion("cannot decode captured PNG \(fp)")
        }
        try require(cg.width == 320 && cg.height == 180, "expected 320x180 scaled PNG, got \(cg.width)x\(cg.height)")
    }

    let overlays = res["overlays"] as? [[String: Any]] ?? []
    try require(overlays.count == 3, "expected 3 overlays, got \(overlays.count)")
    #if arch(arm64)
    try require(overlays[0]["codec"] as? String == "hevcAlpha", "arm64 default codec should be hevcAlpha")
    #endif
    try require(overlays[2]["codec"] as? String == "prores4444", "forced ProRes must report prores4444")

    let fAlpha = try readOverlayFrameBGRA(url: ovAlpha, frameIndex: 6)
    try require(fAlpha.count == 12 && fAlpha.width == 640 && fAlpha.height == 360, "ov-alpha dims/count mismatch")
    let cornerOff = (10 * 640 + 10) * 4
    let titleOff = (140 * 640 + 320) * 4
    let semiOff = (260 * 640 + 320) * 4
    let cornerA = fAlpha.pixels[cornerOff + 3]
    let titleA = fAlpha.pixels[titleOff + 3]
    let semiA = Int(fAlpha.pixels[semiOff + 3])
    let semiR = Int(fAlpha.pixels[semiOff + 2])
    try require(cornerA == 0, "overlay corner alpha must be 0, got \(cornerA)")
    try require(titleA == 255, "overlay title alpha must be 255, got \(titleA)")
    try require(abs(semiA - 128) <= 12 && semiR <= semiA + 4, "semi pill must be clean premultiplied (~128), got R=\(semiR) A=\(semiA)")

    let proProbe = try Probe.run(ProbeRequest(v: 1, roots: [outDirPath], jobDir: jobPath, path: ovProRes.path, mode: nil))
    try require(proProbe.vcodec == "ap4h", "ProRes 4444 fourCC must be ap4h, got \(String(describing: proProbe.vcodec))")
    let fPro = try readOverlayFrameBGRA(url: ovProRes, frameIndex: 2)
    try require(fPro.count == 6 && fPro.pixels[cornerOff + 3] == 0 && fPro.pixels[titleOff + 3] == 255, "ProRes 4444 alpha mismatch")

    let fOpaque = try readOverlayFrameBGRA(url: ovOpaque, frameIndex: 2)
    try require(fOpaque.count == 6, "opaque overlay frame count mismatch")
    for p in [ovAlpha.path, ovOpaque.path, ovProRes.path] {
        try require(!fm.fileExists(atPath: p + ".part"), "leftover overlay .part at \(p)")
    }
}

private func verifyCaptureClipIdsAndClose(fixtures: MediaFixtures, captureFixtures: CaptureFixtures) throws {
    let pageDir = fixtures.jobDir.appendingPathComponent("clipids-page", isDirectory: true)
    try FileManager.default.createDirectory(at: pageDir, withIntermediateDirectories: true)
    let html = """
    <!doctype html><html><head><meta charset="utf-8"><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body, #root { position: relative; width: 320px; height: 180px; overflow: hidden; background: transparent; }
    .clip, .clip-wrap { position: absolute; inset: 0; }
    </style></head><body><div id="root">
      <div id="m_clipA" class="clip motion-host"><div style="position:absolute;left:20px;top:40px;width:80px;height:80px;background:rgb(240,30,30)"></div></div>
      <div id="c_clipB" class="clip caption-clip"><div style="position:absolute;left:120px;top:40px;width:80px;height:80px;background:rgb(30,220,40)"></div></div>
      <div id="w_clipC" class="clip-wrap"><canvas id="cv" width="80" height="80" style="position:absolute;left:220px;top:40px"></canvas></div>
    </div><script>
    window.__player = { ready: true, duration: 1.0, seek(t) {
      const ctx = document.getElementById('cv').getContext('2d');
      ctx.clearRect(0, 0, 80, 80);
      requestAnimationFrame(() => { ctx.fillStyle = 'rgb(30,100,245)'; ctx.fillRect(0, 0, 80, 80); });
    }};
    </script></body></html>
    """
    let indexURL = pageDir.appendingPathComponent("index.html")
    try Data(html.utf8).write(to: indexURL)

    let session = try CaptureSession(
        indexURL: indexURL, assets: [:], roots: [fixtures.jobDir.path], width: 320, height: 180
    )
    try require(session.webView != nil, "CaptureSession.webView should be non-nil while open")
    session.close()
    try require(session.webView == nil, "CaptureSession.close() must release webView")

    let ovA = captureFixtures.outDir.appendingPathComponent("ov-clipA.mov")
    let ovBC = captureFixtures.outDir.appendingPathComponent("ov-clipBC.mov")
    let ovAll = captureFixtures.outDir.appendingPathComponent("ov-clipAll.mov")
    let reqURL = fixtures.jobDir.appendingPathComponent("cap-clipids-req.json")
    let resURL = fixtures.jobDir.appendingPathComponent("cap-clipids-res.json")
    let payload: [String: Any] = [
        "v": 1, "mode": "capture", "roots": [fixtures.rootsDir.path], "jobDir": fixtures.jobDir.path,
        "outDir": captureFixtures.outDir.path, "page": pageDir.path, "assets": [:] as [String: Any],
        "width": 320, "height": 180, "fps": 30,
        "jobs": [
            ["kind": "overlay", "startF": 0, "endF": 2, "opaque": false, "out": ovA.path, "clipIds": ["clipA"]],
            ["kind": "overlay", "startF": 0, "endF": 2, "opaque": false, "out": ovBC.path, "clipIds": ["clipB", "clipC"]],
            ["kind": "overlay", "startF": 0, "endF": 2, "opaque": false, "out": ovAll.path],
        ],
    ]
    try JSONSerialization.data(withJSONObject: payload).write(to: reqURL)
    let prevQos = qos_class_self()
    let code = RequestParser.runCLI(["exec-media", "capture", "--request", reqURL.path, "--result", resURL.path])
    pthread_set_qos_class_self_np(prevQos, 0)
    try require(code == 0, "clipIds capture failed")

    let fA = try readOverlayFrameBGRA(url: ovA, frameIndex: 0)
    let fBC = try readOverlayFrameBGRA(url: ovBC, frameIndex: 0)
    let fAll = try readOverlayFrameBGRA(url: ovAll, frameIndex: 0)
    let offA = (80 * 320 + 60) * 4
    let offB = (80 * 320 + 160) * 4
    let offC = (80 * 320 + 260) * 4
    try require(fA.pixels[offA + 3] > 240 && fA.pixels[offB + 3] == 0 && fA.pixels[offC + 3] == 0, "ovA must isolate clipA")
    try require(fBC.pixels[offA + 3] == 0 && fBC.pixels[offB + 3] > 240 && fBC.pixels[offC + 3] > 240, "ovBC must show clipB+rAF clipC only")
    try require(fAll.pixels[offA + 3] > 240 && fAll.pixels[offB + 3] > 240 && fAll.pixels[offC + 3] > 240, "unfiltered overlay must restore all clips")
}
