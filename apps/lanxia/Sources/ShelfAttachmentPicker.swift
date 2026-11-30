import SwiftUI

struct ShelfAttachmentPicker: View {
    @ObservedObject var shelf: ShelfStore
    @Environment(\.dismiss) private var dismiss
    let availableSlots: Int
    let onChoose: ([UUID]) -> Void
    @State private var query = ""
    @State private var selected: [UUID] = []

    private var visibleFiles: [ShelfItem] {
        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return shelf.items.filter { !$0.isDirectory && (search.isEmpty || $0.name.localizedStandardContains(search)) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("中转站文件").font(.headline)
            TextField("搜索中转站文件", text: $query).textFieldStyle(.roundedBorder)
            if visibleFiles.isEmpty {
                Text(query.isEmpty ? "中转站没有可选文件。" : "没有匹配的文件。")
                    .foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing: 4) {
                        ForEach(visibleFiles) { file in
                            let checked = selected.contains(file.id)
                            DwellButton(target: "\(checked ? "取消选择" : "选择") \(file.name)", action: {
                                if checked { selected.removeAll { $0 == file.id } }
                                else if selected.count < availableSlots { selected.append(file.id) }
                            }) {
                                HStack(spacing: 9) {
                                    Image(systemName: checked ? "checkmark.circle.fill" : "circle")
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(file.name).lineLimit(1).truncationMode(.middle)
                                        Text("\(file.addedAt.formatted(date: .abbreviated, time: .shortened)) · \(ByteCountFormatter.string(fromByteCount: file.sizeBytes, countStyle: .file))")
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer(minLength: 0)
                                }.padding(8)
                            }.buttonStyle(.plain)
                                .accessibilityAddTraits(checked ? .isSelected : [])
                                .disabled(!checked && selected.count >= availableSlots)
                        }
                    }
                }
            }
            HStack {
                Text("可添加 \(availableSlots) 个文件").font(.caption).foregroundStyle(.secondary)
                Spacer()
                DwellButton(target: "取消选择文件", action: { dismiss() }) { Text("取消") }
                DwellButton(target: "添加所选文件", action: {
                    dismiss()
                    onChoose(selected)
                }) { Text("添加 \(selected.count) 项") }
                    .stashGlassPrimaryButton()
                    .disabled(selected.isEmpty || selected.count > availableSlots)
            }
        }
        .padding(18)
        .frame(width: 440, height: 350)
    }
}
