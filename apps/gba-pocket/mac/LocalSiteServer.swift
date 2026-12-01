import Foundation
import Network

/// Serves only the app's bundled resources on a stable, local origin so WebKit can persist saves.
final class LocalSiteServer {
    private static let host = "127.0.0.1"
    private static let maximumHeaderBytes = 16_384
    private let queue = DispatchQueue(label: "com.zcjingbb.gbapocket.http")
    private let root: URL
    private let listener: NWListener
    let origin: URL

    init(root: URL, port: UInt16) throws {
        self.root = root.resolvingSymlinksInPath()
        self.origin = URL(string: "http://\(Self.host):\(port)/")!
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(
            host: NWEndpoint.Host(Self.host),
            port: NWEndpoint.Port(rawValue: port)!
        )
        self.listener = try NWListener(using: parameters)
    }

    func start(state: @escaping (NWListener.State) -> Void) {
        listener.stateUpdateHandler = state
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else {
                connection.cancel()
                return
            }
            connection.start(queue: self.queue)
            self.queue.asyncAfter(deadline: .now() + .seconds(15)) { [weak connection] in
                connection?.cancel()
            }
            self.readRequest(on: connection, buffer: Data())
        }
        listener.start(queue: queue)
    }

    deinit {
        listener.cancel()
    }

    private func readRequest(on connection: NWConnection, buffer: Data) {
        let remaining = Self.maximumHeaderBytes - buffer.count
        guard remaining > 0 else {
            respond(connection, status: "431 Request Header Fields Too Large")
            return
        }
        connection.receive(minimumIncompleteLength: 1, maximumLength: remaining) {
            [weak self] data, _, completed, error in
            guard let self, error == nil else {
                connection.cancel()
                return
            }
            let request = buffer + (data ?? Data())
            if let endOfHeader = request.range(of: Data("\r\n\r\n".utf8)) {
                self.handleRequest(request[..<endOfHeader.lowerBound], on: connection)
            } else if completed {
                connection.cancel()
            } else {
                self.readRequest(on: connection, buffer: request)
            }
        }
    }

    private func handleRequest(_ request: Data, on connection: NWConnection) {
        guard let headerText = String(data: request, encoding: .utf8) else {
            respond(connection, status: "400 Bad Request")
            return
        }
        let lines = headerText.components(separatedBy: "\r\n")
        let startLine = lines[0].split(separator: " ")
        guard startLine.count == 3,
              ["HTTP/1.0", "HTTP/1.1"].contains(startLine[2]),
              startLine[1].hasPrefix("/"),
              !startLine[1].hasPrefix("//") else {
            respond(connection, status: "400 Bad Request")
            return
        }
        let expectedHost = "\(Self.host):\(origin.port!)"
        let hosts = lines.dropFirst().compactMap { line -> String? in
            let pair = line.split(separator: ":", maxSplits: 1)
            guard pair.count == 2, pair[0].lowercased() == "host" else { return nil }
            return pair[1].trimmingCharacters(in: .whitespaces)
        }
        guard hosts == [expectedHost] else {
            respond(connection, status: "403 Forbidden")
            return
        }
        let method = startLine[0]
        guard method == "GET" || method == "HEAD" else {
            respond(connection, status: "405 Method Not Allowed", additionalHeaders: "Allow: GET, HEAD\r\n")
            return
        }
        let omitBody = method == "HEAD"
        guard let fileURL = asset(for: startLine[1]),
              let attributes = try? fileURL.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
              attributes.isRegularFile == true,
              let byteCount = attributes.fileSize else {
            respond(connection, status: "404 Not Found", omitBody: omitBody)
            return
        }
        let contentType = Self.contentType(for: fileURL.pathExtension.lowercased())
        if omitBody {
            respond(connection, status: "200 OK", contentType: contentType, omitBody: true, byteCount: byteCount)
        } else if let data = try? Data(contentsOf: fileURL, options: .mappedIfSafe) {
            respond(connection, status: "200 OK", contentType: contentType, body: data)
        } else {
            respond(connection, status: "500 Internal Server Error")
        }
    }

    private func asset(for requestTarget: Substring) -> URL? {
        let encodedPath = requestTarget.prefix { $0 != "?" }
        guard let path = encodedPath.removingPercentEncoding,
              !path.contains("\\"),
              !path.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else { return nil }
        let components = path.split(separator: "/").map(String.init)
        guard !components.contains(where: { $0.hasPrefix(".") }) else { return nil }
        let relativePath = components.isEmpty ? "index.html" : components.joined(separator: "/")
        let requested = root.appendingPathComponent(relativePath).resolvingSymlinksInPath()
        guard requested.path.hasPrefix(root.path + "/") else { return nil }
        return requested
    }

    private func respond(
        _ connection: NWConnection,
        status: String,
        contentType: String = "text/plain; charset=utf-8",
        body: Data = Data(),
        omitBody: Bool = false,
        byteCount: Int? = nil,
        additionalHeaders: String = ""
    ) {
        let header = "HTTP/1.1 \(status)\r\n"
            + "Content-Type: \(contentType)\r\n"
            + "Content-Length: \(byteCount ?? body.count)\r\n"
            + "Connection: close\r\n"
            + "Cache-Control: no-store\r\n"
            + "X-Content-Type-Options: nosniff\r\n"
            + "Cross-Origin-Opener-Policy: same-origin\r\n"
            + "Cross-Origin-Embedder-Policy: require-corp\r\n"
            + "Cross-Origin-Resource-Policy: same-origin\r\n"
            + "Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; "
            + "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
            + "connect-src 'self' blob:; worker-src 'self' blob:; frame-src 'self' blob:; "
            + "media-src 'self' blob:; object-src 'none'; base-uri 'none'\r\n"
            + "Referrer-Policy: no-referrer\r\n"
            + additionalHeaders + "\r\n"
        let response = Data(header.utf8) + (omitBody ? Data() : body)
        connection.send(content: response, completion: .contentProcessed { _ in connection.cancel() })
    }

    private static func contentType(for extensionName: String) -> String {
        switch extensionName {
        case "html": "text/html; charset=utf-8"
        case "css": "text/css; charset=utf-8"
        case "js", "mjs": "text/javascript; charset=utf-8"
        case "wasm": "application/wasm"
        case "json": "application/json"
        case "svg": "image/svg+xml"
        case "png": "image/png"
        case "ico": "image/x-icon"
        case "woff2": "font/woff2"
        case "txt": "text/plain; charset=utf-8"
        default: "application/octet-stream"
        }
    }
}
