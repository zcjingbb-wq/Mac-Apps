import AppKit
import Network
import UniformTypeIdentifiers
import WebKit

private let appName = "掌上匣"

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate,
    WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    private let portPreference = "LocalSitePort"
    private var server: LocalSiteServer?
    private var window: NSWindow?
    private var browser: WKWebView?
    private var terminationPending = false
    private var downloadPaths: [ObjectIdentifier: (temporary: URL, destination: URL)] = [:]

    func applicationDidFinishLaunching(_ notification: Notification) {
        installMenu()
        let root = Bundle.main.resourceURL!.appendingPathComponent("site", isDirectory: true)
        guard FileManager.default.fileExists(atPath: root.appendingPathComponent("index.html").path) else {
            showStartupError("应用缺少网页组件，请重新安装掌上匣。")
            return
        }

        let savedPort = UserDefaults.standard.integer(forKey: portPreference)
        // Once selected, preserve this origin even if it is temporarily occupied.
        let ports: [UInt16] = if let port = UInt16(exactly: savedPort), port != 0 {
            [port]
        } else {
            [52743, 52744, 52745]
        }
        startServer(root: root, candidates: ports[...])
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let browser else { return .terminateNow }
        if terminationPending { return .terminateLater }
        terminationPending = true
        browser.callAsyncJavaScript("await window.GBAPocket?.flush()", arguments: [:], in: nil, in: .page) { [weak self] _ in
            self?.finishTermination()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
            self?.finishTermination()
        }
        return .terminateLater
    }

    private func finishTermination() {
        guard terminationPending else { return }
        terminationPending = false
        NSApp.reply(toApplicationShouldTerminate: true)
    }

    private func startServer(root: URL, candidates: ArraySlice<UInt16>) {
        guard let port = candidates.first else {
            showStartupError("无法启动本地游戏页面。请退出正在运行的掌上匣，再试一次。")
            return
        }
        do {
            let candidate = try LocalSiteServer(root: root, port: port)
            server = candidate
            candidate.start { [weak self, weak candidate] state in
                DispatchQueue.main.async {
                    guard let self, let candidate, self.server === candidate else { return }
                    switch state {
                    case .ready:
                        UserDefaults.standard.set(Int(port), forKey: self.portPreference)
                        if self.window == nil { self.showWindow(at: candidate.origin) }
                    case .failed, .waiting:
                        self.server = nil
                        if self.window != nil {
                            self.showStartupError("本地游戏页面已停止。请重新打开掌上匣。")
                        } else {
                            self.startServer(root: root, candidates: candidates.dropFirst())
                        }
                    default:
                        break
                    }
                }
            }
        } catch {
            startServer(root: root, candidates: candidates.dropFirst())
        }
    }

    private func showWindow(at origin: URL) {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.preferences.isElementFullscreenEnabled = true
        configuration.userContentController.add(self, name: "pocketFullscreen")
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.uiDelegate = self
        webView.navigationDelegate = self
        browser = webView

        let appWindow = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1120, height: 835),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        appWindow.title = appName
        appWindow.contentMinSize = NSSize(width: 520, height: 480)
        appWindow.collectionBehavior.insert(.fullScreenPrimary)
        appWindow.contentView = webView
        appWindow.delegate = self
        appWindow.center()
        appWindow.setFrameAutosaveName("GBAPocketWindow")
        appWindow.isReleasedWhenClosed = false
        window = appWindow

        webView.load(URLRequest(url: origin))
        appWindow.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func isLocal(_ url: URL?) -> Bool {
        guard let url, let origin = server?.origin else { return false }
        return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
            && url.user == nil && url.password == nil
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        let url = navigationAction.request.url
        if navigationAction.shouldPerformDownload, isLocal(navigationAction.sourceFrame.request.url),
           url?.scheme == "blob", let value = url?.absoluteString,
           isLocal(URL(string: String(value.dropFirst("blob:".count)))) {
            decisionHandler(.download)
        } else {
            decisionHandler(isLocal(url) ? .allow : .cancel)
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        guard let window, let saveType = UTType(filenameExtension: "sav") else {
            completionHandler(nil)
            return
        }
        let panel = NSSavePanel()
        panel.title = "导出 GBA 存档"
        panel.allowedContentTypes = [saveType]
        panel.canCreateDirectories = true
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.beginSheetModal(for: window) { [weak self] answer in
            guard let self, answer == .OK, let destination = panel.url else {
                completionHandler(nil)
                return
            }
            do {
                let temporaryFolder = try FileManager.default.url(
                    for: .itemReplacementDirectory, in: .userDomainMask,
                    appropriateFor: destination, create: true
                )
                let temporary = temporaryFolder.appendingPathComponent("save.sav")
                self.downloadPaths[ObjectIdentifier(download)] = (temporary, destination)
                completionHandler(temporary)
            } catch {
                self.showExportError()
                completionHandler(nil)
            }
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let paths = downloadPaths.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let manager = FileManager.default
        defer { try? manager.removeItem(at: paths.temporary.deletingLastPathComponent()) }
        do {
            if manager.fileExists(atPath: paths.destination.path) {
                _ = try manager.replaceItemAt(paths.destination, withItemAt: paths.temporary)
            } else {
                try manager.moveItem(at: paths.temporary, to: paths.destination)
            }
        } catch {
            showExportError()
        }
    }

    func download(_ download: WKDownload, didFailWithError error: any Error, resumeData: Data?) {
        guard let paths = downloadPaths.removeValue(forKey: ObjectIdentifier(download)) else { return }
        try? FileManager.default.removeItem(at: paths.temporary.deletingLastPathComponent())
        showExportError()
    }

    private func showExportError() {
        guard let window else { return }
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "无法写入存档"
        alert.informativeText = "请检查文件夹的写入权限，再试一次。"
        alert.beginSheetModal(for: window)
    }

    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        guard isLocal(frame.request.url), let window else {
            completionHandler(nil)
            return
        }
        let panel = NSOpenPanel()
        panel.title = "打开 GBA 文件"
        panel.prompt = "打开"
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.allowedContentTypes = ["gba", "sav"].compactMap { UTType(filenameExtension: $0) }
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        guard isLocal(frame.request.url), let window else {
            completionHandler(false)
            return
        }
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "继续")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { answer in
            completionHandler(answer == .alertFirstButtonReturn)
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "pocketFullscreen", message.frameInfo.isMainFrame, isLocal(message.frameInfo.request.url) else { return }
        window?.toggleFullScreen(nil)
    }

    func windowDidEnterFullScreen(_ notification: Notification) {
        browser?.evaluateJavaScript("document.getElementById('fullscreen').textContent = '退出全屏'")
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        browser?.evaluateJavaScript("document.getElementById('fullscreen').textContent = '全屏'")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }

    private func showStartupError(_ message: String) {
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = "无法打开掌上匣"
        alert.informativeText = message
        alert.addButton(withTitle: "退出")
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
        NSApp.terminate(nil)
    }

    private func installMenu() {
        let mainMenu = NSMenu()
        let applicationItem = NSMenuItem()
        let applicationMenu = NSMenu(title: appName)
        applicationMenu.addItem(withTitle: "关于\(appName)", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        applicationMenu.addItem(.separator())
        applicationMenu.addItem(withTitle: "隐藏\(appName)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        applicationMenu.addItem(withTitle: "退出\(appName)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        applicationItem.submenu = applicationMenu
        mainMenu.addItem(applicationItem)

        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        let fullscreen = windowMenu.addItem(withTitle: "切换全屏", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fullscreen.keyEquivalentModifierMask = [.command, .control]
        windowItem.submenu = windowMenu
        mainMenu.addItem(windowItem)
        NSApp.mainMenu = mainMenu
        NSApp.windowsMenu = windowMenu
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
