import AppKit

enum PanelGeometry {
    static let defaultSize = NSSize(width: 860, height: 570)
    private static let minimumSize = NSSize(width: 480, height: 400)
    private static let preference = "wings.panelSize"

    static func preferredSize(from defaults: UserDefaults) -> NSSize {
        guard let saved = defaults.array(forKey: preference) as? [Double], saved.count == 2,
              saved.allSatisfy({ $0.isFinite && $0 > 0 }) else { return defaultSize }
        return NSSize(width: saved[0], height: saved[1])
    }

    static func storePreferredSize(_ size: NSSize, in defaults: UserDefaults) {
        defaults.set([Double(size.width), Double(size.height)], forKey: preference)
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
