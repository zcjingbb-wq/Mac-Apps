import SwiftUI
import AppKit

struct CompanionSettingsView: View {
    @ObservedObject var chat: ChatCoordinator
    @ObservedObject var voiceInput: VoiceInputService
    @State private var apiKey = ""
    @State private var keyMessage: String?

    var body: some View {
        ScrollView {
            providerSettings
            SettingsView(voiceInput: voiceInput)
        }
    }

    private var providerSettings: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 9) {
                Image(systemName: "sparkles")
                    .font(.system(size: 13, weight: .semibold))
                    .frame(width: 28, height: 28)
                    .stashGlassSurface(cornerRadius: 10, emphasis: true)
                Text("AI 提供方").font(.system(size: 13, weight: .semibold))
                    .stashHighlightedText()
            }
            HStack(spacing: 8) {
                ForEach(ChatProvider.allCases) { provider in
                    let selected = chat.provider == provider
                    DwellButton(target: provider.displayName, allowsDwell: !selected, confirmOnDwell: chat.isGenerating,
                                action: { chat.switchProvider(provider) }) {
                        Label(provider.displayName, systemImage: selected ? "checkmark.circle.fill" : "circle")
                            .font(.system(size: 11, weight: .medium))
                            .padding(.horizontal, 10).padding(.vertical, 7)
                            .frame(maxWidth: .infinity)
                            .background(.primary.opacity(selected ? 0.12 : 0.045), in: Capsule())
                    }.buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }.accessibilityLabel("聊天模式")
            Text(chat.provider == .deepseek ? "通过 DeepSeek Harness 连接 DeepSeek API" : "通过官方 Codex 连接，使用账号额度")
                .font(.system(size: 10)).foregroundStyle(.secondary)
            if chat.provider == .deepseek {
                deepseekSettings
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(chat.modelName).font(.system(size: 11, weight: .semibold))
                        .stashHighlightedText()
                        .lineLimit(1).minimumScaleFactor(0.85)
                    Text(chat.codex.usageCompactText)
                        .font(.system(size: 10, weight: .semibold)).monospacedDigit()
                        .stashHighlightedText()
                        .lineLimit(1).minimumScaleFactor(0.85)
                        .padding(.horizontal, 7).padding(.vertical, 4)
                        .stashGlassSurface(cornerRadius: 13, emphasis: true)
                        .accessibilityLabel("Codex 剩余额度：\(chat.codex.usageCompactText)")
                        .help(chat.codex.usageDetailText)
                }
                Text(chat.codex.usageDetailText)
                    .font(.system(size: 10)).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                Text(chat.statusText).font(.system(size: 11)).foregroundStyle(.secondary)
                Text("Codex 和 DeepSeek 的聊天记录在本机分别保存。")
                    .font(.system(size: 10)).foregroundStyle(.secondary).lineSpacing(3)
                if chat.authRequired {
                    DwellButton(target: "登录 OpenAI / Codex", confirmOnDwell: true, action: { Task { await chat.signIn() } }) { Text("登录 OpenAI / Codex") }
                }
                if let error = chat.errorMessage { Text(error).font(.system(size: 10)).foregroundStyle(.orange).textSelection(.enabled) }
                HStack(spacing: 12) {
                    DwellButton(target: "检查连接", action: { Task { await chat.startIfNeeded() } }) { Text("检查连接") }
                    DwellButton(target: "刷新额度", action: { Task { await chat.codex.refreshUsage() } }) { Text("刷新额度") }
                }.font(.system(size: 11, weight: .medium)).controlSize(.small)
            }
        }
        .padding(15).frame(maxWidth: .infinity, alignment: .leading)
        .stashGlassSurface(cornerRadius: 20)
        .padding(.horizontal, 16).padding(.top, 13)
    }

    private var deepseekSettings: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("API Key 保存在 macOS 钥匙串。发送问题时会使用你的 DeepSeek API 额度。")
                .font(.system(size: 11)).foregroundStyle(.secondary)
            SecureField(chat.deepseek.hasAPIKey ? "输入新 Key（已保存一个）" : "DeepSeek API Key", text: $apiKey)
                .textFieldStyle(.roundedBorder)
            HStack {
                DwellButton(target: "保存 API Key", confirmOnDwell: true, action: {
                    do {
                        try chat.deepseek.saveAPIKey(apiKey)
                        apiKey = ""
                        keyMessage = "已保存。"
                        Task { await chat.startIfNeeded() }
                    } catch { keyMessage = error.localizedDescription }
                }) { Text("保存 API Key") }
                .disabled(apiKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || chat.isGenerating)
                if chat.deepseek.hasAPIKey {
                    DwellButton(target: "移除 API Key", confirmOnDwell: true, action: {
                        do {
                            try chat.deepseek.removeAPIKey()
                            keyMessage = "已移除。"
                        } catch { keyMessage = error.localizedDescription }
                    }) { Text("移除 API Key") }.disabled(chat.isGenerating)
                }
                Spacer()
                DwellButton(target: "打开 DeepSeek API 平台", confirmOnDwell: true, action: {
                    if let url = URL(string: "https://platform.deepseek.com/") { NSWorkspace.shared.open(url) }
                }) { Text("DeepSeek API 平台") }
            }
            if let keyMessage {
                Text(keyMessage).font(.system(size: 10)).foregroundStyle(.secondary)
            }
        }
        .font(.system(size: 11))
    }
}
