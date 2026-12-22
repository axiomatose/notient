/// Component: network, Keychain and offline cache for app.ts (Exact 3)
/// Documentation: documentation/frontend/exact3-data.md
///
/// Exact 3's own `source` requests fix the server when the app is built, and app.ts has no fetch. Notient's server is the
/// person's to choose, so the app brings its own requests. The login token never leaves this file.
import ExactAppModules
import Foundation
import Security

import struct ExactModules.CallContext
import enum ExactModules.ModuleCallError

final class NotientModule: ExactModule {
  private static let service = (Bundle.main.bundleIdentifier ?? "cc.notient.app") + ".store"
  private let session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 15
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.httpCookieStorage = nil
    return URLSession(configuration: config, delegate: SameHostRedirects(), delegateQueue: nil)
  }()

  /// `status` is 0 when the server could not be reached; any answer it gave, errors included, comes back as it is.
  func request(context: CallContext, args: LocalNotient_RequestArgs) async throws -> HttpReply {
    guard let base = Self.origin(args.server), args.path.hasPrefix("/"), !args.path.hasPrefix("//"),
      let url = URL(string: base + args.path)
    else { throw ModuleCallError.invalidArgument(field: "server", detail: "not a web address or path") }
    var request = URLRequest(url: url)
    request.httpMethod = args.method
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if !args.body.isEmpty { request.httpBody = Data(args.body.utf8) }
    // Only the server that gave the token gets it back.
    if let token = Self.read("token"), !token.isEmpty, Self.read("token-server") == base {
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    }
    do {
      let (data, response) = try await session.data(for: request)
      return HttpReply(
        status: Double((response as? HTTPURLResponse)?.statusCode ?? 0),
        body: String(decoding: data, as: UTF8.self))
    } catch is CancellationError {
      throw CancellationError()
    } catch {
      return HttpReply(status: 0, body: "")
    }
  }

  func signedIn(context: CallContext, args: LocalNotient_SignedInArgs) async throws -> Bool {
    guard let base = Self.origin(args.server) else { throw ModuleCallError.invalidArgument(field: "server", detail: "not a web address or path") }
    return Self.write("token-server", base) && Self.write("token", args.token)
  }

  func signedOut(context: CallContext, args: LocalNotient_SignedOutArgs) async throws -> Bool {
    Self.write("token", "") && Self.write("token-server", "")
  }

  func keep(context: CallContext, args: LocalNotient_KeepArgs) async throws -> Bool {
    guard !args.key.hasPrefix("token") else { throw ModuleCallError.invalidArgument(field: "key", detail: "not a key the app may use") }
    return Self.write(args.key, args.value)
  }

  func kept(context: CallContext, args: LocalNotient_KeptArgs) async throws -> String {
    guard !args.key.hasPrefix("token") else { throw ModuleCallError.invalidArgument(field: "key", detail: "not a key the app may use") }
    return Self.read(args.key) ?? ""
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

  private static func read(_ key: String) -> String? {
    var query = item(key)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var found: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  private static func write(_ key: String, _ value: String) -> Bool {
    if value.isEmpty {
      let status = SecItemDelete(item(key) as CFDictionary)
      return status == errSecSuccess || status == errSecItemNotFound
    }
    let data = [kSecValueData as String: Data(value.utf8)]
    let status = SecItemUpdate(item(key) as CFDictionary, data as CFDictionary)
    guard status == errSecItemNotFound else { return status == errSecSuccess }
    var fresh = item(key).merging(data) { _, new in new }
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
