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
    private let progress = CALayer()
    private let wave = CALayer()
    private let liquid = CAGradientLayer()
    private let liquidMask = CAShapeLayer()
    private let waveEdge = CAShapeLayer()
    private var highlightOpacity: Float = 0
    private var pressInProgress = false

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        highlight.cornerRadius = 5
        highlight.opacity = 0
        progress.cornerRadius = highlight.cornerRadius
        progress.masksToBounds = true
        progress.isHidden = true
        liquid.mask = liquidMask
        liquid.startPoint = CGPoint(x: 0.5, y: 0)
        liquid.endPoint = CGPoint(x: 0.5, y: 1)
        waveEdge.fillColor = nil
        waveEdge.lineWidth = 1.15
        waveEdge.lineCap = .round
        wave.addSublayer(liquid)
        wave.addSublayer(waveEdge)
        progress.addSublayer(wave)
        layer?.addSublayer(highlight)
        layer?.addSublayer(progress)
        refreshColors()
        NSWorkspace.shared.notificationCenter.addObserver(
            self, selector: #selector(displayOptionsChanged(_:)),
            name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil
        )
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
            highlight.frame = bounds.insetBy(dx: min(3, bounds.width / 2), dy: min(2, bounds.height / 2))
            progress.frame = highlight.frame
            let width = progress.bounds.width
            let height = progress.bounds.height
            wave.frame = CGRect(x: 0, y: 0, width: width + 8, height: height)
            liquid.frame = wave.bounds
            liquidMask.frame = liquid.bounds
            waveEdge.frame = wave.bounds

            // Overscan the right edge so the first and last animation frames
            // start empty and finish flush with the rounded clipping layer.
            let edge = CGMutablePath()
            edge.move(to: CGPoint(x: width + 4, y: 0))
            edge.addCurve(to: CGPoint(x: width + 4, y: height),
                          control1: CGPoint(x: width + 10, y: height * 0.35),
                          control2: CGPoint(x: width - 2, y: height * 0.65))
            waveEdge.path = edge
            let area = CGMutablePath()
            area.addPath(edge)
            area.addLine(to: CGPoint(x: 0, y: height))
            area.addLine(to: .zero)
            area.closeSubpath()
            liquidMask.path = area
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
        layoutSubtreeIfNeeded()
        withoutLayerAnimation { progress.isHidden = false }
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        let advance = CABasicAnimation(keyPath: "transform.translation.x")
        advance.fromValue = -wave.bounds.width
        advance.toValue = 0
        advance.duration = seconds
        advance.timingFunction = CAMediaTimingFunction(name: .linear)
        wave.add(advance, forKey: "dwell")
    }

    private func stopProgress() {
        wave.removeAnimation(forKey: "dwell")
        withoutLayerAnimation { progress.isHidden = true }
    }

    private func showHighlight(_ opacity: Float) {
        highlightOpacity = opacity
        withoutLayerAnimation { updateHighlight() }
    }

    @objc private func displayOptionsChanged(_ notification: Notification) { refreshColors() }

    private func refreshColors() {
        let workspace = NSWorkspace.shared
        let reduceMotion = workspace.accessibilityDisplayShouldReduceMotion
        let reduceTransparency = workspace.accessibilityDisplayShouldReduceTransparency
        if reduceMotion { wave.removeAnimation(forKey: "dwell") }
        effectiveAppearance.performAsCurrentDrawingAppearance {
            withoutLayerAnimation {
                let ink = NSColor.labelColor
                highlight.backgroundColor = reduceTransparency ? nil : ink.cgColor
                highlight.borderColor = ink.cgColor
                liquid.isHidden = reduceTransparency
                liquid.colors = [ink.withAlphaComponent(0.24).cgColor, ink.withAlphaComponent(0.08).cgColor]
                waveEdge.isHidden = reduceMotion
                waveEdge.strokeColor = ink.withAlphaComponent(reduceTransparency ? 1 : 0.42).cgColor
                progress.borderColor = ink.withAlphaComponent(reduceTransparency ? 1 : 0.25).cgColor
                progress.borderWidth = reduceMotion ? 1.5 : 0
                updateHighlight()
            }
        }
    }

    private func updateHighlight() {
        if NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency {
            highlight.opacity = highlightOpacity > 0 ? 1 : 0
            highlight.borderWidth = pressInProgress ? 2 : 1
        } else {
            highlight.opacity = highlightOpacity
            highlight.borderWidth = 0
        }
    }

    private func withoutLayerAnimation(_ update: () -> Void) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        update()
        CATransaction.commit()
    }
}
