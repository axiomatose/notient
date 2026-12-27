/// Component: the Today widget for the home screen and the lock screen of an iPhone or iPad
/// Documentation: documentation/frontend/widgets.md
///
/// A program of its own beside the app (build-ios.mjs builds it with apple/Inbox.swift and apple/Today.swift).
import AppIntents
import SwiftUI
import WidgetKit

/// Runs in the widget's own process; the system asks for a new timeline when it is done.
struct FinishTask: AppIntent {
  static let title: LocalizedStringResource = "Check Off Task"
  static let isDiscoverable = false

  @Parameter(title: "Task") var task: String

  init() {}
  init(_ task: String) { self.task = task }

  func perform() async throws -> some IntentResult {
    await Today.finish(task)
    return .result()
  }
}

struct Moment: TimelineEntry {
  enum State { case tasks, signedOut, away }

  var date: Date
  var state = State.tasks
  var tasks: [DueTask] = []
  var tomorrow = 0
}

struct Days: TimelineProvider {
  static let sample: [DueTask] = [("Water the plants", "#34C759"), ("Call the dentist", "#007AFF"), ("Send the invoice", "#FF9500"), ("Book a table", "#AF52DE")].enumerated().map { i, row in
    DueTask(id: "sample-\(i)", title: row.0, dueAt: Today.after(0).timeIntervalSince1970 * 1000, dueHasTime: false, listName: "Home", listColor: row.1)
  }

  func placeholder(in context: Context) -> Moment { Moment(date: .now, tasks: Self.sample) }

  func getSnapshot(in context: Context, completion: @escaping (Moment) -> Void) {
    let kept = Today.kept().map { Today.on(.now, of: $0) } ?? []
    completion(Moment(date: .now, tasks: context.isPreview && kept.isEmpty ? Self.sample : kept))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<Moment>) -> Void) {
    Task {
      let answer = await Today.load()
      var tasks: [DueTask]?
      if case .tasks(let got) = answer { tasks = got } else if case .away = answer { tasks = Today.kept() }
      guard let tasks else {
        var state = Moment.State.away
        if case .signedOut = answer { state = .signedOut }
        return completion(Timeline(entries: [Moment(date: .now, state: state)], policy: .after(.now + (state == .away ? 300 : 3600))))
      }
      let (now, midnight) = (Date.now, Today.after(1))
      // Once more when a time passes, for its colour, and at midnight.
      let times = Set(tasks.compactMap(\.clock).filter { $0 > now && $0 < midnight }).sorted().prefix(12)
      let entries = ([now] + times + [midnight]).map { at in
        let shown = Today.on(at, of: tasks)
        let next = Set(Today.on(Today.after(1, at), of: tasks)).subtracting(shown).count
        return Moment(date: at, tasks: shown, tomorrow: at == midnight ? 0 : next)
      }
      completion(Timeline(entries: entries, policy: .after(now + 1800)))
    }
  }
}

private let scheme = Bundle.main.object(forInfoDictionaryKey: "NotientScheme") as? String ?? "exact3"
private func page(_ path: String) -> URL { URL(string: "\(scheme)://\(path)") ?? URL(string: "\(scheme):///")! }

private extension Color {
  /// "#RRGGBB", as lists keep it; anything else is the app's blue.
  init(list: String?) {
    guard let list, list.count == 7, list.hasPrefix("#"), let n = Int(list.dropFirst(), radix: 16) else { self = .blue; return }
    self.init(red: Double(n >> 16) / 255, green: Double((n >> 8) & 255) / 255, blue: Double(n & 255) / 255)
  }
}

private struct Circle22: ToggleStyle {
  let color: Color
  func makeBody(configuration: Configuration) -> some View {
    Image(systemName: configuration.isOn ? "checkmark.circle.fill" : "circle").font(.system(size: 19)).foregroundStyle(color).widgetAccentable()
      .frame(width: 26, height: 30).contentShape(Rectangle())
  }
}

private struct TaskRow: View {
  let task: DueTask
  let date: Date
  let small: Bool

  private var late: Bool { (task.clock ?? task.due.map { Today.after(1, $0) } ?? .distantFuture) <= date }
  private var day: Bool { task.due.map { $0 < Today.after(0, date) } ?? false }

  @ViewBuilder private var when: some View {
    Group {
      if day, let due = task.due { Text(due, format: .dateTime.month(.abbreviated).day()) } else if let clock = task.clock, Calendar.current.isDate(clock, inSameDayAs: date) { Text(clock, style: .time) }
    }.font(.caption2).foregroundStyle(late ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary)).lineLimit(1).fixedSize()
  }

  var body: some View {
    HStack(spacing: 6) {
      Toggle(isOn: false, intent: FinishTask(task.id)) { Text("Check off \(task.title)") }.toggleStyle(Circle22(color: Color(list: task.listColor)))
      Link(destination: page(task.page)) {
        HStack(spacing: 6) {
          Text(task.title).font(small ? .caption : .subheadline).foregroundStyle(.primary).lineLimit(1).privacySensitive()
          Spacer(minLength: 0)
          if !small { when }
        }.frame(maxHeight: .infinity).contentShape(Rectangle())
      }
    }.frame(height: 30)
  }
}

private struct Words: View {
  let moment: Moment
  var body: some View {
    VStack(spacing: 4) {
      switch moment.state {
      case .signedOut: Text("Open Notient to sign in")
      case .away: Text("No connection yet")
      case .tasks:
        Text("Nothing due today").foregroundStyle(.primary)
        if moment.tomorrow > 0 { Text("Tomorrow: \(moment.tomorrow)") }
      }
    }.font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

private struct Home: View {
  @Environment(\.widgetFamily) private var family
  let moment: Moment

  private var rows: Int { family == .systemSmall || family == .systemMedium ? 3 : 9 }
  private var columns: Int { family == .systemExtraLarge ? 2 : 1 }

  var body: some View {
    let shown = Array(moment.tasks.prefix(rows * columns))
    let more = moment.tasks.count - shown.count
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 6) {
        // A link of its own: a tap beside one goes to the nearest, which would be the first task.
        Link(destination: page("/due")) {
          HStack(spacing: 6) {
            Text("Today").foregroundStyle(.primary)
            if moment.state == .tasks && !moment.tasks.isEmpty { Text("\(moment.tasks.count)").foregroundStyle(.secondary).contentTransition(.numericText()) }
            Spacer(minLength: 0)
          }.font(.headline).frame(height: 26).contentShape(Rectangle())
        }
        if family != .systemSmall && moment.state != .signedOut {
          Link(destination: page("/new-task")) { Image(systemName: "plus.circle.fill").font(.title2).symbolRenderingMode(.hierarchical).foregroundStyle(.blue).widgetAccentable() }.accessibilityLabel("New task")
        }
      }
      if shown.isEmpty { Words(moment: moment) } else {
        HStack(alignment: .top, spacing: 20) {
          ForEach(0..<columns, id: \.self) { column in
            VStack(alignment: .leading, spacing: 0) { ForEach(shown.dropFirst(column * rows).prefix(rows)) { TaskRow(task: $0, date: moment.date, small: family == .systemSmall) } }.frame(maxWidth: .infinity, alignment: .topLeading)
          }
        }
        Spacer(minLength: 0)
        if more > 0 && rows > 3 { Text("\(more) more").font(.caption).foregroundStyle(.secondary) }
      }
    }.widgetURL(page("/due")).containerBackground(.background, for: .widget)
  }
}

private struct Lock: View {
  @Environment(\.widgetFamily) private var family
  let moment: Moment
  private var count: Int { moment.tasks.count }

  var body: some View {
    Group {
      switch family {
      case .accessoryInline:
        if moment.state == .tasks { Label(count == 0 ? "Nothing due" : "\(count) due today", systemImage: "checklist") } else { Label("Notient", systemImage: "checklist") }
      case .accessoryCircular:
        ZStack {
          AccessoryWidgetBackground()
          VStack(spacing: 0) {
            Image(systemName: "checklist").font(.caption)
            Text(moment.state == .tasks ? "\(count)" : "–").font(.title3.bold()).minimumScaleFactor(0.6)
          }
        }.accessibilityElement(children: .ignore).accessibilityLabel(moment.state == .tasks ? "\(count) tasks due today" : "Notient")
      default:
        VStack(alignment: .leading, spacing: 1) {
          Text(count == 0 ? "Today" : "Today · \(count)").font(.headline).widgetAccentable()
          if moment.state != .tasks { Text(moment.state == .signedOut ? "Open Notient to sign in" : "No connection yet") } else if count == 0 { Text("Nothing due") } else { ForEach(moment.tasks.prefix(2)) { Text($0.title).lineLimit(1).privacySensitive() } }
        }.font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
      }
    }.widgetURL(page("/due")).containerBackground(.clear, for: .widget)
  }
}

private struct Face: View {
  @Environment(\.widgetFamily) private var family
  let moment: Moment
  var body: some View {
    switch family {
    case .accessoryInline, .accessoryCircular, .accessoryRectangular: Lock(moment: moment)
    default: Home(moment: moment)
    }
  }
}

struct TodayWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "today", provider: Days()) { Face(moment: $0) }
      .configurationDisplayName("Today")
      .description("Tasks that are overdue or due today.")
      .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .systemExtraLarge, .accessoryInline, .accessoryCircular, .accessoryRectangular])
  }
}

@main struct NotientWidgets: WidgetBundle {
  var body: some Widget { TodayWidget() }
}
