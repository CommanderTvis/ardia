import SwiftUI

public struct IncognitoEyes: View {
  public enum Size {
    public static let inline: CGFloat = 16
    public static let control: CGFloat = 20
    public static let card: CGFloat = 44
    public static let cover: CGFloat = 56
    static let smallestBrow: CGFloat = 14.5
  }

  public enum Entrance {
    case still
    case glance
  }

  let isOn: Bool
  let size: CGFloat
  let entrance: Entrance

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var progress: Double

  public init(isOn: Bool, size: CGFloat, entrance: Entrance = .still) {
    self.isOn = isOn
    self.size = size
    self.entrance = entrance
    _progress = State(initialValue: isOn && entrance == .glance ? 0 : EyeMotion.rest(isOn: isOn))
  }

  public var body: some View {
    let shown = size < Size.smallestBrow ? EyeMotion.rock : progress
    ZStack {
      EyesShape(progress: shown).fill(style: FillStyle(eoFill: true))
      BrowsShape(progress: shown)
    }
    .frame(width: size * 1.2, height: size * 1.2 * EyeGrid.aspect)
    .accessibilityHidden(true)
    .onAppear { settle(isOn: isOn) }
    .onChange(of: isOn) { _, on in settle(isOn: on) }
  }

  private func settle(isOn: Bool) {
    let target = EyeMotion.rest(isOn: isOn)
    guard progress != target else { return }
    if reduceMotion {
      progress = target
    } else {
      withAnimation(isOn ? .linear(duration: EyeMotion.seconds * (1 - progress)) : Motion.snap.animation) { progress = target }
    }
  }
}

nonisolated enum EyeMotion {
  static let seconds = 2.0
  static let rock = 0.75

  static func rest(isOn: Bool) -> Double { isOn ? 1 : rock }
}

nonisolated struct EyePose: Equatable {
  let gaze: CGPoint
  let squint: Double
  let brow: Double

  init(at progress: Double) {
    let time = progress * EyeMotion.seconds
    func eased(_ start: Double, _ end: Double) -> Double {
      1 - pow(1 - min(max((time - start) / (end - start), 0), 1), 3)
    }
    let right = eased(0.35, 0.49) - eased(1, 1.14)
    gaze = CGPoint(x: -1 + 2 * right + 1.1 * eased(1.5, 1.66), y: right)
    squint = eased(1.55, 1.75)
    brow = eased(1.7, 2)
  }
}

nonisolated enum EyeGrid {
  static let box = CGRect(x: 1.05, y: 3.85, width: 13.9, height: 8.35)
  static let aspect = box.height / box.width
  static let browStroke: CGFloat = 1.5

  static func transform(into rect: CGRect) -> CGAffineTransform {
    let scale = min(rect.width / box.width, rect.height / box.height)
    return CGAffineTransform(translationX: rect.midX, y: rect.midY)
      .scaledBy(x: scale, y: scale)
      .translatedBy(x: -box.midX, y: -box.midY)
  }
}

nonisolated struct EyesShape: Shape {
  var progress: Double

  var animatableData: Double {
    get { progress }
    set { progress = newValue }
  }

  func path(in rect: CGRect) -> Path {
    let pose = EyePose(at: progress)
    var path = Path()
    for (left, lid, drop) in [(1.05, 3.25, 2.5), (8.55, 1.25, 1.3)] {
      let right = left + 6.4
      let top = 3.85 + lid * pose.squint
      let waist = 9 + 1.1 * pose.squint
      path.move(to: CGPoint(x: left, y: top + 1.1))
      path.addCurve(to: CGPoint(x: left + 1.1, y: top), control1: CGPoint(x: left, y: top + 0.45), control2: CGPoint(x: left + 0.45, y: top))
      path.addLine(to: CGPoint(x: right - 1.1, y: top))
      path.addCurve(to: CGPoint(x: right, y: top + 1.1), control1: CGPoint(x: right - 0.45, y: top), control2: CGPoint(x: right, y: top + 0.45))
      path.addLine(to: CGPoint(x: right, y: waist))
      path.addArc(center: CGPoint(x: left + 3.2, y: waist), radius: 3.2, startAngle: .zero, endAngle: .degrees(180), clockwise: false)
      path.closeSubpath()
      let pupil = CGPoint(x: left + 3.2 + 0.9 * pose.gaze.x, y: 6.7 + 0.8 * pose.gaze.y + drop * pose.squint)
      path.addEllipse(in: CGRect(x: pupil.x - 1.35, y: pupil.y - 1.5, width: 2.7, height: 3))
    }
    return path.applying(EyeGrid.transform(into: rect))
  }
}

nonisolated struct BrowsShape: Shape {
  var progress: Double

  var animatableData: Double {
    get { progress }
    set { progress = newValue }
  }

  func path(in rect: CGRect) -> Path {
    let brow = EyePose(at: progress).brow
    guard brow > 0 else { return Path() }
    var path = Path()
    path.move(to: CGPoint(x: 1.6, y: 6.4 - 1.7 * brow))
    path.addLine(to: CGPoint(x: 7, y: 6.6 - 1.05 * brow))
    path.move(to: CGPoint(x: 8.9, y: 4.6 - 1.3 * brow))
    path.addQuadCurve(to: CGPoint(x: 14.7, y: 4.4 - 2.3 * brow), control: CGPoint(x: 11, y: 3.6 - 3.3 * brow))
    return path
      .strokedPath(StrokeStyle(lineWidth: EyeGrid.browStroke * min(1, 2 * brow), lineCap: .round))
      .applying(EyeGrid.transform(into: rect))
  }
}

#Preview("Incognito Eyes") {
  @Previewable @State var on = false
  VStack(spacing: Spacing.large) {
    IncognitoEyes(isOn: true, size: IncognitoEyes.Size.card, entrance: .glance)
    IncognitoEyes(isOn: on, size: IncognitoEyes.Size.inline)
    Button(on ? "Off" : "On") { on.toggle() }
  }
  .padding()
}
