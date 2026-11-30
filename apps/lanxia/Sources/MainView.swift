import AppKit
import SwiftUI
import ServiceManagement

enum CatTheme {
    static let teal = Color(nsColor: .labelColor)
    static let ink = Color(nsColor: .labelColor)
    static let onAccent = Color(nsColor: .textBackgroundColor)
    static let muted = Color.secondary
    static let canvas = Color(nsColor: .windowBackgroundColor)
}

struct MenuShelfView: View {
    @ObservedObject var shelf: ShelfStore
    @ObservedObject var chat: ChatCoordinator
    @ObservedObject var screenSession: ScreenSessionAssistant
    let onOpenChat: () -> Void
    let onAnalyze: (ShelfItem) -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "sparkles")
                    .font(.system(size: 14, weight: .semibold))
                    .frame(width: 29, height: 29)
                    .stashGlassSurface(cornerRadius: 9, emphasis: true)
                VStack(alignment: .leading, spacing: 3) {
                    Text("AI")
                        .font(.system(size: 12, weight: .semibold))
                    Text(chat.provider.displayName)
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                }
                Spacer()
                DwellButton(target: "聊天与识图", action: onOpenChat) { Text("聊天与识图") }
                    .stashGlassPrimaryButton()
            }
            .controlSize(.small)
            .padding(10)
            .stashGlassSurface(cornerRadius: 15, emphasis: true)
            .padding(.horizontal, 16)
            .padding(.top, 10)

            if screenSession.capture.isRunning || screenSession.capture.isSelecting || screenSession.capture.isStopping {
                HStack {
                    Label("屏幕会话进行中", systemImage: "record.circle")
                    Spacer()
                    DwellButton(target: "停止屏幕会话", action: { screenSession.stop() }) { Text("停止屏幕会话") }
                }
                .font(.system(size: 11))
                .padding(.horizontal, 18)
                .padding(.top, 8)
            }

            ShelfView(store: shelf, onAnalyze: onAnalyze)

            DwellButton(target: "退出 Wings", confirmOnDwell: true, action: { NSApp.terminate(nil) }) { Image(systemName: "power") }
                .buttonStyle(.plain).font(.system(size: 11))
                .accessibilityLabel("退出 Wings").help("退出 Wings")
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.horizontal, 18)
                .padding(.vertical, 8)
        }
    }
}

struct SettingsView: View {
    @ObservedObject var voiceInput: VoiceInputService
    @AppStorage("voiceAllowNetworkRecognition") private var voiceAllowNetworkRecognition = false
    @AppStorage(DwellPreferences.enabledKey) private var dwellToOpenEnabled = true
    @AppStorage(DwellPreferences.secondsKey) private var dwellOpenSeconds = DwellPreferences.defaultSeconds
    @State private var loginEnabled = SMAppService.mainApp.status == .enabled
    @State private var loginError: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            settingsCard("操作方式", icon: "cursorarrow") {
                DwellToggle(title: "悬停打开", isOn: $dwellToOpenEnabled, confirmOnDwell: true)
                let seconds = Binding(get: { DwellPreferences.clamp(dwellOpenSeconds) }, set: { dwellOpenSeconds = $0 })
                let value = seconds.wrappedValue.formatted(.number.precision(.fractionLength(1)))
                HStack(spacing: 12) {
                    Slider(value: seconds, in: DwellPreferences.range, step: 0.1) { Text("停留时间") }
                        .accessibilityValue("\(value) 秒")
                    Text("\(value) 秒").monospacedDigit().foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                }
                .disabled(!dwellToOpenEnabled)
                Text("菜单栏和功能键共用停留时间。移开指针或滚动可取消。")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
            }
            settingsCard("语音输入", icon: "waveform") {
                Text("点击聊天输入框里的麦克风录音。识别后可先编辑，再点发送。")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
                DwellToggle(title: "允许 Apple 在线语音识别", isOn: $voiceAllowNetworkRecognition, confirmOnDwell: true)
                Text("打开后，当设备端识别不可用，音频可能发送至 Apple。")
                    .font(.system(size: 10)).foregroundStyle(.secondary)
            }
            settingsCard("启动与数据", icon: "externaldrive") {
                DwellToggle(title: "登录 Mac 时启动", isOn: $loginEnabled, confirmOnDwell: true).onChange(of: loginEnabled) { _, enabled in
                    do {
                        if enabled { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
                        loginError = nil
                    } catch {
                        loginError = error.localizedDescription
                        loginEnabled = SMAppService.mainApp.status == .enabled
                    }
                }
                if let loginError { Text(loginError).font(.caption).foregroundStyle(.orange) }
                DwellButton(target: "打开应用数据文件夹", action: {
                    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
                    NSWorkspace.shared.open(support.appendingPathComponent("StashCat"))
                }) { Text("打开应用数据文件夹") }
                Text("暂存站保存文件副本。移除暂存项时，副本会移到废纸篓。")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
            }
            Text("Wings \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "2.3.0")")
                .font(.system(size: 10)).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity).padding(.vertical, 5)
        }
        .padding(16).font(.system(size: 12))
        .toggleStyle(.switch).controlSize(.small)
        .onChange(of: voiceAllowNetworkRecognition) { _, _ in voiceInput.cancel() }
    }

    private func settingsCard<Content: View>(_ title: String, icon: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(title, systemImage: icon)
                .font(.system(size: 13, weight: .semibold))
                .stashHighlightedText()
            content()
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .stashGlassSurface(cornerRadius: 20)
    }
}
