#undef NDEBUG
#include <cassert>
#include <string>
#include <vector>

#include "ardia/desktop/ac_desktop_launch_links.h"

namespace links = ardia::desktop_launch_links;
using Strings = std::vector<std::string>;

namespace {

bool ChromiumReads(const std::string& argument) {
  return argument.starts_with("https://") || argument == "about:blank" || argument == "chrome://settings/";
}

void EveryOrderKeepsEachLinkOnceAndInPlace() {
  const Strings arguments = {"ardia://settings/tabs", "https://a/", "https://b/", "about:blank", "chrome://settings/",
                             "mailto:a@b.c"};
  size_t cases = 1;
  for (int place = 0; place < 4; ++place) cases *= arguments.size() + 1;
  for (size_t pick = 0; pick < cases; ++pick) {
    Strings given;
    for (size_t left = pick, place = 0; place < 4; ++place, left /= arguments.size() + 1) {
      if (const size_t at = left % (arguments.size() + 1)) given.push_back(arguments[at - 1]);
    }
    Strings read;
    Strings expected;
    bool unread = false;
    for (const std::string& argument : given) {
      if (ChromiumReads(argument)) read.push_back(argument);
      if (ChromiumReads(argument) || links::OpensInTheApp(argument)) expected.push_back(argument);
      unread |= argument.starts_with("mailto:");
    }
    Strings opened = links::InLaunchOrder(given, read);
    if (unread) {
      std::ranges::sort(opened);
      std::ranges::sort(expected);
    }
    assert(opened == expected);
  }
}

}

int main() {
  for (const char* link : {"ardia://settings", "ardia://settings/tabs", "ARDIA://Settings/Tabs", "ardia://history",
                           "ardia://settings/nowhere", "chrome://version", "chrome://settings/", "about:blank", "About:Blank"}) {
    assert(links::OpensInTheApp(link));
  }
  for (const char* link : {"", "ardia", "ardia:", "ardia://", "ardia:settings", "ardias://settings", "ardia://a b", "ardia://a\n",
                           " ardia://settings", "about:config", "about:blank#x", "https://ardia.dev/", "file:///ardia://settings",
                           "javascript:alert(1)", "data:text/html,x", "mailto:a@b.c", "settings/tabs"}) {
    assert(!links::OpensInTheApp(link));
  }
  assert(links::OpensInTheApp("ardia://" + std::string(links::kLinkBytes - 8, 'a')));
  assert(!links::OpensInTheApp("ardia://" + std::string(links::kLinkBytes - 7, 'a')));
  assert(links::InLaunchOrder({}, {}).empty());
  assert((links::InLaunchOrder({"page.html", "ardia://settings/tabs", "https://a/"}, {"file:///home/me/page.html", "https://a/"}) ==
          Strings{"file:///home/me/page.html", "ardia://settings/tabs", "https://a/"}));
  EveryOrderKeepsEachLinkOnceAndInPlace();
}
