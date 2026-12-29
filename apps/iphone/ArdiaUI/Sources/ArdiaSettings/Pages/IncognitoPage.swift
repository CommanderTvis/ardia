#if os(iOS)
import ArdiaDesign
import SwiftUI

struct IncognitoPage: View {
  let services: any SettingsServices

  var body: some View {
    let rocks = services.bool(.incognitoRockMode)
    Form {
      Section {
        VStack(spacing: Spacing.small) {
          IncognitoEyes(size: IncognitoEyes.Size.hero, entrance: .glance)
            .id(rocks)
            .environment(\.incognitoRockMode, rocks)
            .foregroundStyle(SemanticColor.text.scheme.style)
            .padding(.top, Spacing.small)
          Text(SettingsPage.incognito.title)
            .textRole(.heading)
            .accessibilityAddTraits(.isHeader)
          Text("Pages you open in Incognito aren’t saved in your history.")
            .textRole(.tiny)
            .foregroundStyle(SemanticColor.supporting.scheme.style)
            .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .listRowBackground(Color.clear)
      }
      Section {
        SettingToggle(.rockMode, isOn: services.binding(.incognitoRockMode))
      } footer: {
        Text("The eyes raise an eyebrow when you go Incognito.")
          .textRole(.tiny)
      }
    }
    .settingsChrome(SettingsPage.incognito.title)
  }
}
#endif
