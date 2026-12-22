/// Component: network, login, settings, offline cache and live updates for app.ts (Exact 3)
/// Documentation: documentation/frontend/exact3-data.md
///
/// Exact 3's own `source` requests fix the server when the app is built, and app.ts has no fetch. Notient's server is the
/// person's to choose, so the app brings its own requests. The login token never leaves this file.
import ExactAppModules
import Foundation
import Security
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
  private static var toolbarWatch: NSKeyValueObservation?

  /// `status` is 0 when the server could not be reached; any answer it gave, errors included, comes back as it is.
  func request(context: CallContext, args: LocalNotient_RequestArgs) async throws -> HttpReply {
    guard let base = Self.origin(args.server), args.path.hasPrefix("/"), !args.path.hasPrefix("//"),
      let url = URL(string: base + args.path)
    else { throw ModuleCallError.invalidArgument(field: "server", detail: "not a web address or path") }
    var request = URLRequest(url: url)
    request.httpMethod = args.method
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    // The server may sync a whole outside calendar before it answers a write.
    if args.method != "GET" { request.timeoutInterval = 120 }
    if !args.body.isEmpty { request.httpBody = Data(args.body.utf8) }
    // Only the server that gave the token gets it back.
    let token = Self.login["server"] == base ? Self.login["token"] ?? "" : ""
    if !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    guard args.method == "GET" else {
      Self.reading = [:]
      defer { Self.reading = [:] }
      return await Self.send(request)
    }
    let key = token + " " + url.absoluteString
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
  /// Exact 3 leaves env(titlebar-area-x) empty on macOS and shows the window's title over the page. An empty unified toolbar
  /// makes the bar 52pt tall, which centres the buttons on the page's bar.
  func titlebar(context: CallContext) -> AsyncStream<Titlebar> {
    AsyncStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
      #if os(macOS)
        let watcher = Task { @MainActor [weak self] in
          var found = self?.context.displayView?.window
          while found == nil {
            guard !Task.isCancelled else { return }
            found = self?.context.displayView?.window ?? NSApp.windows.first { $0.standardWindowButton(.zoomButton) != nil }
            if found == nil { try? await Task.sleep(for: .milliseconds(30)) }
          }
          guard let window = found else { return }
          window.titleVisibility = .hidden
          // Exact puts up a toolbar with a Back button when a page opens and takes it down again after. The page has its own
          // way back (the crumbs), and the window's buttons would jump, so the empty one goes straight back.
          let bar = NSToolbar(identifier: "notient")
          window.toolbar = bar
          window.toolbarStyle = .unified
          window.titlebarSeparatorStyle = .none
          Self.toolbarWatch = window.observe(\.toolbar) { window, _ in
            MainActor.assumeIsolated {
              if window.toolbar !== bar { window.toolbar = bar }
              if window.toolbarStyle != .unified { window.toolbarStyle = .unified }
            }
          }
          let report: @MainActor @Sendable () -> Void = {
            let zoom = window.standardWindowButton(.zoomButton)
            let full = window.styleMask.contains(.fullScreen)
            let edge = zoom.map { $0.convert($0.bounds, to: nil).maxX } ?? 0
            continuation.yield(Titlebar(left: full ? 0 : Double(edge) + 4))
          }
          report()
          try? await Task.sleep(for: .milliseconds(300))
          report()
          for name in [NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification] {
            Task { @MainActor in
              for await _ in NotificationCenter.default.notifications(named: name, object: window).map({ _ in () }) {
                report()
              }
            }
          }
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
