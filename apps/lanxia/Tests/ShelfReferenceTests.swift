import Foundation

@main
enum ShelfReferenceTests {
    private typealias Candidate = ShelfReference.Candidate
    private typealias Unresolved = ShelfReference.Unresolved

    static func main() {
        let report = Candidate(id: UUID(), name: "report.txt")
        let chinese = Candidate(id: UUID(), name: "中文.pdf")
        let withSpaces = Candidate(id: UUID(), name: "release notes 2.3.md")
        let unicode = Candidate(id: UUID(), name: "Résumé.md")
        let emoji = Candidate(id: UUID(), name: "📄.txt")
        let extensionless = Candidate(id: UUID(), name: "README")
        let domain = Candidate(id: UUID(), name: "example.com")
        let duplicate = Candidate(id: UUID(), name: report.name)
        let candidates = [report, chinese, withSpaces, unicode, emoji, extensionless, domain]

        let ordered = ShelfReference.resolve("看一下：@report.txt，(@中文.pdf)，@report.txt.", candidates: candidates)
        precondition(ordered.ids == [report.id, chinese.id] && ordered.unresolved.isEmpty)

        let quoted = ShelfReference.resolve(#"比较 @"release notes 2.3.md" 和 @"📄.txt"。"#, candidates: candidates)
        precondition(quoted.ids == [withSpaces.id, emoji.id] && quoted.unresolved.isEmpty)

        let decomposed = ShelfReference.resolve("@Résumé.md", candidates: candidates)
        precondition(decomposed.ids == [unicode.id] && decomposed.unresolved.isEmpty)

        let extensionlessNames = ShelfReference.resolve(#"@README @somebody @"MISSING""#, candidates: candidates)
        precondition(extensionlessNames.ids == [extensionless.id])
        precondition(extensionlessNames.unresolved == [Unresolved(name: "MISSING", reason: .notFound)])

        let missing = ShelfReference.resolve(#"@missing.tar.gz，@"another report.pdf" @REPORT.txt @missing.tar.gz"#,
                                             candidates: candidates)
        precondition(missing.ids.isEmpty && missing.unresolved == [
            Unresolved(name: "missing.tar.gz", reason: .notFound),
            Unresolved(name: "another report.pdf", reason: .notFound),
            Unresolved(name: "REPORT.txt", reason: .notFound)
        ])

        let ambiguous = ShelfReference.resolve(#"@report.txt @"report.txt" @中文.pdf"#, candidates: candidates + [duplicate])
        precondition(ambiguous.ids == [chinese.id])
        precondition(ambiguous.unresolved == [Unresolved(name: report.name, reason: .ambiguous)])

        let repeatedCandidate = ShelfReference.resolve("@report.txt", candidates: [report, report])
        precondition(repeatedCandidate.ids == [report.id] && repeatedCandidate.unresolved.isEmpty)

        let incidental = ShelfReference.resolve(
            #"alice+tag@example.com a!@example.com a}@example.com https://host.example/@example.com \@example.com @release notes 2.3.md"#,
            candidates: candidates
        )
        precondition(incidental.ids.isEmpty && incidental.unresolved.isEmpty)

        let paths = ShelfReference.resolve(
            #"@folder/report.txt @report.txt/other @"../report.txt" @C:\report.txt @report.txt~backup @report.txt@example.com"#,
            candidates: candidates + [Candidate(id: UUID(), name: "C")]
        )
        precondition(paths.ids.isEmpty && paths.unresolved.isEmpty)

        let code = ShelfReference.resolve(
            """
            Show literal `@report.txt`.
            ````text
            @example.com
            ```
            @report.txt
            ````
            ~~~
            @report.txt
            ~~~
            Now read @中文.pdf
            """,
            candidates: candidates
        )
        precondition(code.ids == [chinese.id] && code.unresolved.isEmpty)

        let malformed = ShelfReference.resolve(
            """
            @"" @"report.txt"suffix @"unclosed @report.txt
            @中文.pdf
            """,
            candidates: candidates
        )
        precondition(malformed.ids == [chinese.id] && malformed.unresolved.isEmpty)

        print("PASS: precise shelf references, quoted names, Unicode, explicit failures, duplicate names and incidental text")
    }
}
