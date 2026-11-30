import AppKit
import SwiftUI

enum PanelGeometry {
    static let defaultSize = NSSize(width: 860, height: 570)
    private static let minimumSize = NSSize(width: 480, height: 400)
    private static let preference = "wings.panelSize"
    private static let positionPreference = "wings.panelTopLeft"

    static func preferredSize(from defaults: UserDefaults) -> NSSize {
        guard let saved = defaults.array(forKey: preference) as? [Double], saved.count == 2,
              saved.allSatisfy({ $0.isFinite && $0 > 0 }) else { return defaultSize }
        return NSSize(width: saved[0], height: saved[1])
    }

    static func storePreferredSize(_ size: NSSize, in defaults: UserDefaults) {
        defaults.set([Double(size.width), Double(size.height)], forKey: preference)
    }

    static func preferredTopLeft(from defaults: UserDefaults) -> NSPoint? {
        guard let saved = defaults.array(forKey: positionPreference) as? [Double], saved.count == 2,
              saved.allSatisfy(\.isFinite) else { return nil }
        return NSPoint(x: saved[0], y: saved[1])
    }

    static func storePreferredTopLeft(_ point: NSPoint, in defaults: UserDefaults) {
        defaults.set([Double(point.x), Double(point.y)], forKey: positionPreference)
    }

    static func availableFrame(on visibleFrame: NSRect) -> NSRect {
        visibleFrame.insetBy(dx: min(8, visibleFrame.width / 4), dy: min(8, visibleFrame.height / 4))
    }

    static func minimumSize(in bounds: NSRect) -> NSSize {
        NSSize(width: min(minimumSize.width, bounds.width), height: min(minimumSize.height, bounds.height))
    }

    static func placement(for preferred: NSSize, under anchor: NSRect?, in bounds: NSRect) -> NSRect {
        let size = clampedSize(preferred, in: bounds)
        let centerX = anchor?.midX ?? bounds.midX
        let top = anchor.map { min(bounds.maxY, $0.minY - 6) } ?? bounds.maxY
        return clampedFrame(NSRect(x: centerX - size.width / 2, y: top - size.height,
                                   width: size.width, height: size.height), in: bounds)
    }

    static func placement(for preferred: NSSize, topLeft: NSPoint, in bounds: NSRect) -> NSRect {
        let size = clampedSize(preferred, in: bounds)
        return clampedFrame(NSRect(x: topLeft.x, y: topLeft.y - size.height,
                                   width: size.width, height: size.height), in: bounds)
    }

    static func nearestDisplayIndex(to point: NSPoint, in displayBounds: [NSRect]) -> Int? {
        displayBounds.indices.min { first, second in
            distance(from: point, to: displayBounds[first]) < distance(from: point, to: displayBounds[second])
        }
    }

    private static func distance(from point: NSPoint, to bounds: NSRect) -> CGFloat {
        let x = min(max(point.x, bounds.minX), bounds.maxX)
        let y = min(max(point.y, bounds.minY), bounds.maxY)
        return hypot(point.x - x, point.y - y)
    }

    static func clampedFrame(_ frame: NSRect, in bounds: NSRect) -> NSRect {
        let size = clampedSize(frame.size, in: bounds)
        return NSRect(x: min(max(frame.minX, bounds.minX), bounds.maxX - size.width),
                      y: min(max(frame.minY, bounds.minY), bounds.maxY - size.height),
                      width: size.width, height: size.height)
    }

    static func resizeFromBottomLeft(_ frame: NSRect, by delta: NSPoint, in bounds: NSRect) -> NSRect {
        let original = clampedFrame(frame, in: bounds)
        let minimum = minimumSize(in: bounds)
        // Keep the upper-right corner attached while dragging the lower-left corner.
        let width = min(max(original.width - delta.x, minimum.width), original.maxX - bounds.minX)
        let height = min(max(original.height - delta.y, minimum.height), original.maxY - bounds.minY)
        return NSRect(x: original.maxX - width, y: original.maxY - height, width: width, height: height)
    }

    private static func clampedSize(_ size: NSSize, in bounds: NSRect) -> NSSize {
        let minimum = minimumSize(in: bounds)
        return NSSize(width: min(max(size.width, minimum.width), bounds.width),
                      height: min(max(size.height, minimum.height), bounds.height))
    }
}

struct PanelDragRegion: NSViewRepresentable {
    let isEnabled: Bool

    func makeNSView(context: Context) -> PanelDragRegionView { PanelDragRegionView() }

    func updateNSView(_ view: PanelDragRegionView, context: Context) {
        view.isEnabled = isEnabled
    }
}

@MainActor final class PanelDragRegionView: NSView {
    var isEnabled = true {
        didSet {
            guard isEnabled != oldValue else { return }
            toolTip = isEnabled ? "拖动移动窗口" : nil
            setAccessibilityElement(isEnabled)
            needsDisplay = true
            window?.invalidateCursorRects(for: self)
        }
    }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        toolTip = "拖动移动窗口"
        setAccessibilityElement(true)
        setAccessibilityLabel("移动窗口")
        setAccessibilityRole(.handle)
    }

    required init?(coder: NSCoder) { nil }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { isEnabled }

    override func resetCursorRects() {
        super.resetCursorRects()
        if isEnabled { addCursorRect(bounds, cursor: .openHand) }
    }

    override func draw(_ dirtyRect: NSRect) {
        guard isEnabled else { return }
        let width = min(28, bounds.width - 4)
        guard width > 0 else { return }
        let grip = NSRect(x: bounds.midX - width / 2, y: bounds.midY - 1.5, width: width, height: 3)
        NSColor.secondaryLabelColor.withAlphaComponent(0.62).setFill()
        NSBezierPath(roundedRect: grip, xRadius: 1.5, yRadius: 1.5).fill()
    }

    override func mouseDown(with event: NSEvent) {
        guard isEnabled, let window, window.attachedSheet == nil else { return }
        window.performDrag(with: event)
    }
}

@MainActor final class PanelResizeHandle: NSView {
    var onDrag: ((NSRect, NSPoint) -> Void)?
    var onFinish: (() -> Void)?

    private var dragStart: (frame: NSRect, pointer: NSPoint)?

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        toolTip = "拖动调整窗口大小"
        setAccessibilityElement(true)
        setAccessibilityLabel("调整窗口大小")
        setAccessibilityRole(.growArea)
    }

    required init?(coder: NSCoder) { nil }

    override func resetCursorRects() {
        super.resetCursorRects()
        if #available(macOS 15, *) {
            addCursorRect(bounds, cursor: .frameResize(position: .bottomLeft, directions: .all))
        } else {
            addCursorRect(bounds, cursor: .crosshair)
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        let lines = NSBezierPath()
        for length: CGFloat in [4, 8, 12] {
            lines.move(to: NSPoint(x: 5, y: 4 + length))
            lines.line(to: NSPoint(x: 5 + length, y: 4))
        }
        lines.lineWidth = 1.2
        lines.lineCapStyle = .round
        NSColor.secondaryLabelColor.setStroke()
        lines.stroke()
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        guard let window, window.attachedSheet == nil else { return }
        dragStart = (window.frame, window.convertPoint(toScreen: event.locationInWindow))
    }

    override func mouseDragged(with event: NSEvent) {
        guard let dragStart, let window else { return }
        let pointer = window.convertPoint(toScreen: event.locationInWindow)
        onDrag?(dragStart.frame, NSPoint(x: pointer.x - dragStart.pointer.x, y: pointer.y - dragStart.pointer.y))
    }

    override func mouseUp(with event: NSEvent) {
        defer { dragStart = nil }
        guard let dragStart, window?.frame.size != dragStart.frame.size else { return }
        onFinish?()
    }
}
