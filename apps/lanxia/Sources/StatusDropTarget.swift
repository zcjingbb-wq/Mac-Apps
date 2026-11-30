import AppKit
import QuartzCore

@MainActor
final class StatusDropTarget: NSView {
    var onClick: (() -> Void)?
    var onHover: (() -> Void)?
    var onFiles: (([URL]) -> Void)?
    var hoverDelay: () -> Double? = { DwellPreferences.activeDelay() }
    private let activation = DwellActivation()
    private let highlight = CALayer()
    private let progress = CAShapeLayer()
    private var pressInProgress = false

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        highlight.cornerRadius = 5
        highlight.opacity = 0
        progress.lineWidth = 2
        progress.lineCap = .round
        progress.strokeEnd = 0
        layer?.addSublayer(highlight)
        layer?.addSublayer(progress)
        refreshColors()
        addTrackingArea(NSTrackingArea(rect: .zero,
                                       options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
                                       owner: self, userInfo: nil))
        registerForDraggedTypes([.fileURL])
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel("Wings，打开文件中转站")
    }

    required init?(coder: NSCoder) { fatalError() }

    override func layout() {
        super.layout()
        withoutLayerAnimation {
            highlight.frame = bounds.insetBy(dx: 3, dy: 2)
            progress.frame = bounds
            let bar = CGMutablePath()
            bar.move(to: CGPoint(x: 7, y: 3))
            bar.addLine(to: CGPoint(x: max(7, bounds.width - 7), y: 3))
            progress.path = bar
        }
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        refreshColors()
    }

    override func viewWillMove(toWindow newWindow: NSWindow?) {
        if newWindow !== window { leave() }
        super.viewWillMove(toWindow: newWindow)
    }

    override func mouseEntered(with event: NSEvent) {
        guard NSEvent.pressedMouseButtons == 0 else { return }
        showHighlight(0.1)
        guard let seconds = hoverDelay() else { return }
        guard activation.pointerEntered(seconds: seconds, action: { [weak self] in
            guard let self else { return }
            self.stopProgress()
            guard let window = self.window, window.isVisible, NSEvent.pressedMouseButtons == 0 else { return }
            let location = window.convertPoint(fromScreen: NSEvent.mouseLocation)
            guard self.visibleRect.contains(self.convert(location, from: nil)) else { return }
            self.onHover?()
        }) else { return }
        startProgress(seconds: seconds)
    }

    override func mouseExited(with event: NSEvent) { leave() }
    override func scrollWheel(with event: NSEvent) {
        activation.cancel()
        stopProgress()
        super.scrollWheel(with: event)
    }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        activation.cancel()
        stopProgress()
        pressInProgress = true
        showHighlight(0.23)
    }

    override func mouseUp(with event: NSEvent) {
        guard pressInProgress else { return }
        pressInProgress = false
        let inside = visibleRect.contains(convert(event.locationInWindow, from: nil))
        showHighlight(inside ? 0.10 : 0)
        if inside { onClick?() }
    }

    override func accessibilityPerformPress() -> Bool {
        leave()
        onClick?()
        return true
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        leave()
        return .copy
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty else { return false }
        onFiles?(urls)
        return true
    }

    private func leave() {
        activation.pointerExited()
        pressInProgress = false
        stopProgress()
        showHighlight(0)
    }

    private func startProgress(seconds: Double) {
        withoutLayerAnimation { progress.strokeEnd = 1 }
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        let fill = CABasicAnimation(keyPath: "strokeEnd")
        fill.fromValue = 0
        fill.toValue = 1
        fill.duration = seconds
        progress.add(fill, forKey: "dwell")
    }

    private func stopProgress() {
        progress.removeAnimation(forKey: "dwell")
        withoutLayerAnimation { progress.strokeEnd = 0 }
    }

    private func showHighlight(_ opacity: Float) {
        withoutLayerAnimation { highlight.opacity = opacity }
    }

    private func refreshColors() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            withoutLayerAnimation {
                highlight.backgroundColor = NSColor.labelColor.cgColor
                progress.strokeColor = NSColor.controlAccentColor.cgColor
            }
        }
    }

    private func withoutLayerAnimation(_ update: () -> Void) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        update()
        CATransaction.commit()
    }
}
