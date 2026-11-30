import Foundation

/// Resolves explicit filename references against a snapshot of shelf items.
enum ShelfReference {
    struct Candidate {
        let id: UUID
        let name: String
    }

    struct Unresolved: Equatable {
        enum Reason: Equatable {
            case notFound
            case ambiguous
        }

        let name: String
        let reason: Reason
    }

    struct Result {
        let ids: [UUID]
        let unresolved: [Unresolved]
    }

    /// Unquoted names use letters, numbers, periods, hyphens and underscores.
    /// Quote other names with @"…". An unquoted name without an extension
    /// counts as a reference only when it matches a name on the shelf.
    static func resolve(_ question: String, candidates: [Candidate]) -> Result {
        var candidatesByName: [String: Set<UUID>] = [:]
        for candidate in candidates {
            candidatesByName[candidate.name, default: []].insert(candidate.id)
        }

        var ids: [UUID] = []
        var unresolved: [Unresolved] = []
        var seenIDs: Set<UUID> = []
        var seenNames: Set<String> = []
        var position = question.startIndex
        var codeDelimiter: (character: Character, length: Int)?
        while position < question.endIndex {
            let character = question[position]
            if character == "`" || character == "~" {
                var length = 0
                repeat {
                    length += 1
                    question.formIndex(after: &position)
                } while position < question.endIndex && question[position] == character
                if let opening = codeDelimiter {
                    if character == opening.character &&
                        (length == opening.length || (opening.length >= 3 && length > opening.length)) {
                        codeDelimiter = nil
                    }
                } else if character == "`" || length >= 3 {
                    codeDelimiter = (character, length)
                }
                continue
            }

            let hasBoundary = position == question.startIndex ||
                startsReference(after: question[question.index(before: position)])
            question.formIndex(after: &position)
            guard character == "@", hasBoundary, codeDelimiter == nil, position < question.endIndex else {
                continue
            }

            let quoted = question[position] == "\""
            guard let name = readName(in: question, at: &position, quoted: quoted) else { continue }
            let matches = candidatesByName[name]
            guard quoted || matches != nil || hasExtension(name) else { continue }
            guard seenNames.insert(name).inserted else { continue }

            if let matches, matches.count == 1, let id = matches.first {
                if seenIDs.insert(id).inserted { ids.append(id) }
            } else {
                unresolved.append(Unresolved(name: name, reason: matches == nil ? .notFound : .ambiguous))
            }
        }
        return Result(ids: ids, unresolved: unresolved)
    }

    private static func readName(in text: String, at position: inout String.Index, quoted: Bool) -> String? {
        if quoted {
            text.formIndex(after: &position)
            let start = position
            while position < text.endIndex && text[position] != "\"" && !text[position].isNewline {
                text.formIndex(after: &position)
            }
            guard position < text.endIndex, text[position] == "\"" else { return nil }
            let name = String(text[start..<position])
            text.formIndex(after: &position)
            guard position == text.endIndex || text[position] == "." || isSeparator(text[position]) else {
                return nil
            }
            guard !name.isEmpty, !name.contains("/"), !name.contains("\\"),
                  !name.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else {
                return nil
            }
            return name == "." || name == ".." ? nil : name
        }

        let start = position
        while position < text.endIndex && !isSeparator(text[position]) &&
            text[position] != "`" && text[position] != "~" {
            text.formIndex(after: &position)
        }
        if position < text.endIndex {
            let delimiter = text[position]
            guard delimiter != "`", delimiter != "~" else { return nil }
            let next = text.index(after: position)
            if delimiter == ":", next < text.endIndex, text[next] == "/" || text[next] == "\\" {
                return nil
            }
        }
        var end = position
        while start < end, text[text.index(before: end)] == "." {
            text.formIndex(before: &end)
        }
        guard start < end else { return nil }
        let name = text[start..<end]
        guard name.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "." || $0 == "_" || $0 == "-" }) else {
            return nil
        }
        return String(name)
    }

    private static func hasExtension(_ name: String) -> Bool {
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return false }
        return name.index(after: dot) < name.endIndex
    }

    private static let punctuation: Set<Character> = Set("()[]{}<>：:，,。；;！!？?、（）［］｛｝《》【】「」『』“”‘’")
    private static let emailLocalPartPunctuation: Set<Character> = Set("!?{}")

    private static func startsReference(after previous: Character) -> Bool {
        // These ASCII punctuation marks can terminate a filename, but can
        // also appear immediately before @ in an email address.
        isSeparator(previous) && !emailLocalPartPunctuation.contains(previous)
    }

    private static func isSeparator(_ character: Character) -> Bool {
        character.isWhitespace || punctuation.contains(character)
    }
}
