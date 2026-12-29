/// Component: what the widget shows on an iPhone or iPad (today's tasks or one list's), and ticking a task off there
/// Documentation: documentation/frontend/widgets.md
///
/// Compiled into the app and into the widgets (scripts/ios-widgets), which are two processes. The widget asks the server by
/// itself, with the login the app keeps for the share sheet (Inbox.swift), and falls back on the last answer either of them got.
import CryptoKit
import Foundation
#if os(iOS)
  import WidgetKit
#endif

/// A task as `GET /tasks/due` tells it; only what the widget needs.
struct DueTask: Codable, Hashable, Identifiable, Sendable {
  var id: String
  var title: String
  var startAt: Double?
  var dueAt: Double?
  var dueHasTime: Bool?
  var listId: String?
  var listName: String?
  var listColor: String?
  var parentId: String?
  var doneSectionId: String?

  var due: Date? { dueAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
  var start: Date? { startAt.map { Date(timeIntervalSince1970: $0 / 1000) } }
  /// Its page in the app; a subtask is on its parent's.
  var page: String { "/task-in/\(listId ?? "")/\(parentId ?? id)" }
  /// Its time of day, when it has one.
  var clock: Date? { dueHasTime == false ? nil : due }
}

enum Today {
  struct Kept: Codable, Sendable {
    /// Whose tasks they are: another login never sees them.
    var owner: String
    var at: Date
    var tasks: [DueTask]
  }

  enum Answer: Sendable { case tasks([DueTask]), signedOut, away }

  private struct Body: Codable { var tasks: [DueTask] }

  /// `list`: "" is today's tasks, across every list.
  private static func name(_ list: String) -> String { list.isEmpty ? "today.json" : "list-\(list.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }).json" }

  private static func file(_ list: String) -> URL? { Inbox.folder?.appendingPathComponent(name(list)) }

  /// Every answer kept: today's, and one for each list a widget showed.
  private static func files() -> [URL] {
    guard let folder = Inbox.folder, let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return [] }
    return names.filter { $0 == name("") || $0.hasPrefix("list-") && $0.hasSuffix(".json") }.map(folder.appendingPathComponent)
  }

  private static func owner(_ login: [String: String]) -> String? {
    guard let server = login["server"], let token = login["token"], !token.isEmpty else { return nil }
    return SHA256.hash(data: Data("\(server) \(token)".utf8)).map { String(format: "%02x", $0) }.joined()
  }

  // MARK: which tasks

  /// The app's own rule (loadDue in sources.ts): overdue ones, then what is due or starts on that day.
  static func on(_ day: Date, of tasks: [DueTask]) -> [DueTask] {
    let from = Calendar.current.startOfDay(for: day)
    let late = tasks.filter { ($0.due ?? .distantFuture) < from }
    let now = tasks.filter { task in
      guard task.due.map({ $0 >= from }) ?? true else { return false }
      return [task.due, task.start].contains { $0.map { Calendar.current.isDate($0, inSameDayAs: day) } ?? false }
    }
    return late + now
  }

  static func after(_ days: Int, _ day: Date = .now) -> Date {
    Calendar.current.date(byAdding: .day, value: days, to: Calendar.current.startOfDay(for: day)) ?? day.addingTimeInterval(Double(days) * 86400)
  }

  // MARK: the last answer

  static func kept(_ list: String = "") -> [DueTask]? { file(list).flatMap(read) }

  private static func read(_ file: URL) -> [DueTask]? {
    guard let owner = owner(Inbox.login()), let data = try? Data(contentsOf: file), let kept = try? JSONDecoder().decode(Kept.self, from: data), kept.owner == owner else { return nil }
    return kept.tasks
  }

  /// Whether they are others than before.
  @discardableResult private static func keep(_ tasks: [DueTask], in file: URL?, of login: [String: String]) -> Bool {
    // Whoever signed out while the answer was on its way leaves nothing behind.
    guard let file, let owner = owner(login), owner == Today.owner(Inbox.login()), read(file) != tasks else { return false }
    return (try? JSONEncoder().encode(Kept(owner: owner, at: .now, tasks: tasks)).write(to: file, options: .atomic)) != nil
  }

  // MARK: the server

  private static let http: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 10
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.httpCookieStorage = nil
    return URLSession(configuration: config, delegate: SameHostRedirects(), delegateQueue: nil)
  }()

  private static func ask(_ method: String, _ path: String, _ login: [String: String], json: [String: Any]? = nil) async -> (status: Int, data: Data) {
    guard let server = login["server"], let token = login["token"], let url = URL(string: server + path) else { return (0, Data()) }
    var request = URLRequest(url: url)
    request.httpMethod = method
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    if let json { request.httpBody = try? JSONSerialization.data(withJSONObject: json) }
    guard let (data, response) = try? await http.data(for: request) else { return (0, Data()) }
    return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
  }

  private static func plain(_ id: String) -> String { id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "" }

  static func load(_ list: String = "") async -> Answer {
    let login = Inbox.login()
    guard owner(login) != nil else { return .signedOut }
    // Tomorrow's too: the widget turns to them at midnight, with or without a connection.
    let got = await ask("GET", list.isEmpty ? "/tasks/due?before=\(Int(after(2).timeIntervalSince1970 * 1000))&starts=1" : "/tasks/find?listId=\(plain(list))", login)
    if got.status == 401 { return .signedOut }
    guard got.status == 200, let body = try? JSONDecoder().decode(Body.self, from: got.data) else { return .away }
    // A list's subtasks are on their parents' pages, as in the app.
    let tasks = list.isEmpty ? body.tasks : body.tasks.filter { $0.parentId == nil }
    keep(tasks, in: file(list), of: login)
    return .tasks(tasks)
  }

  /// The lists a widget can show; without an answer, those the app last told the share sheet.
  static func lists() async -> (all: Bool, rows: [SharePlaces.Row]) {
    struct Lists: Codable { var lists: [SharePlaces.Row] }
    let login = Inbox.login()
    guard owner(login) != nil else { return (false, []) }
    let got = await ask("GET", "/task-lists", login)
    if got.status == 200, let body = try? JSONDecoder().decode(Lists.self, from: got.data) { return (true, body.lists) }
    return (false, Inbox.places()?.lists ?? [])
  }

  /// Ticks a task off as the app does: into its list's Done section, and a repeating one only once for each date. Without an
  /// answer the task stays as it was.
  static func finish(_ id: String) async {
    let login = Inbox.login()
    guard let task = files().lazy.compactMap({ read($0)?.first { $0.id == id } }).first else { return }
    var body: [String: Any] = ["isDone": true, "utcOffset": TimeZone.current.secondsFromGMT() / 60, "doneFor": task.dueAt.map { Int($0) } as Any? ?? NSNull()]
    if task.parentId == nil, let done = task.doneSectionId { body["sectionId"] = done }
    let got = await ask("PATCH", "/tasks/\(plain(id))", login, json: body)
    guard got.status == 200 || got.status == 404 else { return }
    for file in files() { if let tasks = read(file) { keep(tasks.filter { $0.id != id }, in: file, of: login) } }
  }

  // MARK: from the app

  #if os(iOS)
    @MainActor private static var telling: Task<Void, Never>?

    /// The widget looks again. Several changes at once are one.
    @MainActor static func changed() {
      telling?.cancel()
      telling = Task {
        try? await Task.sleep(for: .milliseconds(600))
        if !Task.isCancelled { WidgetCenter.shared.reloadAllTimelines() }
      }
    }

    /// Everything the app asks the server for passes here.
    @MainActor static func heard(_ method: String, _ path: String, _ status: Double, _ body: String, login: [String: String]) {
      guard (200..<300).contains(status), ours(path) else { return }
      if method != "GET" { changed() } else if path.hasPrefix("/tasks/due?"), let got = try? JSONDecoder().decode(Body.self, from: Data(body.utf8)), keep(got.tasks, in: file(""), of: login) { changed() }
    }

    private static func ours(_ path: String) -> Bool { ["/tasks", "/task-lists", "/task-sections", "/sync"].contains { path.hasPrefix($0) } }

    @MainActor static func forget() {
      for file in files() { try? FileManager.default.removeItem(at: file) }
      changed()
    }
  #else
    @MainActor static func heard(_ method: String, _ path: String, _ status: Double, _ body: String, login: [String: String]) {}
    @MainActor static func forget() {}
  #endif
}
