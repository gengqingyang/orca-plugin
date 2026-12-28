// Optional developer tool, never included or executed in the plugin.
// Report only 22 sRGB colors. Do not ask for Apple Events permission or
// start iTerm2. No session name, command, text, path or profile id is printed.
import AppKit
import Carbon

let bundle = "com.googlecode.iterm2"
let names = ["foreground","background","cursor","cursor text","selection","selected text"] +
    ["","bright "].flatMap { prefix in ["black","red","green","yellow","blue","magenta","cyan","white"].map { "ANSI "+prefix+$0 }}
let keys = ["foreground","background","cursor","cursorAccent","selectionBackground","selectionForeground",
            "black","red","green","yellow","blue","magenta","cyan","white",
            "brightBlack","brightRed","brightGreen","brightYellow","brightBlue","brightMagenta","brightCyan","brightWhite"]
typealias RGB = [Int]
func channels(_ c: NSColor) -> RGB {
    let rgb = c.usingColorSpace(.sRGB)!
    return [rgb.redComponent, rgb.greenComponent, rgb.blueComponent].map { Int(($0 * 255).rounded()) }
}
func activePalette() -> [RGB]? {
    guard !NSRunningApplication.runningApplications(withBundleIdentifier: bundle).isEmpty else { return nil }
    let target = NSAppleEventDescriptor(bundleIdentifier: bundle)
    guard AEDeterminePermissionToAutomateTarget(target.aeDesc, typeWildCard, typeWildCard, false) == noErr else { return nil }
    let source = """
    tell application "iTerm2"
      if (count of windows) is 0 then return {}
      tell current session of current window
        return {\(names.map{$0 + " color"}.joined(separator:", "))}
      end tell
    end tell
    """
    var error: NSDictionary?
    let reply = NSAppleScript(source: source)!.executeAndReturnError(&error)
    guard error == nil, reply.numberOfItems == names.count else { return nil }
    var out = [RGB]()
    for i in 1...names.count {
        guard let row = reply.atIndex(i), row.numberOfItems == 3 else { return nil }
        let rgb = (1...3).map { CGFloat(row.atIndex($0)!.int32Value) / 65535 }
        out.append(channels(NSColor(calibratedRed: rgb[0], green: rgb[1], blue: rgb[2], alpha: 1)))
    }
    return out
}

let prefs = UserDefaults(suiteName: bundle)!
let id = prefs.string(forKey: "Default Bookmark Guid")
let profiles = prefs.array(forKey: "New Bookmarks") as? [NSDictionary] ?? []
let profile = profiles.first { id != nil && ($0["Guid"] as? String) == id }
func storedPalette(_ suffix: String) -> [RGB]? {
    guard let p = profile else { return nil }
    let fields = ["Foreground","Background","Cursor","Cursor Text","Selection","Selected Text"] +
        (0..<16).map { "Ansi " + String($0) }
    var out = [RGB]()
    for field in fields {
        guard let c = p[field + " Color" + suffix] as? NSDictionary,
              c["Color Space"] as? String == "sRGB",
              let r = c["Red Component"] as? CGFloat,
              let g = c["Green Component"] as? CGFloat,
              let b = c["Blue Component"] as? CGFloat else { return nil }
        out.append([r,g,b].map { Int(($0 * 255).rounded()) })
    }
    return out
}
func hex(_ colors: [RGB]) -> [String:String] {
    Dictionary(uniqueKeysWithValues: zip(keys, colors.map { "#" + $0.map { String(format: "%02x", $0) }.joined() }))
}
let live = activePalette()
let stored = storedPalette("")
guard let values = live ?? stored else { print("No complete palette available."); exit(1) }
var report: [String:Any] = ["source":live == nil ? "default" : "active", "colors":hex(values)]
if let defaults = stored {
    report["defaultSRGB"] = hex(defaults)
    if live != nil {
        report["maxChannelDifference"] = zip(values.flatMap{$0}, defaults.flatMap{$0}).map { abs($0-$1) }.max()!
    }
}
if let light = storedPalette(" (Light)"), let dark = storedPalette(" (Dark)") {
    report["light"] = hex(light)
    report["dark"] = hex(dark)
}
print(String(data: try JSONSerialization.data(withJSONObject: report, options: [.sortedKeys,.prettyPrinted]), encoding:.utf8)!)
