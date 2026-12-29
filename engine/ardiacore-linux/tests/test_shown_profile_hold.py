import pathlib
import tempfile
import unittest

from support import LINUX, compile_and_run, method

HOST = (LINUX / 'ac_linux_app_host.cc').read_text()

HARNESS = r'''
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

void Check(bool passed, const char* failure) {
  if (!passed) {
    std::puts(failure);
    std::exit(1);
  }
}

struct Profile {
  int keep_alives = 0;
  bool private_session = false;
  bool shutting_down = false;
  bool deleting = false;
  bool IsOffTheRecord() const { return private_session; }
  bool ShutdownStarted() const { return shutting_down; }
  const Profile* GetPath() const { return this; }
};
namespace ardia { bool IsProfileDeletionPending(const Profile* path) { return path->deleting; } }
struct BrowserProcess {
  bool quitting = false;
  bool IsShuttingDown() const { return quitting; }
} process;
BrowserProcess* g_browser_process = &process;
enum class ProfileKeepAliveOrigin { kBrowserWindow };
struct ScopedProfileKeepAlive {
  explicit ScopedProfileKeepAlive(Profile* profile) : profile_(profile) { ++profile_->keep_alives; }
  ~ScopedProfileKeepAlive() { --profile_->keep_alives; }
  static std::unique_ptr<ScopedProfileKeepAlive> TryAcquire(Profile* profile, ProfileKeepAliveOrigin) {
    return std::make_unique<ScopedProfileKeepAlive>(profile);
  }
  const Profile* profile() const { return profile_; }
  Profile* profile_;
};
namespace linux_app { bool IsHiddenParent(uint64_t window) { return window >= 100; } }
struct AttachedWindows {
  std::set<uint64_t> windows{1, 2, 100};
  bool Contains(uint64_t window) const { return windows.contains(window); }
};

namespace base {
struct DictValue {
  std::string error;
  std::optional<bool> FindBool(std::string_view) const { return std::nullopt; }
  std::optional<double> FindDouble(std::string_view) const { return std::nullopt; }
};
}
std::string StringArg(const base::DictValue&, std::string_view) { return "tab"; }
base::DictValue OkDict() { return {}; }
base::DictValue ErrorDict(const char* error) { return {error}; }
namespace content {
enum class Visibility { VISIBLE };
struct WebContents { void UpdateWebContentsVisibility(Visibility) {} };
}
struct TabStripModel {
  static constexpr int kNoTab = -1;
  int GetIndexOfWebContents(content::WebContents*) const { return 0; }
  int active_index() const { return 0; }
  void ActivateTabAt(int) {}
};
namespace ui {
struct BaseWindow {
  bool IsVisible() const { return true; }
  void ShowInactive() {}
};
}
struct Browser {
  explicit Browser(Profile* shown) : profile(shown), own(shown) {}
  Profile* profile;
  ScopedProfileKeepAlive own;
  content::WebContents contents;
  TabStripModel model;
  ui::BaseWindow window;
  Profile* GetProfile() { return profile; }
  TabStripModel* GetTabStripModel() { return &model; }
  ui::BaseWindow* GetWindow() { return &window; }
};
struct PageWindow { void SetPagePaused(bool) {} };
PageWindow* PageWindowHost(Browser*) { return nullptr; }
struct FrameRect { int width = 0; int height = 0; };
std::optional<FrameRect> ScaleFrameRect(double, double, double, double, bool, double) { return std::nullopt; }
double DeviceScaleForBrowser(Browser*) { return 1; }
uint32_t X11WindowOf(Browser*) { return 7; }
bool IsRunningOnWayland() { return false; }
void* WaylandPageSurfaceOf(Browser*) { return nullptr; }
bool WaylandPageAttachedTo(Browser*, uint64_t) { return false; }
void SetWaylandPageKeyboard(Browser*, bool) {}
namespace ardia::desktop { void EndExtensionPopupOfMovedTab(Browser*) {} }
namespace performance_manager {
struct PageLiveStateDecorator { static void SetIsActiveTab(content::WebContents*, bool) {} };
}
struct KeyboardPages { bool Wants(uint64_t, uint64_t) const { return false; } };
struct ExtensionWindows {
  void TabShown(uint64_t, content::WebContents*) {}
  void TabPlaced(const std::string&) {}
};

struct Host {
  struct HostedBrowser {
    uint64_t parent = 0;
    std::string shown;
    FrameRect place;
    bool app_owned_placement = false;
    bool drawn_for_cli_hold = false;
  };
  AttachedWindows attached_windows_;
  KeyboardPages wanted_keyboard_pages_;
  ExtensionWindows extension_windows_;
  Browser* open_tab = nullptr;
  std::map<Browser*, HostedBrowser> hosted_;
  std::map<Profile*, std::string> profile_names_;
  std::map<uint64_t, std::unique_ptr<ScopedProfileKeepAlive>> shown_profiles_;
  content::WebContents* FindTab(const std::string&) { return open_tab ? &open_tab->contents : nullptr; }
  Browser* BrowserOf(content::WebContents*) { return open_tab; }
  void HidePage(Browser*, HostedBrowser&, bool) {}
  bool AppAttachedPage(Browser*, uint64_t) { return true; }
  bool PlacePage(uint32_t, uint64_t, const FrameRect&, Browser*, bool) { return true; }
  void ApplyPlacement(Browser*, HostedBrowser&, uint64_t) {}
  void ApplyPageHoles(Browser*, HostedBrowser&, const base::DictValue&) {}
  void NoteShownTabLeft(Browser*, content::WebContents*) {}
  void NoteAppTabLeftForAutoPictureInPicture(content::WebContents*) {}
  void NoteAppTabReturnedForAutoPictureInPicture(content::WebContents*, bool) {}
  void NoteTabInShownSlot(content::WebContents*) {}
  std::optional<bool> ShownByHost(content::WebContents*) { return std::nullopt; }
  void NoteTabShownByHost(content::WebContents*, bool) {}
@METHODS@
};

void ShowThenCloseLastTab(Host& host, uint64_t window, Profile& profile) {
  Browser browser(&profile);
  host.hosted_[&browser];
  host.open_tab = &browser;
  Check(host.ShowTab({}, window).error.empty(), "the tab was not shown");
  host.hosted_.erase(&browser);
  host.open_tab = nullptr;
}

int main() {
  Profile work, home, hidden, unattached, private_profile, dying, late;
  Host host;
  ShowThenCloseLastTab(host, 1, work);
  Check(work.keep_alives == 1, "the profile was unloaded when its last tab closed");
  ShowThenCloseLastTab(host, 1, work);
  ShowThenCloseLastTab(host, 2, work);
  Check(work.keep_alives == 2, "each window holds the profile it shows once");
  ShowThenCloseLastTab(host, 1, home);
  Check(work.keep_alives == 1 && home.keep_alives == 1, "a window kept the profile it left");

  work.deleting = true;
  host.ForgetProfile(&work);
  Check(work.keep_alives == 0 && home.keep_alives == 1, "a deleted profile is still held");
  ShowThenCloseLastTab(host, 2, work);
  Check(work.keep_alives == 0, "a profile being deleted was held again");

  private_profile.private_session = true;
  dying.shutting_down = true;
  ShowThenCloseLastTab(host, 100, hidden);
  ShowThenCloseLastTab(host, 3, unattached);
  ShowThenCloseLastTab(host, 2, private_profile);
  ShowThenCloseLastTab(host, 2, dying);
  process.quitting = true;
  ShowThenCloseLastTab(host, 2, late);
  Check(hidden.keep_alives + unattached.keep_alives + private_profile.keep_alives + dying.keep_alives +
            late.keep_alives == 0, "a profile that must not be held is held");
  std::puts("ok");
}
'''


class ShownProfileHoldTest(unittest.TestCase):
    def test_closing_a_windows_last_tab_leaves_its_profile_loaded(self):
        methods = '\n'.join(method(HOST, signature) for signature in (
            'base::DictValue ShowTab(const base::DictValue& args, uint64_t parent)',
            'void ForgetProfile(Profile* profile)',
            'void HoldShownProfile(uint64_t window, Profile* profile)',
            'void ReleaseShownProfile(const Profile* profile)') if signature in HOST)
        with tempfile.TemporaryDirectory() as folder:
            source = pathlib.Path(folder) / 'hold.cc'
            source.write_text(HARNESS.replace('@METHODS@', methods))
            self.assertEqual(compile_and_run(self, 'shown-profile-hold', [source]), 'ok\n')

    def test_detaching_a_window_drops_its_hold(self):
        self.assertIn('shown_profiles_.extract(window_handle);', method(HOST, 'void DetachWindow(uint64_t window_handle)'))


if __name__ == '__main__':
    unittest.main()
