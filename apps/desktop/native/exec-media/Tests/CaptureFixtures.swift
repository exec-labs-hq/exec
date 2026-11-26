import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct CaptureFixtures {
    let outDir: URL
    let titlePageDir: URL
    let realKitPageDir: URL
    let cleanCheckPageDir: URL
    let issuesPageDir: URL
    let portraitUnsafePageDir: URL
    let emptyFramePageDir: URL
    let capManyPageDir: URL
    let mappedBadgeAsset: URL
    let unmappedInPageFile: URL
    let vendorAssets: [String: Any]

    static func create(under baseDir: URL, rootsDir: URL) throws -> CaptureFixtures {
        let fm = FileManager.default
        let outDir = baseDir.appendingPathComponent("capture-out", isDirectory: true)
        let pages = rootsDir.appendingPathComponent("pages", isDirectory: true)
        let titlePage = pages.appendingPathComponent("title", isDirectory: true)
        let realKitPage = pages.appendingPathComponent("realkit", isDirectory: true)
        let cleanPage = pages.appendingPathComponent("check-clean", isDirectory: true)
        let issuesPage = pages.appendingPathComponent("check-issues", isDirectory: true)
        let portraitPage = pages.appendingPathComponent("check-portrait", isDirectory: true)
        let emptyPage = pages.appendingPathComponent("check-empty", isDirectory: true)
        let capPage = pages.appendingPathComponent("check-cap", isDirectory: true)
        for d in [outDir, titlePage, realKitPage, cleanPage, issuesPage, portraitPage, emptyPage, capPage] {
            try fm.createDirectory(at: d, withIntermediateDirectories: true)
        }

        let badge = rootsDir.appendingPathComponent("badge.png")
        try makeBadgePNG(url: badge)
        let unmapped = titlePage.appendingPathComponent("unmapped-secret.txt")
        try Data("must never be served\n".utf8).write(to: unmapped)

        try Data(Self.titleOverlayHTML.utf8).write(to: titlePage.appendingPathComponent("index.html"))
        try Data(Self.cleanCheckHTML.utf8).write(to: cleanPage.appendingPathComponent("index.html"))
        try Data(Self.issuesCheckHTML.utf8).write(to: issuesPage.appendingPathComponent("index.html"))
        try Data(Self.portraitUnsafeHTML.utf8).write(to: portraitPage.appendingPathComponent("index.html"))
        try Data(Self.emptyFrameHTML.utf8).write(to: emptyPage.appendingPathComponent("index.html"))
        try Data(Self.makeManyFindingsHTML(count: 65).utf8).write(to: capPage.appendingPathComponent("index.html"))

        let vendorDir = URL(fileURLWithPath: fm.currentDirectoryPath, isDirectory: true)
            .appendingPathComponent("packages/editor/vendor", isDirectory: true)
        var vendorAssets: [String: Any] = [:]
        let hf = vendorDir.appendingPathComponent("hf-runtime.iife.js")
        let gs = vendorDir.appendingPathComponent("gsap.min.js")
        let kit = vendorDir.appendingPathComponent("exec-kit.iife.js")
        if fm.fileExists(atPath: hf.path) && fm.fileExists(atPath: gs.path) && fm.fileExists(atPath: kit.path) {
            let vendorCopy = rootsDir.appendingPathComponent("vendor", isDirectory: true)
            try fm.createDirectory(at: vendorCopy, withIntermediateDirectories: true)
            for (key, src) in [("vendor/hf-runtime.iife.js", hf), ("vendor/gsap.min.js", gs), ("vendor/exec-kit.iife.js", kit)] {
                let dst = vendorCopy.appendingPathComponent(src.lastPathComponent)
                try fm.copyItem(at: src, to: dst)
                vendorAssets[key] = dst.path
            }
            try Data(Self.realKitMotionHTML.utf8).write(to: realKitPage.appendingPathComponent("index.html"))
        } else {
            try Data(Self.titleOverlayHTML.utf8).write(to: realKitPage.appendingPathComponent("index.html"))
        }

        return CaptureFixtures(
            outDir: outDir, titlePageDir: titlePage, realKitPageDir: realKitPage,
            cleanCheckPageDir: cleanPage, issuesPageDir: issuesPage,
            portraitUnsafePageDir: portraitPage, emptyFramePageDir: emptyPage,
            capManyPageDir: capPage, mappedBadgeAsset: badge,
            unmappedInPageFile: unmapped, vendorAssets: vendorAssets
        )
    }

    private static func makeBadgePNG(url: URL) throws {
        let cs = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil, width: 32, height: 32, bitsPerComponent: 8, bytesPerRow: 128,
            space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { throw TestFailure.assertion("badge CGContext failed") }
        ctx.setFillColor(red: 0.1, green: 0.7, blue: 0.95, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: 32, height: 32))
        guard let img = ctx.makeImage(),
              let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
        else { throw TestFailure.assertion("badge PNG encoder failed") }
        CGImageDestinationAddImage(dest, img, nil)
        guard CGImageDestinationFinalize(dest) else { throw TestFailure.assertion("badge PNG finalize failed") }
    }

    private static let titleOverlayHTML = """
    <!doctype html><html><head><meta charset="utf-8"><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { width: 100%; height: 100%; overflow: hidden; background: transparent; }
    #root { position: relative; width: 640px; height: 360px; overflow: hidden; background: transparent; }
    #titleBox { position: absolute; left: 160px; top: 80px; width: 320px; height: 120px; border-radius: 16px;
      background: rgb(240, 120, 20); display: flex; align-items: center; justify-content: center;
      font: 700 32px -apple-system, Helvetica, sans-serif; color: #ffffff; }
    #semiPill { position: absolute; left: 200px; top: 230px; width: 240px; height: 60px; background: rgba(255, 255, 255, 0.5); }
    #badge { position: absolute; left: 170px; top: 90px; width: 24px; height: 24px; }
    </style></head><body><div id="root">
      <div id="titleBox"><img id="badge" src="assets/badge.png" alt=""><span>Exec Title</span></div>
      <div id="semiPill"></div>
    </div><script>
    window.__player = { ready: true, duration: 2.0, seek(t) {
      document.getElementById('titleBox').style.transform = 'translateX(' + Math.round(Math.max(0, Math.min(2, t)) * 20) + 'px)';
    }};
    </script></body></html>
    """

    private static let realKitMotionHTML = """
    <!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=1920, height=1080">
    <script src="vendor/hf-runtime.iife.js"></script><script src="vendor/gsap.min.js"></script><script src="vendor/exec-kit.iife.js"></script>
    <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { width: 100%; height: 100%; overflow: hidden; background: transparent; }
    #root { position: relative; width: 1920px; height: 1080px; overflow: hidden; background: transparent; }
    .motion-host { position: absolute; inset: 0; overflow: hidden; }
    .card { position: absolute; left: 240px; top: 300px; width: 1200px; height: 320px; border-radius: 24px;
      background: rgb(24, 34, 52); color: #ffffff; padding: 48px; font-family: Helvetica, Arial, sans-serif; }
    .headline { font-size: 64px; font-weight: 700; }
    .metric { font-size: 48px; margin-top: 24px; color: #38bdf8; }
    </style></head><body>
    <div id="root" data-composition-id="main" data-root="true" data-start="0" data-width="1920" data-height="1080" data-duration="2">
      <div id="m_c1" class="clip motion-host" data-composition-id="m_c1" data-start="0" data-duration="2" data-track-index="0" data-width="1920" data-height="1080">
        <div class="card" id="m_c1--card"><div class="headline" id="m_c1--h">Exec Motion</div><div class="metric" id="m_c1--num">0</div></div>
      </div>
    </div>
    <script>
    window.__timelines = window.__timelines || {};
    (function() {
      window.__execActiveComp = "m_c1";
      const tl = gsap.timeline({ paused: true });
      ExecKit.words(document.querySelector('#m_c1--h'), { mode: 'words' }).forEach((w, i) => tl.fromTo(w, { y: 24, opacity: 0.2 }, { y: 0, opacity: 1, duration: 0.4 }, i * 0.1));
      ExecKit.countUp(tl, document.querySelector('#m_c1--num'), { from: 0, to: 100, at: 0, dur: 1.5, decimals: 0, suffix: '%' });
      tl.to({}, { duration: 2 }, 0);
      window.__timelines["m_c1"] = tl;
      if (window.ExecKit && window.ExecKit._flush) window.ExecKit._flush("m_c1");
      window.__execActiveComp = null;
    })();
    (function() { const m = gsap.timeline({ paused: true }); m.to({}, { duration: 2 }, 0); window.__timelines["main"] = m; })();
    </script></body></html>
    """

    private static let cleanCheckHTML = """
    <!doctype html><html><head><meta charset="utf-8"><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { width: 100%; height: 100%; overflow: hidden; background: transparent; }
    #root { position: relative; width: 1280px; height: 720px; overflow: hidden; }
    #safeTitle { position: absolute; left: 220px; top: 200px; width: 600px; font: 700 44px Helvetica, Arial, sans-serif; color: #ffffff; }
    #safeSub { position: absolute; left: 220px; top: 300px; width: 600px; font: 400 28px Helvetica, Arial, sans-serif; color: #cbd5e1; }
    </style></head><body><div id="root">
      <h1 id="safeTitle">Clean Motion Layout</h1><p id="safeSub">Well inside safe margins without overlap or fallback.</p>
    </div><script>window.__player = { ready: true, duration: 2.0, seek(t) {} };</script></body></html>
    """

    private static let issuesCheckHTML = """
    <!doctype html><html><head><meta charset="utf-8"><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { width: 100%; height: 100%; overflow: hidden; background: transparent; }
    #root { position: relative; width: 1000px; height: 600px; overflow: hidden; }
    #overflowBox { position: absolute; left: 200px; top: 120px; width: 140px; height: 42px; overflow: hidden; white-space: nowrap; font: 700 32px Helvetica, Arial, sans-serif; color: #fff; }
    #offCanvasCard { position: absolute; left: 940px; top: 180px; width: 260px; height: 90px; background: #ef4444; color: #fff; font: 600 24px Helvetica, Arial, sans-serif; }
    #overlapA { position: absolute; left: 240px; top: 260px; width: 280px; height: 60px; font: 700 36px Helvetica, Arial, sans-serif; color: #fff; }
    #overlapB { position: absolute; left: 260px; top: 270px; width: 260px; height: 60px; font: 700 36px Helvetica, Arial, sans-serif; color: #38bdf8; }
    #unsafeEdge { position: absolute; left: 12px; top: 18px; font: 600 28px Helvetica, Arial, sans-serif; color: #fff; }
    #missingFontText { position: absolute; left: 240px; top: 410px; font: 700 30px "NonExistentExecBrandFontXYZ", sans-serif; color: #fff; }
    </style></head><body><div id="root">
      <div id="overflowBox">This headline overflows its narrow fixed box</div>
      <div id="offCanvasCard">Mostly outside</div>
      <div id="overlapA">Primary Headline</div><div id="overlapB">Colliding Subtitle</div>
      <div id="unsafeEdge">Edge Text</div><div id="missingFontText">Custom Brand Font</div>
      <img id="brokenImg" src="assets/missing-image.png" width="80" height="80" style="position:absolute;left:700px;top:380px" alt="">
    </div><script>window.__player = { ready: true, duration: 2.0, seek(t) {} };</script></body></html>
    """

    private static let portraitUnsafeHTML = """
    <!doctype html><html><head><meta charset="utf-8"><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    #root { position: relative; width: 1080px; height: 1920px; overflow: hidden; }
    #bottomUnsafe { position: absolute; left: 180px; top: 1680px; width: 720px; font: 700 44px Helvetica, Arial, sans-serif; color: #ffffff; }
    </style></head><body><div id="root"><div id="bottomUnsafe">Covered by vertical social controls</div></div>
    <script>window.__player = { ready: true, duration: 2.0, seek(t) {} };</script></body></html>
    """

    private static let emptyFrameHTML = """
    <!doctype html><html><head><meta charset="utf-8"><style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body, #root { width: 640px; height: 360px; overflow: hidden; background: transparent; }
    #fading { position: absolute; left: 120px; top: 120px; font: 700 32px Helvetica, Arial, sans-serif; color: #fff; }
    </style></head><body><div id="root"><div id="fading">Only visible at start</div></div>
    <script>window.__player = { ready: true, duration: 2.0, seek(t) { document.getElementById('fading').style.opacity = t < 0.5 ? '1' : '0'; } };</script></body></html>
    """

    private static func makeManyFindingsHTML(count: Int) -> String {
        let divs = (0..<count).map { i in
            "<div id=\"ov\(i)\" style=\"position:absolute;left:4px;top:4px;width:90px;height:24px;overflow:hidden;white-space:nowrap;font:700 22px Helvetica,sans-serif;color:#fff\">Overflowing item number \(i) with extra long text</div>"
        }.joined(separator: "\n")
        return "<!doctype html><html><head><meta charset=\"utf-8\"></head><body style=\"margin:0;overflow:hidden\"><div id=\"root\" style=\"position:relative;width:800px;height:600px\">\(divs)</div><script>window.__player = { ready: true, duration: 2.0, seek(t) {} };</script></body></html>"
    }
}
