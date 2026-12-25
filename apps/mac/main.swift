// The Mac app: a small window around the page, plus what macOS knows about the music playing.
import Cocoa
import WebKit

/// Answers the page's requests from the files inside the app, so it never needs a server.
final class PackedFiles: NSObject, WKURLSchemeHandler {
    static let types = ["html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "svg": "image/svg+xml", "woff2": "font/woff2"]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        let name = url.lastPathComponent == "/" || url.lastPathComponent.isEmpty ? "index.html" : url.lastPathComponent
        guard let type = PackedFiles.types[(name as NSString).pathExtension],
              let file = Bundle.main.url(forResource: name, withExtension: nil, subdirectory: "page"),
              let data = try? Data(contentsOf: file),
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type, "Content-Length": "\(data.count)", "Cache-Control": "no-store"])
        else { return task.didFailWithError(URLError(.fileDoesNotExist)) }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

/// Follows what's playing. macOS only tells its own programs, so this asks through one of them (perl),
/// using mediaremote-adapter by Jonas van den Berg.
final class MediaReader {
    private let send: ([String: Any]) -> Void
    private let work = DispatchQueue(label: "media")
    private var stream: Process?
    private var timer: DispatchSourceTimer?
    private var buffer = Data()
    private var facts: [String: Any] = [:]
    private var alive = false
    private var quitting = false

    // The picture can arrive after the title, and until then it's still the last song's.
    private var song = ""
    private var songSince = Date.distantPast
    private var lastPicture = ""
    private var sentPicture = ""
    private var coverMessage: [String: Any]?

    init(send: @escaping ([String: Any]) -> Void) { self.send = send }

    private func adapter(_ arguments: [String]) -> Process {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/perl")
        process.arguments = [
            Bundle.main.path(forResource: "mediaremote-adapter", ofType: "pl") ?? "",
            Bundle.main.privateFrameworksPath.map { $0 + "/MediaRemoteAdapter.framework" } ?? "",
        ] + arguments
        process.standardInput = FileHandle.nullDevice
        return process
    }

    func start() {
        work.async { [self] in
            listen()
            let timer = DispatchSource.makeTimerSource(queue: work)
            timer.schedule(deadline: .now() + 0.4, repeating: 0.4)
            timer.setEventHandler { [weak self] in self?.report() }
            timer.resume()
            self.timer = timer
        }
    }

    /// The page was (re)loaded and knows nothing yet.
    func again() { work.async { [self] in if let coverMessage { send(coverMessage) } } }

    func stop() {
        work.sync { [self] in
            quitting = true
            stream?.terminate()
        }
    }

    private func listen() {
        guard !quitting else { return }
        let process = adapter(["stream", "--micros", "--debounce=50"])
        let pipe = Pipe()
        process.standardOutput = pipe
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil } // It ended.
            else { self?.work.async { self?.take(data) } }
        }
        process.terminationHandler = { [weak self] _ in self?.work.async { self?.lost() } }
        buffer.removeAll()
        facts = [:]
        do {
            try process.run()
            stream = process
            alive = true
        } catch { lost() }
    }

    private func lost() {
        guard !quitting else { return }
        alive = false
        send(["down": true])
        work.asyncAfter(deadline: .now() + 2) { [weak self] in self?.listen() }
    }

    private func take(_ data: Data) {
        buffer.append(data)
        while let end = buffer.firstIndex(of: 10) {
            let line = buffer[buffer.startIndex..<end]
            buffer = Data(buffer[(end + 1)...])
            guard let update = try? JSONSerialization.jsonObject(with: Data(line)) as? [String: Any],
                  let payload = update["payload"] as? [String: Any] else { continue }
            if update["diff"] as? Bool == true {
                for (key, value) in payload { facts[key] = value is NSNull ? nil : value }
            } else {
                facts = payload.filter { !($0.value is NSNull) }
            }
            report()
        }
    }

    private func number(_ key: String) -> Double {
        let value = (facts[key] as? NSNumber)?.doubleValue ?? 0
        return value.isFinite ? value : 0
    }

    private func report() {
        guard alive else { return }
        guard let title = facts["title"] as? String, !title.isEmpty else {
            song = ""
            return send(["sessions": []])
        }
        let app = facts["parentApplicationBundleIdentifier"] as? String ?? facts["bundleIdentifier"] as? String ?? ""
        let artist = facts["artist"] as? String ?? ""
        let playing = facts["playing"] as? Bool ?? false
        let rate = number("playbackRate")
        lookAtCover(app: app, title: title, artist: artist)
        send(["sessions": [[
            "app": app, "playing": playing, "title": title, "artist": artist, "album": facts["album"] as? String ?? "",
            "positionMs": number("elapsedTimeMicros") / 1000, "durationMs": number("durationMicros") / 1000,
            "updatedMs": number("timestampEpochMicros") / 1000, "rate": rate > 0 ? rate : 1,
        ] as [String: Any]]])
    }

    private func lookAtCover(app: String, title: String, artist: String) {
        let current = [app, title, artist].joined(separator: "\n")
        if current != song {
            song = current
            songSince = Date()
            lastPicture = sentPicture
            sentPicture = ""
        }
        guard let picture = facts["artworkData"] as? String, !picture.isEmpty, picture != sentPicture else { return }
        // Still the last song's picture? It may be about to change, or the two may share an album.
        if picture == lastPicture && Date().timeIntervalSince(songSince) < 1.8 { return }
        sentPicture = picture
        let message: [String: Any] = ["cover": ["app": app, "title": title, "artist": artist, "data": picture.filter { !$0.isWhitespace }]]
        coverMessage = message
        send(message)
    }

    func control(_ command: String, title: String, ms: Double) {
        work.async { [self] in
            guard facts["title"] as? String == title else { return } // The song changed in the meantime.
            let codes = ["toggle": "2", "next": "4", "previous": "5"]
            if command == "seek" { try? adapter(["seek", String(Int(ms * 1000))]).run() }
            else if let code = codes[command] { try? adapter(["send", code]).run() }
        }
    }
}

final class App: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private let dark = NSColor(srgbRed: 0x23 / 255, green: 0x04 / 255, blue: 0x0f / 255, alpha: 1) // Like the page before it knows the song.
    private let home = URL(string: "lyrics://app/")!
    private var window: NSWindow!
    private var view: WKWebView!
    private var reader: MediaReader!
    private var normal: NSRect?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let settings = WKWebViewConfiguration()
        settings.setURLSchemeHandler(PackedFiles(), forURLScheme: "lyrics")
        settings.userContentController.add(self, name: "host")
        view = WKWebView(frame: .zero, configuration: settings)
        view.navigationDelegate = self
        view.underPageBackgroundColor = dark
        view.setValue(false, forKey: "drawsBackground") // No white flash before the page is there.

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 680), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Lyrics"
        window.appearance = NSAppearance(named: .darkAqua)
        window.titlebarAppearsTransparent = true
        window.backgroundColor = dark
        window.contentMinSize = NSSize(width: 260, height: 200)
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        reader = MediaReader { [weak self] message in
            guard let data = try? JSONSerialization.data(withJSONObject: message), let text = String(data: data, encoding: .utf8) else { return }
            DispatchQueue.main.async { self?.view.evaluateJavaScript("window.hear?.(\(text))", completionHandler: nil) }
        }
        reader.start()
        view.load(URLRequest(url: home))
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == home.scheme,
              let order = message.body as? [String: Any], let command = order["command"] as? String else { return }
        switch command {
        case "ready": reader.again()
        case "float": float(order["on"] as? Bool ?? false)
        case "colour": // The title bar is see-through, so this is what it looks like.
            guard let rgb = (order["rgb"] as? [NSNumber])?.map({ CGFloat($0.doubleValue) / 255 }), rgb.count == 3 else { return }
            window.backgroundColor = NSColor(srgbRed: rgb[0], green: rgb[1], blue: rgb[2], alpha: 1)
        default: reader.control(command, title: order["title"] as? String ?? "", ms: (order["ms"] as? NSNumber)?.doubleValue ?? 0)
        }
    }

    /// Shrink to a small window that stays on top, or go back.
    private func float(_ on: Bool) {
        if on {
            if window.styleMask.contains(.fullScreen) { window.toggleFullScreen(nil) }
            normal = window.frame
            let size = window.frameRect(forContentRect: NSRect(x: 0, y: 0, width: 380, height: 320)).size
            let screen = (window.screen ?? NSScreen.main)?.visibleFrame ?? .zero
            window.setFrame(NSRect(x: screen.maxX - size.width - 16, y: screen.minY + 16, width: size.width, height: size.height), display: true, animate: true)
        } else if let normal {
            window.setFrame(normal, display: true, animate: true)
        }
        window.level = on ? .floating : .normal
        window.collectionBehavior = on ? [.canJoinAllSpaces, .fullScreenAuxiliary] : []
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url?.scheme == home.scheme ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.load(URLRequest(url: home)) }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { reader.stop() }
}

func makeMenu() -> NSMenu {
    let bar = NSMenu()
    func add(_ title: String, _ items: [NSMenuItem]) {
        let menu = NSMenu(title: title)
        items.forEach(menu.addItem)
        let holder = NSMenuItem()
        holder.submenu = menu
        bar.addItem(holder)
    }
    add("Lyrics", [
        NSMenuItem(title: "About Lyrics", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: ""),
        .separator(),
        NSMenuItem(title: "Hide Lyrics", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h"),
        NSMenuItem(title: "Quit Lyrics", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"),
    ])
    add("Edit", [NSMenuItem(title: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")])
    add("Window", [
        NSMenuItem(title: "Minimise", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m"),
        NSMenuItem(title: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w"),
    ])
    return bar
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.mainMenu = makeMenu()
app.run()
