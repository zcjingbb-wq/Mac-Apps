import AppKit
import SwiftUI

private let panelCornerRadius: CGFloat = 24

/// The panel's single, native backdrop. Hosting views belong to contentView so
/// AppKit always composites controls above the glass rather than behind it.
@MainActor final class GlassPanelHost: NSView {
    private var hostedContent: NSView
    private var backdrop: NSView?
    private var presentation: Presentation?
    private var displayObserver: NSObjectProtocol?

    private enum Presentation { case glass, material, solid }

    init(content: NSView) {
        hostedContent = content
        super.init(frame: content.frame)
        autoresizingMask = [.width, .height]
        rebuildBackdropIfNeeded()
        displayObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification,
            object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.rebuildBackdropIfNeeded() }
        }
    }

    required init?(coder: NSCoder) { nil }

    deinit {
        if let displayObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(displayObserver)
        }
    }

    override var isOpaque: Bool { false }

    func setContent(_ content: NSView) {
        // Avoid tearing down SwiftUI state (including active dictation) when
        // merely revealing the already-visible page.
        guard hostedContent !== content else { return }
        hostedContent.removeFromSuperview()
        hostedContent = content
        installContent()
    }

    override func layout() {
        super.layout()
        backdrop?.frame = bounds
        if let backdrop { hostedContent.frame = backdrop.bounds }
    }

    private func rebuildBackdropIfNeeded() {
        let workspace = NSWorkspace.shared
        let next: Presentation
        if workspace.accessibilityDisplayShouldReduceTransparency || workspace.accessibilityDisplayShouldIncreaseContrast {
            next = .solid
        } else if #available(macOS 26.0, *) {
            next = .glass
        } else {
            next = .material
        }
        guard presentation != next else { return }
        hostedContent.removeFromSuperview()
        backdrop?.removeFromSuperview()

        let view: NSView
        if #available(macOS 26.0, *), next == .glass {
            let glass = NSGlassEffectView(frame: bounds)
            // Regular glass adapts to the desktop beneath long-form content.
            glass.style = .regular
            glass.cornerRadius = panelCornerRadius
            view = glass
        } else if next == .material {
            let material = NSVisualEffectView(frame: bounds)
            material.material = .popover
            material.blendingMode = .behindWindow
            material.state = .active
            material.wantsLayer = true
            material.layer?.cornerRadius = panelCornerRadius
            material.layer?.masksToBounds = true
            view = material
        } else {
            let solid = SolidPanelBackdrop(frame: bounds)
            view = solid
        }
        view.autoresizingMask = [.width, .height]
        addSubview(view)
        backdrop = view
        presentation = next
        installContent()
    }

    private func installContent() {
        guard let backdrop else { return }
        hostedContent.frame = backdrop.bounds
        hostedContent.autoresizingMask = [.width, .height]
        hostedContent.translatesAutoresizingMaskIntoConstraints = true
        if #available(macOS 26.0, *), let glass = backdrop as? NSGlassEffectView {
            glass.contentView = hostedContent
        } else {
            backdrop.addSubview(hostedContent)
        }
        needsLayout = true
    }
}

/// Dynamic system colors keep the accessibility fallback readable in either
/// appearance, without changing any of the user's global display settings.
private final class SolidPanelBackdrop: NSView {
    override var isOpaque: Bool { false }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.windowBackgroundColor.setFill()
        NSBezierPath(roundedRect: bounds, xRadius: panelCornerRadius, yRadius: panelCornerRadius).fill()
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        needsDisplay = true
    }
}

extension View {
    /// Cards share the panel's glass and use a translucent fill for separation.
    /// Solid system surfaces take precedence for accessibility.
    func stashGlassSurface(cornerRadius: CGFloat = 14, emphasis: Bool = false) -> some View {
        modifier(StashGlassSurface(cornerRadius: cornerRadius, emphasis: emphasis))
    }

    /// A quiet highlight over the native backdrop.
    func stashGlassPanelEdge(cornerRadius: CGFloat = panelCornerRadius) -> some View {
        modifier(StashGlassPanelEdge(cornerRadius: cornerRadius))
    }

    func stashGlassPrimaryButton() -> some View {
        modifier(StashGlassPrimaryButton())
    }

    /// Crisp, lightly embossed lettering for titles and important values.
    /// Call this selectively so inverted action-button labels keep their color.
    func stashHighlightedText() -> some View {
        modifier(StashHighlightedText())
    }
}

private struct StashGlassPrimaryButton: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast

    @ViewBuilder func body(content: Content) -> some View {
        if #available(macOS 26.0, *), !reduceTransparency, contrast != .increased {
            content.buttonStyle(.glassProminent)
        } else {
            content.buttonStyle(.borderedProminent)
        }
    }
}

private struct StashGlassSurface: ViewModifier {
    let cornerRadius: CGFloat
    let emphasis: Bool
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.colorScheme) private var colorScheme

    private var translucentFill: Color {
        if colorScheme == .dark {
            return .white.opacity(emphasis ? 0.11 : 0.06)
        }
        return .white.opacity(emphasis ? 0.32 : 0.17)
    }

    @ViewBuilder func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        if reduceTransparency || contrast == .increased {
            content
                .background(Color(nsColor: .windowBackgroundColor), in: shape)
                .overlay {
                    shape.strokeBorder(Color.primary.opacity(contrast == .increased ? 0.5 : 0.18), lineWidth: 1)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
        } else {
            content
                .background(translucentFill, in: shape)
                .overlay {
                    shape.strokeBorder(
                        LinearGradient(stops: [
                            .init(color: .white.opacity(colorScheme == .dark ? 0.34 : 0.75), location: 0),
                            .init(color: .white.opacity(colorScheme == .dark ? 0.08 : 0.25), location: 0.32),
                            .init(color: .primary.opacity(colorScheme == .dark ? 0.085 : 0.12), location: 0.80),
                            .init(color: .white.opacity(colorScheme == .dark ? 0.17 : 0.48), location: 1)
                        ], startPoint: .topLeading, endPoint: .bottomTrailing),
                        lineWidth: emphasis ? 1 : 0.75)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
        }
    }
}

private struct StashGlassPanelEdge: ViewModifier {
    let cornerRadius: CGFloat
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.colorScheme) private var colorScheme

    private var usesSolidSurface: Bool { reduceTransparency || contrast == .increased }
    private var isDark: Bool { colorScheme == .dark }

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        content
            .background {
                if !usesSolidSurface {
                    ZStack {
                        shape.fill(EllipticalGradient(
                            colors: [Color(red: 0.82, green: 0.93, blue: 1)
                                .opacity(isDark ? 0.14 : 0.22), .clear],
                            center: UnitPoint(x: 0.18, y: 0), endRadiusFraction: 0.66
                        ))
                        shape.fill(LinearGradient(stops: [
                            .init(color: .white.opacity(isDark ? 0.075 : 0.15), location: 0),
                            .init(color: .clear, location: 0.25),
                            .init(color: .clear, location: 0.83),
                            .init(color: .black.opacity(isDark ? 0.08 : 0.022), location: 1)
                        ], startPoint: .top, endPoint: .bottom))
                    }
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
            }
            .clipShape(shape)
            .overlay {
                if usesSolidSurface {
                    shape.strokeBorder(Color.primary.opacity(contrast == .increased ? 0.65 : 0.22),
                                       lineWidth: contrast == .increased ? 1.5 : 1)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                } else {
                    shape.strokeBorder(LinearGradient(stops: [
                        .init(color: .white.opacity(isDark ? 0.58 : 0.87), location: 0),
                        .init(color: .white.opacity(isDark ? 0.31 : 0.56), location: 0.18),
                        .init(color: .primary.opacity(isDark ? 0.14 : 0.22), location: 0.65),
                        .init(color: .white.opacity(isDark ? 0.36 : 0.67), location: 1)
                    ], startPoint: .topLeading, endPoint: .bottomTrailing), lineWidth: 0.9)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
    }
}

private struct StashHighlightedText: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.colorScheme) private var colorScheme

    @ViewBuilder func body(content: Content) -> some View {
        if reduceTransparency || contrast == .increased {
            content.foregroundStyle(.primary)
        } else {
            content
                .foregroundStyle(.primary)
                .shadow(color: colorScheme == .dark ? .black.opacity(0.46) : .white.opacity(0.82),
                        radius: 0, x: 0, y: colorScheme == .dark ? 1 : 0.5)
        }
    }
}
