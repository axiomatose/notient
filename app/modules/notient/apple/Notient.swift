/// Component: network, login, settings, offline cache and live updates for app.ts (Exact 3)
/// Documentation: documentation/frontend/exact3-data.md
///
/// Exact 3's own `source` requests fix the server when the app is built, and app.ts has no fetch. Notient's server is the
/// person's to choose, so the app brings its own requests. The login token never leaves this file.
import ExactAppModules
import Foundation
import ImageIO
import Security
import UniformTypeIdentifiers
#if os(macOS)
  import AppKit
#endif

import struct ExactModules.CallContext
import enum ExactModules.ModuleCallError

@MainActor
final class NotientModule: ExactModule {
  private static let service = (Bundle.main.bundleIdentifier ?? "cc.notient.app") + ".store"
  private static let http: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 15
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.httpCookieStorage = nil
    return URLSession(configuration: config, delegate: SameHostRedirects(), delegateQueue: nil)
  }()
  // Read once, then kept in step: a screen asks for many things at once, and each would open the Keychain again.
  private static var login: [String: String] = read("login")
  private static var kept: [String: String] = read("settings")
  // Reads for the same address while one is on its way share it (a board's four loaders ask for the same thing). A write
  // empties this before and after, so nobody is handed an answer from before the write.
  private static var reading: [String: Task<HttpReply, Never>] = [:]
  private static var live: (server: String, ticket: String)?
  private static var liveTicks = 0.0
  // Files the person picked or dropped, by the id app.ts knows them by: it never sees or names a path.
  private static var files: [String: URL] = [:]
  #if os(macOS)
    private static var windowButtons: WindowButtons?
    private static var dropArea: FileDropArea?
  #endif

  /// `status` is 0 when the server could not be reached; any answer it gave, errors included, comes back as it is.
  func request(context: CallContext, args: LocalNotient_RequestArgs) async throws -> HttpReply {
    var request = try Self.authorized(args.server, args.path)
    request.httpMethod = args.method
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    // The server may sync a whole outside calendar before it answers a write.
    if args.method != "GET" { request.timeoutInterval = 120 }
    if !args.body.isEmpty { request.httpBody = Data(args.body.utf8) }
    guard args.method == "GET" else {
      Self.reading = [:]
      defer { Self.reading = [:] }
      return await Self.send(request)
    }
    let key = (request.value(forHTTPHeaderField: "Authorization") ?? "") + " " + args.server + args.path
    if let shared = Self.reading[key] { return await shared.value }
    let task = Task { [request] in
      // The first requests of a cold start can go out before the network is ready: ask again twice, a moment apart.
      var answer = await Self.send(request)
      for pause in [700, 1400] where answer.status == 0 {
        try? await Task.sleep(for: .milliseconds(pause))
        answer = await Self.send(request)
      }
      return answer
    }
    Self.reading[key] = task
    let answer = await task.value
    if Self.reading[key] == task { Self.reading[key] = nil }
    return answer
  }

  private static func authorized(_ server: String, _ path: String) throws -> URLRequest {
    guard let base = origin(server), path.hasPrefix("/"), !path.hasPrefix("//"), let url = URL(string: base + path)
    else { throw ModuleCallError.invalidArgument(field: "server", detail: "not a web address or path") }
    var request = URLRequest(url: url)
    // Only the server that gave the token gets it back.
    let token = login["server"] == base ? login["token"] ?? "" : ""
    if !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    return request
  }

  private static func send(_ request: URLRequest) async -> HttpReply {
    guard let (data, response) = try? await http.data(for: request) else { return HttpReply(status: 0, body: "") }
    return HttpReply(
      status: Double((response as? HTTPURLResponse)?.statusCode ?? 0), body: String(decoding: data, as: UTF8.self))
  }

  /// Every kept setting as one JSON object, and `token` as "kept" when there is a login: the token itself stays here.
  func settings(context: CallContext, args: LocalNotient_SettingsArgs) async throws -> String {
    var all = Self.kept
    if !(Self.login["token"] ?? "").isEmpty { all["token"] = "kept" }
    return String(decoding: try JSONEncoder().encode(all), as: UTF8.self)
  }

  /// A JSON object of the settings that changed; an empty text forgets one.
  func saveSettings(context: CallContext, args: LocalNotient_SaveSettingsArgs) async throws -> Bool {
    guard let changes = try? JSONDecoder().decode([String: String].self, from: Data(args.changes.utf8)),
      changes["token"] == nil
    else { throw ModuleCallError.invalidArgument(field: "changes", detail: "not an object of texts") }
    Self.kept.merge(changes) { _, new in new }
    Self.kept = Self.kept.filter { !$0.value.isEmpty }
    return Self.write("settings", Self.kept)
  }

  func signedIn(context: CallContext, args: LocalNotient_SignedInArgs) async throws -> Bool {
    guard let base = Self.origin(args.server) else {
      throw ModuleCallError.invalidArgument(field: "server", detail: "not a web address")
    }
    Self.reading = [:]
    Self.login = ["server": base, "token": args.token]
    return Self.write("login", Self.login)
  }

  func signedOut(context: CallContext, args: LocalNotient_SignedOutArgs) async throws -> Bool {
    Self.reading = [:]
    Self.login = [:]
    return Self.write("login", [:])
  }

  func saveCache(context: CallContext, args: LocalNotient_SaveCacheArgs) async throws -> Bool {
    let file = try Self.cacheFile(args.name)
    try Data(args.text.utf8).write(to: file, options: .atomic)
    return true
  }

  func loadCache(context: CallContext, args: LocalNotient_LoadCacheArgs) async throws -> String {
    let file = try Self.cacheFile(args.name)
    return (try? String(contentsOf: file, encoding: .utf8)) ?? ""
  }

  // MARK: files

  /// The images the person chose, as lines of "id<TAB>file name"; empty when they chose none.
  func pickImages(context: CallContext, args: LocalNotient_PickImagesArgs) async throws -> String {
    #if os(macOS)
      guard let window = sheetParent() else { return "" }
      let panel = NSOpenPanel()
      panel.allowedContentTypes = [.image]
      panel.allowsMultipleSelection = args.many
      guard await panel.beginSheetModal(for: window) == .OK else { return "" }
      return Self.handOut(panel.urls)
    #else
      return ""
    #endif
  }

  /// Sends one picked or dropped image as a form. Without asking the server: 415 when it is no image that can be read, 413
  /// when it is over the server's 10 MB.
  func upload(context: CallContext, args: LocalNotient_UploadArgs) async throws -> HttpReply {
    guard let file = Self.files[args.file] else {
      throw ModuleCallError.invalidArgument(field: "file", detail: "not a file that was picked")
    }
    var request = try Self.authorized(args.server, args.path)
    let photo = args.field == "avatar"
    guard let image = await Task.detached(operation: { Self.webImage(file, photo: photo) }).value
    else { return HttpReply(status: 415, body: "") }
    guard image.data.count <= 10 * 1024 * 1024 else { return HttpReply(status: 413, body: "") }
    let boundary = "notient-" + UUID().uuidString
    var body = Data()
    if !args.noteId.isEmpty {
      body.append(
        Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"noteId\"\r\n\r\n\(args.noteId)\r\n".utf8))
    }
    let base = String(file.deletingPathExtension().lastPathComponent.map { $0.isASCII && ($0.isLetter || $0.isNumber || " -_.".contains($0)) ? $0 : "_" })
    let head = "Content-Disposition: form-data; name=\"\(args.field)\"; filename=\"\(base).\(image.ext)\""
    body.append(Data("--\(boundary)\r\n\(head)\r\nContent-Type: \(image.type)\r\n\r\n".utf8))
    body.append(image.data)
    body.append(Data("\r\n--\(boundary)--\r\n".utf8))
    request.httpMethod = "POST"
    request.httpBody = body
    request.timeoutInterval = 120
    request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
    Self.reading = [:]
    defer { Self.reading = [:] }
    return await Self.send(request)
  }

  /// The Markdown and text files among dropped files and inside dropped folders, as JSON
  /// `{files: [{id, name, folder}], skipped}`; `folder` is the path from the dropped folder, with it.
  func findNotes(context: CallContext, args: LocalNotient_FindNotesArgs) async throws -> String {
    let dropped = Self.lines(args.files).compactMap { Self.files[$0] }
    let found = await Task.detached { Self.notes(in: dropped) }.value
    var answer = FoundNotes(files: [], skipped: found.skipped)
    for note in found.files {
      let id = UUID().uuidString
      Self.files[id] = note.url
      answer.files.append(.init(id: id, name: note.url.lastPathComponent, folder: note.folder))
    }
    return String(decoding: try JSONEncoder().encode(answer), as: UTF8.self)
  }

  func readText(context: CallContext, args: LocalNotient_ReadTextArgs) async throws -> String {
    guard let file = Self.files[args.file] else {
      throw ModuleCallError.invalidArgument(field: "file", detail: "not a file that was dropped")
    }
    return String(decoding: try Data(contentsOf: file), as: UTF8.self)
  }

  /// Downloads an export, then asks where to keep it. `status` as in `request`, or -1 when the file could not be written;
  /// not `saved` with a good status means the person cancelled.
  func saveExport(context: CallContext, args: LocalNotient_SaveExportArgs) async throws -> SavedExport {
    #if os(macOS)
      var request = try Self.authorized(args.server, args.path)
      request.timeoutInterval = 120
      guard let (download, response) = try? await Self.http.download(for: request),
        let reply = response as? HTTPURLResponse
      else { return SavedExport(status: 0, saved: false, count: 0, skipped: 0) }
      defer { try? FileManager.default.removeItem(at: download) }
      let count = Double(reply.value(forHTTPHeaderField: "x-notes-exported") ?? "1") ?? 1
      let skipped = Double(reply.value(forHTTPHeaderField: "x-vault-skipped") ?? "0") ?? 0
      func answer(_ status: Int, saved: Bool = false) -> SavedExport {
        SavedExport(status: Double(status), saved: saved, count: count, skipped: skipped)
      }
      guard reply.statusCode == 200, let window = sheetParent() else { return answer(reply.statusCode) }
      let panel = NSSavePanel()
      panel.nameFieldStringValue = args.name
      if let type = UTType(filenameExtension: (args.name as NSString).pathExtension) { panel.allowedContentTypes = [type] }
      guard await panel.beginSheetModal(for: window) == .OK, let place = panel.url else { return answer(200) }
      do {
        // The panel has already asked about a file that is there.
        try Data(contentsOf: download, options: .mappedIfSafe).write(to: place, options: .atomic)
        return answer(200, saved: true)
      } catch {
        return answer(-1)
      }
    #else
      return SavedExport(status: -1, saved: false, count: 0, skipped: 0)
    #endif
  }

  /// "over" while files are held above the window, "away" when they leave, "drop" with the files when they land.
  func fileDrops(context: CallContext) -> AsyncStream<FileDrop> {
    AsyncStream(bufferingPolicy: .bufferingNewest(64)) { continuation in
      #if os(macOS)
        let watcher = Task { @MainActor [weak self] in
          guard let window = await self?.window() else { return }
          var ticks = 0.0
          Self.dropArea?.removeFromSuperview()
          Self.dropArea = FileDropArea(over: window) { status, urls in
            ticks += 1
            let images = urls.filter { UTType(filenameExtension: $0.pathExtension)?.conforms(to: .image) == true }
            continuation.yield(
              FileDrop(
                status: status, ticks: ticks, images: Self.handOut(images),
                notes: Self.handOut(urls.filter { !images.contains($0) })))
          }
        }
        continuation.onTermination = { _ in watcher.cancel() }
      #else
        continuation.finish()
      #endif
    }
  }

  private static func handOut(_ urls: [URL]) -> String {
    urls.map { url in
      let id = UUID().uuidString
      files[id] = url
      return id + "\t" + url.lastPathComponent.replacing(/[\t\r\n]/, with: " ")
    }.joined(separator: "\n")
  }

  private static func lines(_ files: String) -> [String] {
    files.split(separator: "\n").map { String($0.prefix { $0 != "\t" }) }
  }

  /// The file as it is when the server takes its type, else as JPEG (an iPhone's HEIC). A profile photo over the server's
  /// 2 MB is made smaller.
  nonisolated private static func webImage(_ file: URL, photo: Bool) -> (data: Data, type: String, ext: String)? {
    guard let data = try? Data(contentsOf: file), let source = CGImageSourceCreateWithData(data as CFData, nil),
      let name = CGImageSourceGetType(source) as String?, let type = UTType(name), CGImageSourceGetCount(source) > 0
    else { return nil }
    let small = !photo || data.count <= 2 * 1024 * 1024
    if small, [.png, .jpeg, .webP].contains(type) || (type == .gif && !photo), let mime = type.preferredMIMEType {
      return (data, mime, type.preferredFilenameExtension ?? "jpg")
    }
    let made = NSMutableData()
    guard let out = CGImageDestinationCreateWithData(made, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
    if photo {
      let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 1024,
      ]
      guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
      CGImageDestinationAddImage(out, image, nil)
    } else {
      CGImageDestinationAddImageFromSource(
        out, source, 0, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
    }
    return CGImageDestinationFinalize(out) ? (made as Data, "image/jpeg", "jpg") : nil
  }

  private struct FoundNotes: Encodable {
    struct File: Encodable { let id: String, name: String, folder: [String] }
    var files: [File]
    let skipped: Int
  }

  nonisolated private static func notes(in dropped: [URL]) -> (files: [(url: URL, folder: [String])], skipped: Int) {
    var files: [(url: URL, folder: [String])] = []
    var skipped = 0
    func isNote(_ url: URL) -> Bool { ["md", "markdown", "mdown", "txt"].contains(url.pathExtension.lowercased()) }
    func take(_ url: URL, _ folder: [String]) {
      let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
      if files.count < 3000, size <= 2 * 1024 * 1024 { files.append((url, folder)) } else { skipped += 1 }
    }
    // A link inside a folder is not followed: it could lead back up.
    func walk(_ folder: URL, _ path: [String]) {
      let keys: [URLResourceKey] = [.isDirectoryKey, .isRegularFileKey, .fileSizeKey]
      guard
        let inside = try? FileManager.default.contentsOfDirectory(
          at: folder, includingPropertiesForKeys: keys, options: .skipsHiddenFiles)
      else { return skipped += 1 }
      for url in inside.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) {
        let kind = try? url.resourceValues(forKeys: Set(keys))
        if kind?.isDirectory == true {
          if url.lastPathComponent != "node_modules" { walk(url, path + [url.lastPathComponent]) }
        } else if kind?.isRegularFile == true, isNote(url) {
          take(url, path)
        }
      }
    }
    for url in dropped {
      if (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true {
        walk(url, [url.lastPathComponent])
      } else if isNote(url) {
        take(url, [])
      } else {
        skipped += 1
      }
    }
    return (files, skipped)
  }

  #if os(macOS)
    /// The app's window, once it is up; nil when the asker has gone.
    private func window() async -> NSWindow? {
      while !Task.isCancelled {
        if let found = context.displayView?.window
          ?? NSApp.windows.first(where: { $0.standardWindowButton(.zoomButton) != nil })
        {
          return found
        }
        try? await Task.sleep(for: .milliseconds(30))
      }
      return nil
    }

    /// A panel waits behind a sheet that is already up, so it goes on the topmost one.
    private func sheetParent() -> NSWindow? {
      var top = context.displayView?.window ?? NSApp.mainWindow
      while let sheet = top?.attachedSheet { top = sheet }
      return top
    }
  #endif

  // MARK: live updates and the window

  /// The single-use ticket the next `liveEvents` opens its socket with.
  func prepareLive(context: CallContext, args: LocalNotient_PrepareLiveArgs) async throws -> Bool {
    guard let base = Self.origin(args.server) else {
      throw ModuleCallError.invalidArgument(field: "server", detail: "not a web address")
    }
    Self.live = (base, args.ticket)
    return true
  }

  /// "open", then "message" as "open" with its text and a higher `ticks`, then "close". The Contract asks for a new ticket.
  func liveEvents(context: CallContext) -> AsyncStream<LiveEvent> {
    AsyncStream(bufferingPolicy: .bufferingNewest(64)) { continuation in
      guard let live = Self.live, var parts = URLComponents(string: live.server) else {
        continuation.yield(LiveEvent(status: "close", ticks: Self.liveTicks, text: ""))
        return continuation.finish()
      }
      Self.live = nil
      parts.scheme = parts.scheme == "https" ? "wss" : "ws"
      parts.path = "/live"
      parts.queryItems = [URLQueryItem(name: "ticket", value: live.ticket)]
      guard let url = parts.url else { return continuation.finish() }
      var request = URLRequest(url: url)
      request.timeoutInterval = 120  // the pings below keep a quiet socket inside it
      let socket = Self.http.webSocketTask(with: request)
      let reader = Task { @MainActor in
        socket.resume()
        let pings = Task {
          while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(30))
            socket.sendPing { error in if error != nil { socket.cancel() } }
          }
        }
        defer { pings.cancel() }
        socket.sendPing { error in
          if error == nil {
            Task { @MainActor in
              continuation.yield(LiveEvent(status: "open", ticks: Self.liveTicks, text: ""))
            }
          }
        }
        while let message = try? await socket.receive() {
          Self.reading = [:]
          Self.liveTicks += 1
          if case .string(let text) = message {
            continuation.yield(LiveEvent(status: "open", ticks: Self.liveTicks, text: text))
          }
        }
        continuation.yield(LiveEvent(status: "close", ticks: Self.liveTicks, text: ""))
        continuation.finish()
      }
      continuation.onTermination = { _ in
        reader.cancel()
        socket.cancel(with: .goingAway, reason: nil)
      }
    }
  }

  /// Where the page's own title bar may start, clear of the close, minimize and zoom buttons (0 in full screen, and on iOS).
  /// Exact 3 leaves env(titlebar-area-x) empty on macOS and shows the window's title over the page.
  func titlebar(context: CallContext) -> AsyncStream<Titlebar> {
    AsyncStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
      #if os(macOS)
        let watcher = Task { @MainActor [weak self] in
          guard let window = await self?.window() else { return }
          Self.windowButtons = WindowButtons(window) { continuation.yield(Titlebar(left: $0)) }
        }
        continuation.onTermination = { _ in watcher.cancel() }
      #else
        continuation.yield(Titlebar(left: 0))
      #endif
    }
  }

  // MARK: -

  /// "https://notes.example.com/anything" as "https://notes.example.com", or nil when it is no web address.
  private static func origin(_ text: String) -> String? {
    guard let parts = URLComponents(string: text), let scheme = parts.scheme?.lowercased(),
      scheme == "https" || scheme == "http", let host = parts.host, !host.isEmpty, parts.user == nil
    else { return nil }
    return "\(scheme)://\(host.lowercased())" + (parts.port.map { ":\($0)" } ?? "")
  }

  private static func cacheFile(_ name: String) throws -> URL {
    guard !name.isEmpty, name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") })
    else { throw ModuleCallError.invalidArgument(field: "name", detail: "letters, digits and hyphens only") }
    let folder = try FileManager.default.url(
      for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
    ).appendingPathComponent(service, isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder.appendingPathComponent(name + ".json")
  }

  private static func item(_ key: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: key]
  }

  private static func read(_ key: String) -> [String: String] {
    var query = item(key)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var found: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return [:] }
    return (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
  }

  private static func write(_ key: String, _ value: [String: String]) -> Bool {
    if value.isEmpty {
      let status = SecItemDelete(item(key) as CFDictionary)
      return status == errSecSuccess || status == errSecItemNotFound
    }
    guard let json = try? JSONEncoder().encode(value) else { return false }
    let data = [kSecValueData as String: json]
    let status = SecItemUpdate(item(key) as CFDictionary, data as CFDictionary)
    guard status == errSecItemNotFound else { return status == errSecSuccess }
    var fresh: [String: Any] = item(key)
    fresh[kSecValueData as String] = json
    fresh[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
    return SecItemAdd(fresh as CFDictionary, nil) == errSecSuccess
  }
}

/// A redirect to another host or to plain http would carry the token along, so it is not followed.
private final class SameHostRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? {
    let old = task.originalRequest?.url
    let new = request.url
    return old?.host == new?.host && old?.port == new?.port && old?.scheme == new?.scheme ? request : nil
  }
}

#if os(macOS)
  /// Lies over the whole page and takes files from other apps. Clicks go through it, and so do the page's own drags, which
  /// carry no file.
  @MainActor
  private final class FileDropArea: NSView {
    private let report: (String, [URL]) -> Void

    init(over window: NSWindow, report: @escaping (String, [URL]) -> Void) {
      self.report = report
      super.init(frame: window.contentView?.bounds ?? .zero)
      autoresizingMask = [.width, .height]
      registerForDraggedTypes([.fileURL])
      window.contentView?.addSubview(self, positioned: .above, relativeTo: nil)
    }
    required init?(coder: NSCoder) { nil }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
      report("over", [])
      return .copy
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { .copy }
    override func draggingExited(_ sender: NSDraggingInfo?) { report("away", []) }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
      let urls = sender.draggingPasteboard.readObjects(
        forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
      report(urls.isEmpty ? "away" : "drop", urls)
      return !urls.isEmpty
    }
  }

  /// Centres the window's buttons on the page's own bar and reports the room they take. A toolbar would centre them too, but
  /// it takes every click in the bar.
  @MainActor
  private final class WindowButtons {
    private static let bar = 52.0  // the page's bar: 44pt, its contents 8pt down
    private weak var window: NSWindow?
    private let report: (Double) -> Void
    private var watches: [Any] = []

    init(_ window: NSWindow, report: @escaping (Double) -> Void) {
      (self.window, self.report) = (window, report)
      window.titleVisibility = .hidden
      // Exact puts up a toolbar with a Back button when a page opens; the page has its own way back (the crumbs).
      watches.append(
        window.observe(\.toolbar) { [weak self] window, _ in
          MainActor.assumeIsolated {
            if window.toolbar != nil { window.toolbar = nil }
            self?.place()
          }
        })
      if window.toolbar != nil { window.toolbar = nil }
      // AppKit puts the buttons back where it wants them after each of these.
      for name in [
        NSWindow.didResizeNotification, NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification,
        NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification,
      ] {
        watches.append(
          NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.place() }
          })
      }
      place()
    }

    private func place() {
      guard let window, let close = window.standardWindowButton(.closeButton) else { return }
      guard !window.styleMask.contains(.fullScreen), let holder = close.superview?.superview else { return report(0) }
      holder.frame = NSRect(
        x: 0, y: window.frame.height - Self.bar, width: window.frame.width, height: Self.bar)
      var right = 0.0
      for kind in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
        guard let button = window.standardWindowButton(kind) else { continue }
        let x = right == 0 ? 19 : right + 9
        button.setFrameOrigin(NSPoint(x: x, y: (Self.bar - button.frame.height) / 2))
        right = x + button.frame.width
      }
      report(right + 4)
    }
  }
#endif
