import AppKit
import Darwin
import UniformTypeIdentifiers
import WebKit

@main
struct GaoJiaYao {
    @MainActor
    static func main() {
        let application = NSApplication.shared
        let delegate = MealApplication()
        application.setActivationPolicy(delegate.activationPolicy)
        application.delegate = delegate
        withExtendedLifetime(delegate) {
            application.run()
        }
    }
}

@MainActor
private final class MealApplication: NSObject, NSApplicationDelegate {
    private let appName = "搞佳肴"
    private var window: NSWindow?
    private var browser: WKWebView?
    private var statusItem: NSStatusItem?

#if GAO_MAC_VERIFY
    private let smokeMode = CommandLine.arguments.contains("--native-smoke")
#endif

    var activationPolicy: NSApplication.ActivationPolicy {
#if GAO_MAC_VERIFY
        if smokeMode { return .accessory }
#endif
        return .regular
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let directory = Result { try dataDirectory() }
        let storage = directory.flatMap { url in Result { try LibraryStore(directory: url) } }
#if GAO_MAC_VERIFY
        if smokeMode, case .failure(let error) = storage {
            NativeSmoke.fail(error.localizedDescription)
        }
#endif
        if case .failure(let error) = storage, let libraryError = error as? LibraryError,
           case .inUse(let instanceID) = libraryError {
            DistributedNotificationCenter.default().postNotificationName(
                reopenName(instanceID), object: nil, userInfo: nil, deliverImmediately: true
            )
            NSApp.terminate(nil)
            return
        }
        guard let resources = Bundle.main.resourceURL else {
            showLoadError("找不到搞佳肴的应用资源。")
            NSApp.terminate(nil)
            return
        }
        let webRoot = resources.appendingPathComponent("app", isDirectory: true)
        let entry = webRoot.appendingPathComponent("index.html")
        guard FileManager.default.isReadableFile(atPath: entry.path) else {
            showLoadError("找不到搞佳肴的界面入口。")
            NSApp.terminate(nil)
            return
        }

        let ai = (try? storage.get()).flatMap { _ in try? directory.get() }.map { RecipeAIService(directory: $0) }
        let bridge = LibraryBridge(entry: entry, store: storage, ai: ai)
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "gaoLibrary")
        configuration.userContentController.addUserScript(
            WKUserScript(source: LibraryBridge.bootstrap, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )

        let browser = WKWebView(frame: .zero, configuration: configuration)
        browser.navigationDelegate = bridge
        browser.uiDelegate = bridge
        self.browser = browser
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1180, height: 770),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        window.title = "\(appName) V\(version)"
        window.minSize = NSSize(width: 620, height: 520)
        window.isReleasedWhenClosed = false
        window.contentView = browser
        window.center()
        self.window = window

        browser.loadFileURL(entry, allowingReadAccessTo: webRoot)
#if GAO_MAC_VERIFY
        if smokeMode {
            Task { await NativeSmoke.run(browser) }
            return
        }
#endif
        if let library = try? storage.get() {
            DistributedNotificationCenter.default().addObserver(
                self, selector: #selector(reopen(_:)), name: reopenName(library.instanceID), object: nil,
                suspensionBehavior: .deliverImmediately
            )
        }
        installMainMenu()
        installStatusItem(icon: resources.appendingPathComponent("GaoJiaYao.icns"))
        showMainWindow()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ application: NSApplication) -> Bool {
        false
    }

    func applicationWillTerminate(_ notification: Notification) {
        PinnedCurl.stopAll()
    }

    func applicationShouldHandleReopen(_ application: NSApplication, hasVisibleWindows: Bool) -> Bool {
        showMainWindow()
        return true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let browser, browser.url != nil else { return .terminateNow }
        browser.callAsyncJavaScript(
            """
            try {
                return typeof window.gaoFlushPending !== 'function' || (await window.gaoFlushPending()) !== false;
            } catch {
                return false;
            }
            """,
            arguments: [:], in: nil, in: .page
        ) { result in
            switch result {
            case .success(let value):
                sender.reply(toApplicationShouldTerminate: (value as? Bool) != false)
            case .failure:
                sender.reply(toApplicationShouldTerminate: true)
            }
        }
        return .terminateLater
    }

    private func dataDirectory() throws -> URL {
        let supplied = CommandLine.arguments.dropFirst().filter { !$0.hasPrefix("-psn_") }
#if GAO_MAC_VERIFY
        let arguments = smokeMode ? supplied.filter { $0 != "--native-smoke" } : supplied
        guard !smokeMode || !arguments.isEmpty else { throw LibraryError.invalidPath }
#else
        let arguments = supplied
#endif
        if !arguments.isEmpty {
            guard arguments.count == 2, arguments[0] == "--data-dir", arguments[1].hasPrefix("/") else {
                throw LibraryError.invalidPath
            }
            return URL(fileURLWithPath: arguments[1], isDirectory: true)
        }
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                  appropriateFor: nil, create: false)
        return support.appendingPathComponent("GaoSeries/GaoJiaYao", isDirectory: true)
    }

    private func reopenName(_ instanceID: String) -> Notification.Name {
        Notification.Name("com.gaoseries.GaoJiaYao.reopen.\(instanceID)")
    }

    private func installMainMenu() {
        let menu = NSMenu()
        let application = NSMenu(title: appName)
        application.addItem(withTitle: "关于搞佳肴", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)),
                            keyEquivalent: "")
        application.addItem(.separator())
        application.addItem(withTitle: "隐藏搞佳肴", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        application.addItem(.separator())
        application.addItem(withTitle: "退出搞佳肴", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let applicationItem = NSMenuItem()
        applicationItem.submenu = application
        menu.addItem(applicationItem)

        let edit = NSMenu(title: "编辑")
        edit.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        let redo = edit.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        edit.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let editItem = NSMenuItem()
        editItem.submenu = edit
        menu.addItem(editItem)

        let windows = NSMenu(title: "窗口")
        windows.addItem(withTitle: "打开搞佳肴", action: #selector(showMainWindow), keyEquivalent: "0").target = self
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let windowsItem = NSMenuItem()
        windowsItem.submenu = windows
        menu.addItem(windowsItem)
        NSApp.mainMenu = menu
        NSApp.windowsMenu = windows
    }

    private func installStatusItem(icon: URL) {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let image = NSImage(contentsOf: icon) {
            image.size = NSSize(width: 18, height: 18)
            image.isTemplate = false
            item.button?.image = image
        } else {
            item.button?.title = "肴"
        }
        item.button?.toolTip = appName
        item.button?.setAccessibilityLabel(appName)
        let menu = NSMenu(title: appName)
        menu.addItem(withTitle: "打开搞佳肴", action: #selector(showMainWindow), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "退出搞佳肴", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "").target = NSApp
        item.menu = menu
        statusItem = item
    }

    @objc private func reopen(_ notification: Notification) {
        showMainWindow()
    }

    @objc private func showMainWindow() {
        if window?.isMiniaturized == true { window?.deminiaturize(nil) }
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    private func showLoadError(_ message: String) {
#if GAO_MAC_VERIFY
        if smokeMode { NativeSmoke.fail(message) }
#endif
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = message
        alert.runModal()
    }
}

@MainActor
private final class LibraryBridge: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    static let bootstrap = """
        (() => {
            const port = window.webkit.messageHandlers.gaoLibrary;
            Object.defineProperty(window, "gaoNative", {
                value: Object.freeze({
                    load: () => port.postMessage({ operation: "load" }),
                    save: json => port.postMessage({ operation: "save", json }),
                    copy: text => port.postMessage({ operation: "copy", text }),
                    aiStatus: () => port.postMessage({ operation: "ai_status" }),
                    aiSetKey: key => port.postMessage({ operation: "ai_set_key", key }),
                    aiDeleteKey: () => port.postMessage({ operation: "ai_delete_key" }),
                    aiFetch: url => port.postMessage({ operation: "ai_fetch", url }),
                    aiExtract: input => port.postMessage({ operation: "ai_extract", input })
                })
            });
        })();
        """

    private let entry: URL
    private let store: Result<LibraryStore, Error>
    private let ai: RecipeAIService?

    init(entry: URL, store: Result<LibraryStore, Error>, ai: RecipeAIService?) {
        self.entry = entry.standardizedFileURL.resolvingSymlinksInPath()
        self.store = store
        self.ai = ai
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame, isEntry(message.frameInfo.request.url),
              let request = message.body as? [String: Any], let operation = request["operation"] as? String else {
            replyHandler(nil, "资料请求无效。")
            return
        }
        if operation.hasPrefix("ai_") {
            handleAI(operation, request: request, reply: replyHandler)
            return
        }
        do {
            if operation == "load" {
                if let json = try store.get().load() {
                    replyHandler(json, nil)
                } else {
                    replyHandler(NSNull(), nil)
                }
            } else if operation == "save", let json = request["json"] as? String {
                try store.get().save(json)
                replyHandler(NSNull(), nil)
            } else if operation == "copy", let text = request["text"] as? String, !text.isEmpty, text.utf8.count <= 2_000_000 {
                let pasteboard = NSPasteboard.general
                pasteboard.clearContents()
                if pasteboard.setString(text, forType: .string) { replyHandler(NSNull(), nil) }
                else { replyHandler(nil, "剪贴板暂不可用。") }
            } else {
                replyHandler(nil, "资料请求无效。")
            }
        } catch {
            replyHandler(nil, error.localizedDescription)
        }
    }

    private func handleAI(_ operation: String, request: [String: Any],
                          reply: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard let ai else {
            reply(nil, AIError.keyUnavailable.localizedDescription)
            return
        }
        Task {
            do {
                let value: Any
                switch operation {
                case "ai_status":
                    value = try await ai.status().bridgeValue
                case "ai_set_key":
                    guard let key = request["key"] as? String, key.utf8.count <= 1024 else { throw AIError.invalidKey }
                    value = try await ai.setKey(key).bridgeValue
                case "ai_delete_key":
                    value = try await ai.deleteKey().bridgeValue
                case "ai_fetch":
                    guard let url = request["url"] as? String else { throw AIError.invalidSource }
                    value = try await ai.fetch(url).bridgeValue
                case "ai_extract":
                    guard let input = request["input"] as? [String: Any], let model = input["model"] as? String,
                          let text = input["text"] as? String, let images = input["images"] as? [String] else {
                        throw AIError.invalidRequest
                    }
                    value = try await ai.extract(AIRecipeInput(model: model, text: text, images: images))
                default:
                    throw AIError.invalidRequest
                }
                reply(value, nil)
            } catch let error as AIError {
                reply(nil, error.localizedDescription)
            } catch {
                reply(nil, AIError.apiUnavailable.localizedDescription)
            }
        }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void) {
        guard frame.isMainFrame, isEntry(frame.request.url), let window = webView.window else {
            completionHandler(nil)
            return
        }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        let textTypes = ["md", "srt", "vtt"].compactMap { UTType(filenameExtension: $0, conformingTo: .text) }
        let videoTypes = ["webm"].compactMap { UTType(filenameExtension: $0, conformingTo: .movie) }
        panel.allowedContentTypes = [.image, .plainText, .mpeg4Movie, .quickTimeMovie] + textTypes + videoTypes
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let allowed = navigationAction.targetFrame?.isMainFrame == true && isEntry(navigationAction.request.url)
        decisionHandler(allowed ? .allow : .cancel)
    }

    private func isEntry(_ url: URL?) -> Bool {
        guard let url, url.isFileURL else { return false }
        return url.standardizedFileURL.resolvingSymlinksInPath().path == entry.path
    }
}
