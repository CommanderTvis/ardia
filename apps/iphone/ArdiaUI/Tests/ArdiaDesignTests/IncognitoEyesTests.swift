import Foundation
import SwiftUI
import Testing
@testable import ArdiaDesign

struct IncognitoEyesTests {
  private let frame = CGRect(x: 0, y: 0, width: 139, height: 83.5)

  @Test func thePlainEyesFillTheirFrame() {
    let plain = EyesShape(progress: EyeMotion.rock).path(in: frame).boundingRect
    #expect(abs(plain.minX) < 0.5 && abs(plain.minY) < 0.5)
    #expect(abs(plain.width - frame.width) < 0.5 && abs(plain.height - frame.height) < 0.5)
  }

  @Test func theLookAroundStartsAndEndsOnThePlainEyesLookingLeft() {
    let plain = EyePose(at: EyeMotion.rock)
    #expect(plain == EyePose(at: 0))
    #expect(plain.gaze == CGPoint(x: -1, y: 0) && plain.squint == 0 && plain.brow == 0)
    #expect(EyePose(at: 0.4).gaze.x == 1)
  }

  @Test func onlyIncognitoRaisesABrow() {
    #expect(EyePose(at: EyeMotion.rest(isOn: true)).brow == 1)
    #expect(BrowsShape(progress: EyeMotion.rest(isOn: false)).path(in: frame).isEmpty)
    let brows = BrowsShape(progress: EyeMotion.rest(isOn: true)).path(in: frame).boundingRect
    let eyes = EyesShape(progress: 1).path(in: frame)
    #expect(brows.minX > -2 && brows.maxX < frame.maxX + 6)
    #expect(!eyes.contains(CGPoint(x: 23, y: 9), eoFill: true))
  }

  @Test func theWidgetControlDrawsTheSameSymbolAsTheApp() throws {
    let iphone = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../..").standardizedFileURL
    let symbol = "Symbols.xcassets/\(ArdiaSymbol.eyes).symbolset/\(ArdiaSymbol.eyes).svg"
    let app = try Data(contentsOf: iphone.appending(path: "ArdiaUI/Sources/ArdiaDesign/Resources/\(symbol)"))
    let widgets = try Data(contentsOf: iphone.appending(path: "Extensions/Widgets/\(symbol)"))
    #expect(app == widgets)
  }
}
