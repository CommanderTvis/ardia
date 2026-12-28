#include "mac_discard_veto_stubs.h"

#include <cstdio>
#include <vector>

#include "content/browser/renderer_host/ardia_live_connection.cc"
#include "ardia/core/ac_discard_veto.mm"

namespace performance_manager::policies {
bool (*g_ardia_keeps_page)(const PageNode* page_node) = nullptr;
bool (*g_ardia_memory_saver_keeps_page)(const PageNode* page_node) = nullptr;
}

namespace ardiacore {
int g_rearms = 0;
void CountForApp(EngineCount count) {
  if (count == EngineCount::kMemorySaverKeptPageRearm) {
    ++g_rearms;
  }
}
}

namespace {

using ardiacore::DiscardVeto;
using Vetoes = std::vector<DiscardVeto>;

int failures = 0;
const char* current_case = "";

#define CHECK(condition)                                                        \
  do {                                                                          \
    if (!(condition)) {                                                         \
      std::printf("FAIL %s: line %d: %s\n", current_case, __LINE__, #condition); \
      ++failures;                                                               \
    }                                                                           \
  } while (0)

struct Tab {
  content::BrowserContext profile;
  content::WebContents contents;
  content::RenderFrameHost subframe;
  performance_manager::PageNode page;
  performance_manager::FrameNode main;
  performance_manager::FrameNode nested;
  download::DownloadItem download;

  Tab() {
    contents.browser_context = &profile;
    contents.main_frame.children.push_back(&subframe);
    page.contents = &contents;
    page.main_frames.push_back(&main);
    main.children.push_back(&nested);
    download.web_contents = &contents;
    ardiacore::InstallDiscardVeto();
  }

  ~Tab() { ardiacore::SetCliHeldTabs({}); }

  Vetoes Keeps() { return ardiacore::DiscardVetoesFor(&contents, &page); }
  bool AskedByChrome() { return performance_manager::policies::g_ardia_keeps_page(&page); }
  bool AskedByMemorySaver() { return performance_manager::policies::g_ardia_memory_saver_keeps_page(&page); }

  void PostDocument() {
    content::NavigationHandle handle;
    handle.post = true;
    handle.frame = &contents.main_frame;
    ardiacore::NotePostedDocument(&handle);
  }
  void StartDownload() {
    download.state = download::DownloadItem::IN_PROGRESS;
    profile.manager.items.push_back(&download);
  }
  void HoldForCli() {
    ardiacore::SetCliHeldTabs({{&contents, base::Time::Now() + base::Seconds(60), false}});
  }
  void LeavePage() {
    contents.main_frame.document_data.clear();
    contents.main_frame.before_unload = false;
  }
};

void APageWithNoHandlerIsNeverKeptByTheHandlerVeto() {
  current_case = "a page with no beforeunload handler is not kept, used or not";
  Tab tab;
  CHECK(tab.Keeps().empty());
  tab.main.had_user_activation = true;
  CHECK(tab.Keeps().empty());
  CHECK(!tab.AskedByChrome());
}

void LiveWorkKeepsTheTabUntilItEnds() {
  current_case = "independent live signals in an untouched page";
  using Feature = content::RenderFrameHost::Feature;
  Tab tab;
  for (auto* frame : {&tab.contents.main_frame, &tab.subframe}) {
    for (Feature feature : {Feature::kWebSocket, Feature::kWebSocketSticky,
                            Feature::kWebTransport, Feature::kWebTransportSticky,
                            Feature::kOutstandingNetworkRequestDirectSocket}) {
      for (unsigned mask = 0; mask < 32; ++mask) {
        frame->before_unload = mask & 1;
        tab.page.uses_web_rtc = mask & 2;
        frame->features.values = {Feature::kWebRTCSticky};
        if (mask & 4) {
          frame->features.values.push_back(feature);
        }
        tab.page.web_lock = mask & 8;
        tab.page.indexed_db_lock = mask & 16;
        Vetoes expected;
        for (auto [bit, code] : {std::pair{1, 101}, {2, 104}, {4, 106}, {8, 107}, {16, 108}}) {
          if (mask & bit) {
            expected.push_back(static_cast<DiscardVeto>(code));
          }
        }
        CHECK(tab.Keeps() == expected);
        CHECK(tab.AskedByChrome() == (mask != 0));
        CHECK(tab.AskedByMemorySaver() == (mask != 0));
      }
      frame->live = false;
      tab.page.uses_web_rtc = tab.page.web_lock = tab.page.indexed_db_lock = false;
      CHECK(tab.Keeps().empty());
      frame->live = true;
      frame->before_unload = false;
      frame->features.values.clear();
      CHECK(!tab.AskedByChrome());
      CHECK(!tab.AskedByMemorySaver());
    }
  }
}

void AHandlerOnAPageThePersonUsedKeepsIt() {
  current_case = "a handler on a page that had a user activation keeps it as 101, for Chrome and for Memory Saver";
  Tab tab;
  tab.contents.main_frame.before_unload = true;
  tab.main.had_user_activation = true;
  CHECK((tab.Keeps() == Vetoes{DiscardVeto::kBeforeUnload}));
  CHECK(static_cast<int>(DiscardVeto::kBeforeUnload) == 101);
  CHECK(tab.AskedByChrome());
  const int rearms = ardiacore::g_rearms;
  CHECK(tab.AskedByMemorySaver());
  CHECK(ardiacore::g_rearms == rearms + 1);
}

void AnyFrameOfThePageCanHoldTheHandlerOrTheActivation() {
  current_case = "the handler and the activation may be in different frames of the same page";
  Tab handler_below;
  handler_below.subframe.before_unload = true;
  CHECK((handler_below.Keeps() == Vetoes{DiscardVeto::kBeforeUnload}));
  handler_below.main.had_user_activation = true;
  CHECK((handler_below.Keeps() == Vetoes{DiscardVeto::kBeforeUnload}));

  Tab used_below;
  used_below.contents.main_frame.before_unload = true;
  used_below.nested.had_user_activation = true;
  CHECK((used_below.Keeps() == Vetoes{DiscardVeto::kBeforeUnload}));
}

void AHandlerInAFrameThatIsNotLiveKeepsNothing() {
  current_case = "a handler in a frame that is not live keeps nothing, used or not";
  Tab tab;
  tab.contents.main_frame.before_unload = true;
  tab.contents.main_frame.live = false;
  tab.main.had_user_activation = true;
  CHECK(tab.Keeps().empty());
}

void FrameVetoesSurviveMissingGraphData() {
  current_case = "live frames still report their own vetoes without graph data";
  Tab tab;
  tab.contents.main_frame.before_unload = true;
  tab.subframe.features.values = {content::RenderFrameHost::Feature::kWebSocket};
  CHECK((ardiacore::DiscardVetoesFor(&tab.contents, nullptr) ==
         Vetoes{DiscardVeto::kBeforeUnload, DiscardVeto::kLiveConnection}));
  {
    ardiacore::ScopedDiscardVetoBypass bypass;
    CHECK(!tab.AskedByChrome());
    CHECK(!tab.AskedByMemorySaver());
  }
  CHECK(tab.AskedByChrome());
}

void TheSharedConnectionCheckStillIncludesWebRTCByDefault() {
  current_case = "freeze and the other desktop hosts keep their original WebRTC coverage";
  using Feature = content::RenderFrameHost::Feature;
  Tab tab;
  for (auto feature : {Feature::kWebRTC, Feature::kWebRTCSticky}) {
    tab.subframe.features.values = {feature};
    CHECK(content::ArdiaFrameHasLiveConnection(&tab.subframe));
    CHECK(tab.Keeps().empty());
  }
}

void TheOtherKeepsDoNotDependOnUserActivation() {
  current_case = "a posted document, a download, a CLI hold and a live WebRTC peer keep an untouched page";
  Tab tab;
  tab.PostDocument();
  CHECK((tab.Keeps() == Vetoes{DiscardVeto::kPostedDocument}));
  tab.StartDownload();
  CHECK((tab.Keeps() == Vetoes{DiscardVeto::kPostedDocument, DiscardVeto::kDownload}));
  tab.contents.main_frame.before_unload = true;
  tab.HoldForCli();
  CHECK((tab.Keeps() == Vetoes{DiscardVeto::kPostedDocument, DiscardVeto::kBeforeUnload, DiscardVeto::kDownload,
                                DiscardVeto::kCliHold}));
  tab.page.uses_web_rtc = true;
  CHECK((tab.Keeps() == Vetoes{DiscardVeto::kPostedDocument, DiscardVeto::kBeforeUnload, DiscardVeto::kDownload,
                                DiscardVeto::kCliHold, DiscardVeto::kLiveWebRTC}));
  CHECK(tab.AskedByChrome());
  CHECK(tab.AskedByMemorySaver());

  tab.main.had_user_activation = true;
  CHECK((tab.Keeps() == Vetoes{DiscardVeto::kPostedDocument, DiscardVeto::kBeforeUnload, DiscardVeto::kDownload,
                                DiscardVeto::kCliHold, DiscardVeto::kLiveWebRTC}));
}

void PassSeconds(int64_t seconds) {
  base::g_clock_microseconds += base::Seconds(seconds).microseconds();
}

void AHandlerOutlastsAnExpiredHold() {
  current_case = "a handler on a page the CLI held keeps it after the hold ran out, untouched or not";
  Tab tab;
  tab.contents.main_frame.before_unload = true;
  tab.HoldForCli();
  CHECK((tab.Keeps() == Vetoes{DiscardVeto::kBeforeUnload, DiscardVeto::kCliHold}));
  PassSeconds(61);
  CHECK((tab.Keeps() == Vetoes{DiscardVeto::kBeforeUnload}));
  CHECK(tab.AskedByChrome());
  CHECK(tab.AskedByMemorySaver());
}

void AHandlerOutlastsAReleasedHold() {
  current_case = "a handler on a page the CLI released keeps it";
  Tab tab;
  tab.contents.main_frame.before_unload = true;
  tab.HoldForCli();
  ardiacore::SetCliHeldTabs({});
  CHECK((tab.Keeps() == Vetoes{DiscardVeto::kBeforeUnload}));
}

void AHandlerOnANewDocumentOutlastsAReleasedHold() {
  current_case = "a new document with a handler stays awake when a hold ends";
  Tab tab;
  tab.HoldForCli();
  tab.LeavePage();
  tab.contents.main_frame.before_unload = true;
  ardiacore::SetCliHeldTabs({});
  CHECK((tab.Keeps() == Vetoes{DiscardVeto::kBeforeUnload}));
}

void ThePageAfterTheOneTheCliHeldStartsAfresh() {
  current_case = "navigation clears the old handler";
  Tab tab;
  tab.contents.main_frame.before_unload = true;
  tab.HoldForCli();
  ardiacore::SetCliHeldTabs({});
  tab.LeavePage();
  CHECK(tab.Keeps().empty());
  CHECK(!tab.AskedByChrome());
}

void APageWithoutAHandlerTheCliHeldMaySleepAfterTheHold() {
  current_case = "a page without a handler is kept by the hold only";
  Tab tab;
  tab.HoldForCli();
  CHECK((tab.Keeps() == Vetoes{DiscardVeto::kCliHold}));
  PassSeconds(61);
  CHECK(tab.Keeps().empty());
}

void AHoldOnOneTabMarksNoOther() {
  current_case = "a hold on one tab leaves another tab's untouched page alone";
  Tab held;
  held.HoldForCli();
  Tab other;
  other.contents.main_frame.before_unload = true;
  CHECK((other.Keeps() == Vetoes{DiscardVeto::kBeforeUnload}));
}

void ATabThatIsGoneIsNotMarked() {
  current_case = "a tab that is being destroyed is neither held nor marked";
  Tab tab;
  tab.contents.main_frame.before_unload = true;
  tab.contents.being_destroyed = true;
  tab.HoldForCli();
  CHECK((tab.Keeps() == Vetoes{DiscardVeto::kBeforeUnload}));
}

void ADownloadThatEndedOrBelongsToAnotherTabKeepsNothing() {
  current_case = "a finished download, or another tab's, keeps nothing";
  Tab tab;
  tab.download.state = download::DownloadItem::COMPLETE;
  tab.profile.manager.items.push_back(&tab.download);
  CHECK(tab.Keeps().empty());
  Tab other;
  other.download.web_contents = &other.contents;
  tab.profile.manager.items.clear();
  tab.profile.manager.items.push_back(&other.download);
  CHECK(tab.Keeps().empty());
}

}

int main() {
  APageWithNoHandlerIsNeverKeptByTheHandlerVeto();
  LiveWorkKeepsTheTabUntilItEnds();
  AHandlerOnAPageThePersonUsedKeepsIt();
  AnyFrameOfThePageCanHoldTheHandlerOrTheActivation();
  AHandlerInAFrameThatIsNotLiveKeepsNothing();
  FrameVetoesSurviveMissingGraphData();
  TheSharedConnectionCheckStillIncludesWebRTCByDefault();
  TheOtherKeepsDoNotDependOnUserActivation();
  AHandlerOutlastsAnExpiredHold();
  AHandlerOutlastsAReleasedHold();
  AHandlerOnANewDocumentOutlastsAReleasedHold();
  ThePageAfterTheOneTheCliHeldStartsAfresh();
  APageWithoutAHandlerTheCliHeldMaySleepAfterTheHold();
  AHoldOnOneTabMarksNoOther();
  ATabThatIsGoneIsNotMarked();
  ADownloadThatEndedOrBelongsToAnotherTabKeepsNothing();
  if (failures) {
    std::printf("%d failure(s)\n", failures);
    return 1;
  }
  std::printf("mac discard veto scenarios passed\n");
  return 0;
}
