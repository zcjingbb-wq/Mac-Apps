import AppKit
import CoreGraphics

func tint(_ hex: UInt32) -> CGColor {
    CGColor(
        red: CGFloat((hex >> 16) & 255) / 255,
        green: CGFloat((hex >> 8) & 255) / 255,
        blue: CGFloat(hex & 255) / 255,
        alpha: 1
    )
}

func fill(_ context: CGContext, _ color: UInt32, _ rect: CGRect, radius: CGFloat) {
    context.setFillColor(tint(color))
    context.addPath(CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil))
    context.fillPath()
}

func icon(pixels: Int) -> Data {
    let space = CGColorSpace(name: CGColorSpace.sRGB)!
    let context = CGContext(
        data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
        space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )!
    let scale = CGFloat(pixels) / 1024
    context.scaleBy(x: scale, y: scale)

    let tile = CGRect(x: 105, y: 105, width: 814, height: 814)
    let tilePath = CGPath(roundedRect: tile, cornerWidth: 187, cornerHeight: 187, transform: nil)
    context.saveGState()
    context.setShadow(offset: CGSize(width: 0, height: -15), blur: 28, color: tint(0x1d1729).copy(alpha: 0.38)!)
    context.addPath(tilePath)
    context.setFillColor(tint(0x513c86))
    context.fillPath()
    context.restoreGState()

    let gradient = CGGradient(colorsSpace: space, colors: [tint(0x795db1), tint(0x382855)] as CFArray, locations: [0, 1])!
    context.saveGState()
    context.addPath(tilePath)
    context.clip()
    context.drawLinearGradient(gradient, start: CGPoint(x: 220, y: 885), end: CGPoint(x: 820, y: 120), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    context.restoreGState()

    fill(context, 0xf3ebff, CGRect(x: 225, y: 354, width: 574, height: 316), radius: 149)
    fill(context, 0x29233b, CGRect(x: 250, y: 379, width: 524, height: 266), radius: 124)
    fill(context, 0xf3ebff, CGRect(x: 305, y: 455, width: 240, height: 114), radius: 25)
    fill(context, 0xd8ee86, CGRect(x: 613, y: 467, width: 90, height: 90), radius: 45)

    let bitmap = NSBitmapImageRep(cgImage: context.makeImage()!)
    return bitmap.representation(using: .png, properties: [:])!
}

let iconset = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
for points in [16, 32, 128, 256, 512] {
    for density in [1, 2] {
        let suffix = density == 1 ? "" : "@2x"
        let url = iconset.appendingPathComponent("icon_\(points)x\(points)\(suffix).png")
        try icon(pixels: points * density).write(to: url)
    }
}
