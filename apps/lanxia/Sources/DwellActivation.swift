import Foundation

enum DwellPreferences {
    static let enabledKey = "dwellToOpenEnabled"
    static let secondsKey = "dwellOpenSeconds"
    static let range = 0.5...2.0
    static let defaultSeconds = 1.2

    static func clamp(_ seconds: Double) -> Double {
        guard seconds.isFinite else { return defaultSeconds }
        return min(max(seconds, range.lowerBound), range.upperBound)
    }

    static func activeDelay(in defaults: UserDefaults = .standard) -> Double? {
        if defaults.object(forKey: enabledKey) != nil && !defaults.bool(forKey: enabledKey) { return nil }
        return clamp((defaults.object(forKey: secondsKey) as? NSNumber)?.doubleValue ?? defaultSeconds)
    }
}

@MainActor
final class DwellActivation {

    private let sleep: @Sendable (Duration) async throws -> Void
    private var pointerInside = false
    private var pending: Task<Void, Never>?

    init(sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.sleep = sleep
    }

    @discardableResult
    func pointerEntered(seconds: Double = DwellPreferences.defaultSeconds, action: @escaping @MainActor () -> Void) -> Bool {
        guard !pointerInside else { return false }
        pointerInside = true
        let delay = Duration.milliseconds(Int64((DwellPreferences.clamp(seconds) * 1000).rounded()))
        pending = Task { [weak self, sleep] in
            do { try await sleep(delay) } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.pending = nil
            action()
        }
        return true
    }

    func pointerExited() {
        pointerInside = false
        cancel()
    }

    func cancel() {
        pending?.cancel()
        pending = nil
    }
}
