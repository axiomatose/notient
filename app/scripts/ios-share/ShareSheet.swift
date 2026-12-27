/// Component: the sheet that opens when something is shared to Notient on an iPhone or iPad
/// Documentation: documentation/frontend/sharing.md
///
/// A program of its own beside the app (build-ios.mjs builds it with apple/Inbox.swift). What is saved goes into the inbox
/// first; then the sheet tries to send it, and the app sends what is left.
import SwiftUI
import UIKit
import UniformTypeIdentifiers

@objc(ShareView) final class ShareView: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    let given = Given(context: extensionContext)
    let page = UIHostingController(rootView: ShareSheet(given: given) { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) })
    addChild(page)
    page.view.frame = view.bounds
    page.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(page.view)
    page.didMove(toParent: self)
    Task { await given.read() }
  }
}

/// What the other app handed over.
@MainActor
final class Given: ObservableObject {
  struct File: Identifiable {
    let id = UUID()
    let url: URL
    let name: String
    let picture: UIImage?
    let image: Bool
  }

  @Published var ready = false
  @Published var title = ""
  @Published var link = ""
  @Published var text = ""
  @Published var files: [File] = []
  @Published var missed = 0
  private var linkTitle = ""
  private let items: [NSExtensionItem]
  private let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)

  init(context: NSExtensionContext?) { items = context?.inputItems as? [NSExtensionItem] ?? [] }

  var empty: Bool { link.isEmpty && text.isEmpty && files.isEmpty }

  func read() async {
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    for item in items {
      let words = (item.attributedTitle?.string ?? item.attributedContentText?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if !words.isEmpty && linkTitle.isEmpty { linkTitle = words }
      for thing in item.attachments ?? [] { await take(thing) }
    }
    // Words that came along with a picture, or are all there is.
    if link.isEmpty && text.isEmpty { text = linkTitle }
    // Some apps hand over a page as text, its address last.
    if link.isEmpty, let last = text.split(whereSeparator: \.isWhitespace).last.map(String.init), web(last) {
      link = last
      text = String(text.dropLast(last.count)).trimmingCharacters(in: .whitespacesAndNewlines)
      if linkTitle.isEmpty || linkTitle.contains(last) { linkTitle = text.count <= 200 && !text.contains("\n") ? text : "" }
    }
    if web(linkTitle) { linkTitle = "" }
    if text == linkTitle && !link.isEmpty { text = "" }
    let line = text.split(separator: "\n").first.map { String($0).trimmingCharacters(in: .whitespaces) } ?? ""
    if !link.isEmpty { title = linkTitle.isEmpty ? (URL(string: link)?.host ?? link) : linkTitle }
    else if !line.isEmpty { title = line }
    else if files.count == 1 && !files[0].image { title = (files[0].name as NSString).deletingPathExtension }
    else if !files.isEmpty { title = files.allSatisfy(\.image) ? (files.count == 1 ? "Picture" : "\(files.count) pictures") : "\(files.count) files" }
    title = String((title.split(separator: "\n").first ?? "").prefix(200))
    ready = true
  }

  private func web(_ s: String) -> Bool {
    guard let url = URL(string: s), url.scheme == "https" || url.scheme == "http" else { return false }
    return url.host != nil
  }

  private func take(_ thing: NSItemProvider) async {
    func has(_ type: UTType) -> Bool { thing.hasItemConformingToTypeIdentifier(type.identifier) }
    if has(.image) {
      if await !keep(thing, .image) { missed += 1 }
    } else if has(.fileURL) {
      if await !keep(thing, .data) { missed += 1 }
    } else if has(.url) {
      let url = await withCheckedContinuation { done in _ = thing.loadObject(ofClass: URL.self) { url, _ in done.resume(returning: url) } }
      if let url, web(url.absoluteString) { if link.isEmpty { link = url.absoluteString } else { text += (text.isEmpty ? "" : "\n") + url.absoluteString } }
    } else if has(.plainText) {
      let words = await withCheckedContinuation { done in _ = thing.loadObject(ofClass: String.self) { words, _ in done.resume(returning: words) } }
      if let words = words?.trimmingCharacters(in: .whitespacesAndNewlines), !words.isEmpty { text += (text.isEmpty ? "" : "\n\n") + words }
    } else if has(.data) {
      if await !keep(thing, .data) { missed += 1 }
    }
  }

  /// The system takes its copy back once this is answered, so ours is made there.
  private func keep(_ thing: NSItemProvider, _ type: UTType) async -> Bool {
    let folder = folder
    let copy: URL? = await withCheckedContinuation { done in
      thing.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
        guard let url else { return done.resume(returning: nil) }
        let ours = folder.appendingPathComponent(UUID().uuidString + "-" + url.lastPathComponent)
        done.resume(returning: (try? FileManager.default.copyItem(at: url, to: ours)) == nil ? nil : ours)
      }
    }
    guard let copy else { return false }
    var name = thing.suggestedName ?? String(copy.lastPathComponent.dropFirst(37))
    let end = copy.pathExtension
    if !end.isEmpty && (name as NSString).pathExtension.lowercased() != end.lowercased() { name += "." + end }
    if type == .image {
      let made = await Task.detached { () -> (URL, String, UIImage?)? in
        guard let web = Inbox.webImage(copy) else { return nil }
        return (web.url, web.ext, Self.small(web.url))
      }.value
      if let (url, ext, picture) = made {
        files.append(File(url: url, name: (name as NSString).deletingPathExtension + "." + ext, picture: picture, image: true))
        return true
      }
    }
    files.append(File(url: copy, name: name, picture: nil, image: false))
    return true
  }

  nonisolated private static func small(_ file: URL) -> UIImage? {
    let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 160]
    guard let source = CGImageSourceCreateWithURL(file as CFURL, nil), let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    return UIImage(cgImage: image)
  }

  /// The share as the inbox keeps it. A task has a field of its own for its link.
  func item(kind: String, target: String, server: String, email: String) -> SharedItem {
    let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let words = (linkTitle.isEmpty ? link : linkTitle).replacing(/[\[\]\\\r\n]/, with: " ")
    let shown = link.isEmpty || kind == "task" ? "" : "[\(words)](\(link.replacingOccurrences(of: "(", with: "%28").replacingOccurrences(of: ")", with: "%29")))"
    // A note that is one line long is its title.
    let body = kind != "add" && text == name ? "" : text
    return SharedItem(
      server: server, email: email, kind: kind, target: target, title: name.isEmpty ? "Untitled" : name,
      text: [shown, body].filter { !$0.isEmpty }.joined(separator: "\n\n"), link: link, files: files.map { SharedFile(name: $0.name, image: $0.image) })
  }

  func clear() { try? FileManager.default.removeItem(at: folder) }
}

struct ShareSheet: View {
  @ObservedObject var given: Given
  let close: () -> Void

  private enum Stage: Equatable { case asking, saving, sent, waits, failed(String) }
  @State private var stage = Stage.asking
  @State private var kind = "note"
  @State private var list = ""
  @State private var note: SharePlaces.Row?
  private let login = Inbox.login()
  private let places = Inbox.places()
  private let pink = Color(red: 1, green: 45 / 255, blue: 122 / 255)

  private var trouble: String? {
    if Inbox.folder == nil { return "Sharing does not work in this copy of Notient. Install it from TestFlight." }
    if login["token"] == nil || places == nil { return "Open Notient and sign in first. Then share this again." }
    if given.ready && given.empty { return "Notient can’t read what was shared." }
    return nil
  }
  private var able: Bool { given.ready && !given.empty && (kind == "add" ? note != nil : !given.title.trimmingCharacters(in: .whitespaces).isEmpty) && (kind != "task" || !list.isEmpty) }

  var body: some View {
    NavigationStack {
      Group {
        if let trouble {
          said("exclamationmark.circle", trouble)
        } else {
          switch stage {
          case .asking: form
          case .saving: VStack(spacing: 12) { ProgressView(); Text("Saving…").foregroundStyle(.secondary) }
          case .sent: said("checkmark.circle", "Saved")
          case .waits: said("clock", "Saved on this device. It is sent when you open Notient with a connection.")
          case .failed(let why): said("exclamationmark.circle", why)
          }
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .navigationTitle("Notient")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if trouble == nil && stage == .asking {
          ToolbarItem(placement: .cancellationAction) { Button("Cancel") { end() } }
          ToolbarItem(placement: .confirmationAction) { Button("Save") { Task { await save() } }.disabled(!able).accessibilityIdentifier("share-save") }
        } else if stage != .saving {
          ToolbarItem(placement: .confirmationAction) { Button("Done") { end() }.accessibilityIdentifier("share-done") }
        }
      }
    }
    .tint(pink)
    .onAppear { list = places?.lists.first?.id ?? "" }
    .interactiveDismissDisabled(stage == .saving)
  }

  private func said(_ symbol: String, _ words: String) -> some View {
    VStack(spacing: 14) {
      Image(systemName: symbol).font(.system(size: 44)).foregroundStyle(pink).accessibilityHidden(true)
      Text(words).multilineTextAlignment(.center).accessibilityIdentifier("share-said")
    }
    .padding(32)
  }

  private var form: some View {
    Form {
      Section {
        Picker("Save as", selection: $kind) {
          Text("New Note").tag("note")
          if !(places?.lists ?? []).isEmpty { Text("New Task").tag("task") }
          if !(places?.notes ?? []).isEmpty { Text("Add to Note").tag("add") }
        }
        .pickerStyle(.segmented)
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets())
      }
      Section {
        if kind == "add" {
          NavigationLink {
            NoteChoice(rows: places?.notes ?? [], chosen: $note)
          } label: {
            LabeledContent("Note", value: note?.name ?? "Choose")
          }
          .accessibilityIdentifier("share-note")
        } else {
          TextField("Title", text: $given.title, axis: .vertical).lineLimit(1...3).accessibilityIdentifier("share-title")
        }
        if kind == "task" {
          Picker("List", selection: $list) { ForEach(places?.lists ?? []) { Text($0.name).tag($0.id) } }.accessibilityIdentifier("share-list")
        }
      }
      Section {
        if !given.ready { ProgressView().frame(maxWidth: .infinity) }
        if !given.link.isEmpty { Label { Text(given.link).lineLimit(2) } icon: { Image(systemName: "link") } }
        if !given.text.isEmpty { Text(given.text).lineLimit(6) }
        ForEach(given.files) { file in
          HStack(spacing: 12) {
            if let picture = file.picture {
              Image(uiImage: picture).resizable().scaledToFill().frame(width: 44, height: 44).clipShape(RoundedRectangle(cornerRadius: 8)).accessibilityHidden(true)
            } else {
              Image(systemName: "doc").frame(width: 44, height: 44).foregroundStyle(pink).accessibilityHidden(true)
            }
            Text(file.name).lineLimit(1).truncationMode(.middle)
          }
        }
      } footer: {
        if given.missed > 0 { Text(given.missed == 1 ? "One file could not be read." : "\(given.missed) files could not be read.") }
      }
      .font(.subheadline)
    }
  }

  private func save() async {
    stage = .saving
    let item = given.item(kind: kind, target: kind == "task" ? list : kind == "add" ? note?.id ?? "" : "", server: login["server"] ?? "", email: places?.email ?? "")
    do { try Inbox.add(item, files: given.files.map(\.url)) } catch {
      stage = .failed("It could not be saved. Is there room left on this device?")
      return
    }
    // The app takes over what is not sent by then.
    let outcome = await withTaskGroup(of: Inbox.Outcome.self) { group in
      group.addTask { await Inbox.send(item.id, login: login) }
      group.addTask { try? await Task.sleep(for: .seconds(25)); return .waits }
      let first = await group.next() ?? .waits
      group.cancelAll()
      return first
    }
    switch outcome {
    case .sent:
      stage = .sent
      try? await Task.sleep(for: .milliseconds(700))
      end()
    case .waits: stage = .waits
    case .refused(let why): stage = .failed("\(why)\n\nIt is kept in Notient, under Settings ▸ Server, where you can try again.")
    }
  }

  private func end() {
    given.clear()
    close()
  }
}

struct NoteChoice: View {
  let rows: [SharePlaces.Row]
  @Binding var chosen: SharePlaces.Row?
  @State private var words = ""
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    List(words.isEmpty ? rows : rows.filter { $0.name.localizedCaseInsensitiveContains(words) }) { row in
      Button {
        chosen = row
        dismiss()
      } label: {
        HStack {
          Text(row.name).foregroundStyle(.primary)
          Spacer()
          if row == chosen { Image(systemName: "checkmark").foregroundStyle(.tint) }
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
    }
    .searchable(text: $words, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search notes")
    .navigationTitle("Add to Note")
  }
}
