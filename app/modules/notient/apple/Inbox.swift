/// Component: what was shared to Notient from another app, until the server has it (iPhone and iPad)
/// Documentation: documentation/frontend/sharing.md
///
/// Compiled into the app and into the share sheet (scripts/ios-share), which are two processes. They meet in a folder of
/// their app group: one folder for each share, made elsewhere and then moved in whole. Both may send the same share at a time;
/// every step can be done twice without harm, because its ids are chosen before the first try. No file locks: the system
/// ends an app that goes to sleep holding one.
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct SharedFile: Codable, Sendable {
  var id = UUID().uuidString.lowercased()
  var name: String
  var image: Bool
  /// Where the server put it; empty until it has.
  var url = ""
}

/// `kind`: "note", "task" (in the list `target`) or "add" (to the end of the note `target`).
struct SharedItem: Codable, Sendable {
  var id = UUID().uuidString.lowercased()
  var server: String
  var email: String
  var made = Date().timeIntervalSince1970 * 1000
  var kind: String
  var target = ""
  var title: String
  var text: String
  var link = ""
  var files: [SharedFile] = []
  /// The last step was sent, and no answer to it is known.
  var out = false
  var tries = 0
  /// Why the server will not have it; empty while it waits.
  var error = ""
}

struct SharePlaces: Codable, Sendable {
  struct Row: Codable, Hashable, Identifiable, Sendable { var id: String, name: String }
  var server = ""
  var email = ""
  var notes: [Row] = []
  var lists: [Row] = []
}

enum Inbox {
  /// The app's own id, in the share sheet and the widgets too.
  private static let app: String = {
    let id = Bundle.main.bundleIdentifier ?? ""
    guard Bundle.main.bundleURL.pathExtension == "appex", let dot = id.lastIndex(of: ".") else { return id }
    return String(id[..<dot])
  }()
  private static let group = "group.\(app).share"

  /// nil on the Mac, and in an app signed without the group: then nothing can be shared to it.
  static let folder: URL? = {
    #if os(iOS)
      guard let base = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
      let folder = base.appendingPathComponent("inbox", isDirectory: true)
      try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      return folder
    #else
      return nil
    #endif
  }()

  // MARK: what the app tells the sheet

  private static func loginItem() -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: app + ".share", kSecAttrAccount as String: "login", kSecAttrAccessGroup as String: group]
  }

  /// The login, where the sheet can read it; none takes it away, with what the sheet offers.
  static func keep(login: [String: String]) {
    guard let folder else { return }
    guard let token = login["token"], !token.isEmpty, let json = try? JSONEncoder().encode(login) else {
      SecItemDelete(loginItem() as CFDictionary)
      try? FileManager.default.removeItem(at: folder.appendingPathComponent("places.json"))
      return
    }
    let data = [kSecValueData as String: json]
    guard SecItemUpdate(loginItem() as CFDictionary, data as CFDictionary) == errSecItemNotFound else { return }
    var fresh = loginItem()
    fresh[kSecValueData as String] = json
    fresh[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    SecItemAdd(fresh as CFDictionary, nil)
  }

  static func login() -> [String: String] {
    var query = loginItem()
    query[kSecReturnData as String] = true
    var found: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return [:] }
    return (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
  }

  /// Notes and lists to choose from, as app.ts last read them.
  static func keep(places json: String) -> Bool {
    guard let folder, (try? JSONDecoder().decode(SharePlaces.self, from: Data(json.utf8))) != nil else { return false }
    return (try? Data(json.utf8).write(to: folder.appendingPathComponent("places.json"), options: .atomic)) != nil
  }

  static func places() -> SharePlaces? {
    guard let folder, let data = try? Data(contentsOf: folder.appendingPathComponent("places.json")) else { return nil }
    return try? JSONDecoder().decode(SharePlaces.self, from: data)
  }

  // MARK: shares

  private static func home(_ id: String) -> URL? { folder?.appendingPathComponent(id, isDirectory: true) }

  /// `files`: where each of the item's files is now, in the same order; they are moved in.
  static func add(_ item: SharedItem, files: [URL]) throws {
    guard let folder, let home = home(item.id) else { throw CocoaError(.fileNoSuchFile) }
    let making = folder.appendingPathComponent("new-" + item.id, isDirectory: true)
    try FileManager.default.createDirectory(at: making, withIntermediateDirectories: true)
    do {
      for (file, from) in zip(item.files, files) { try FileManager.default.moveItem(at: from, to: making.appendingPathComponent(file.id)) }
      try JSONEncoder().encode(item).write(to: making.appendingPathComponent("item.json"))
      try FileManager.default.moveItem(at: making, to: home)
    } catch {
      try? FileManager.default.removeItem(at: making)
      throw error
    }
  }

  static func item(_ id: String) -> SharedItem? {
    guard let home = home(id), let data = try? Data(contentsOf: home.appendingPathComponent("item.json")) else { return nil }
    return try? JSONDecoder().decode(SharedItem.self, from: data)
  }

  /// Only over a share that is still there: the other process may have sent it, and it must not come back.
  @discardableResult private static func write(_ item: SharedItem) -> Bool {
    guard let home = home(item.id), let data = try? JSONEncoder().encode(item) else { return false }
    return (try? data.write(to: home.appendingPathComponent("item.json"), options: .atomic)) != nil
  }

  static func drop(_ id: String) {
    guard UUID(uuidString: id) != nil, let home = home(id) else { return }
    try? FileManager.default.removeItem(at: home)
  }

  /// This person's shares, oldest first. Another account's stay where they are until it signs in again.
  static func items(server: String, email: String) -> [SharedItem] {
    guard let folder, let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return [] }
    return names.filter { UUID(uuidString: $0) != nil }.compactMap(item).filter { $0.server == server && $0.email == email }.sorted { $0.made < $1.made }
  }

  static func again(_ id: String) {
    guard UUID(uuidString: id) != nil, var item = Inbox.item(id) else { return }
    item.error = ""
    item.tries = 0
    write(item)
  }

  // MARK: sending

  enum Outcome: Equatable { case sent, waits, refused(String) }

  private static let http: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 20
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.httpCookieStorage = nil
    return URLSession(configuration: config, delegate: SameHostRedirects(), delegateQueue: nil)
  }()

  private struct Answer {
    var status = 0
    var body: [String: Any] = [:]
    var good: Bool { (200..<300).contains(status) }
    /// No answer of Notient's own: nothing there, a proxy whose server is away, or the page of a Wi-Fi that wants a login.
    var away: Bool { status == 0 || status == 401 || status == 429 || ((502...504).contains(status) && body["error"] == nil) || (good && body.isEmpty) }
  }

  /// Sends one share, step by step, and keeps how far it got.
  static func send(_ id: String, login: [String: String]) async -> Outcome {
    guard var item = Inbox.item(id) else { return .sent }
    if !item.error.isEmpty { return .refused(item.error) }
    guard login["server"] == item.server, let token = login["token"], !token.isEmpty else { return .waits }

    func ask(_ method: String, _ path: String, json: [String: Any]? = nil, file: URL? = nil) async -> Answer {
      guard let url = URL(string: item.server + path) else { return Answer() }
      var request = URLRequest(url: url)
      request.httpMethod = method
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
      request.setValue(file == nil ? "application/json" : "application/octet-stream", forHTTPHeaderField: "Content-Type")
      if let json { request.httpBody = try? JSONSerialization.data(withJSONObject: json) }
      let got = file == nil ? try? await http.data(for: request) : try? await http.upload(for: request, fromFile: file!)
      guard let (data, response) = got else { return Answer() }
      return Answer(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:])
    }
    /// What becomes of the share after an answer that was not a good one.
    func failed(_ answer: Answer, _ words: String? = nil) -> Outcome {
      if answer.away { return .waits }
      item.tries += 1
      if answer.status < 500 || item.tries >= 5 {
        item.error = words ?? (answer.body["message"] as? String).flatMap { answer.status < 500 && !$0.isEmpty && $0.count < 120 ? $0 : nil } ?? "The server had a problem."
      }
      write(item)
      return item.error.isEmpty ? .waits : .refused(item.error)
    }

    for i in item.files.indices where item.files[i].url.isEmpty {
      guard let place = home(item.id)?.appendingPathComponent(item.files[i].id) else { return .waits }
      guard FileManager.default.fileExists(atPath: place.path) else {
        if Inbox.item(id) == nil { return .sent }
        return failed(Answer(status: 400), "“\(item.files[i].name)” could not be read any more.")
      }
      let name = item.files[i].name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file"
      let answer = await ask("PUT", "/uploads/files/\(item.files[i].id)?name=\(name)", file: place)
      guard answer.good, let file = answer.body["file"] as? [String: Any], let url = file["url"] as? String else {
        let words = [404: "Update your Notient server: this version takes no shared files.", 413: "“\(item.files[i].name)” is larger than 25 MB."][answer.status]
        return failed(answer, words)
      }
      item.files[i].url = url
      item.files[i].image = file["image"] as? Bool ?? false
      write(item)
      try? FileManager.default.removeItem(at: place)
    }

    let shown = item.files.map { file in
      let name = file.name.replacing(/[\[\]\\\r\n]/, with: " ")
      return "\(file.image ? "!" : "")[\(name)](\(file.url))"
    }
    let text = ([item.text] + shown).filter { !$0.isEmpty }.joined(separator: "\n\n")

    if item.kind == "add" {
      var gone = false
      // The app and the sheet may both be here: what the other did by now counts.
      guard let latest = Inbox.item(item.id) else { return .sent }
      item.out = latest.out
      for _ in 0..<4 where !gone {
        let there = await ask("GET", "/notes/\(item.target)")
        if there.status == 404 || there.status == 403 { gone = true; continue }
        guard there.good, let note = there.body["note"] as? [String: Any], let old = note["bodyMarkdown"] as? String else { return failed(there) }
        if item.out && old.contains(text) {
          drop(item.id)
          return .sent
        }
        let body = old.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? text : old.replacing(/\s+$/, with: "") + "\n\n" + text
        item.out = true
        guard write(item) else { return Inbox.item(item.id) == nil ? .sent : .waits }
        let answer = await ask("PATCH", "/notes/\(item.target)", json: ["bodyMarkdown": body, "baseMarkdown": [old]])
        if answer.good && !answer.away {
          drop(item.id)
          return .sent
        }
        // It changed in the meantime: read it again.
        if answer.status == 409 { continue }
        if answer.status == 404 || answer.status == 403 { gone = true; continue }
        return failed(answer)
      }
      if !gone { return .waits }
      // The note is gone, or not to be changed: what was shared becomes a note of its own.
      item.kind = "note"
      item.out = false
      write(item)
    }

    var body: [String: Any] = ["id": item.id, "title": item.title]
    if item.kind == "task" {
      body["listId"] = item.target
      if !text.isEmpty { body["notes"] = text }
      if !item.link.isEmpty && item.link.count <= 2000 { body["url"] = item.link }
    } else {
      body["bodyMarkdown"] = text
    }
    let answer = await ask("POST", item.kind == "task" ? "/tasks" : "/notes", json: body)
    guard answer.good && !answer.away else { return failed(answer, answer.status == 404 ? "The list is gone, or not shared with you any more." : nil) }
    drop(item.id)
    return .sent
  }

  // MARK: pictures

  /// Whether the server shows this picture as it is. An iPhone's HEIC is made a JPEG, no larger than 4096 across: the sheet has little
  /// memory, and the full picture may not fit in it.
  static func webImage(_ file: URL) -> (url: URL, ext: String)? {
    guard let source = CGImageSourceCreateWithURL(file as CFURL, nil), let name = CGImageSourceGetType(source) as String?, let type = UTType(name) else { return nil }
    if [.png, .jpeg, .webP, .gif].contains(type) { return (file, type.preferredFilenameExtension ?? "jpg") }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 4096, kCGImageSourceShouldCacheImmediately: false,
    ]
    let made = file.deletingLastPathComponent().appendingPathComponent(UUID().uuidString + ".jpg")
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
      let out = CGImageDestinationCreateWithURL(made as CFURL, UTType.jpeg.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(out, image, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
    return CGImageDestinationFinalize(out) ? (made, "jpg") : nil
  }
}

/// A redirect to another host or to plain http would carry the token along, so it is not followed.
final class SameHostRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? {
    let old = task.originalRequest?.url
    let new = request.url
    return old?.host == new?.host && old?.port == new?.port && old?.scheme == new?.scheme ? request : nil
  }
}
