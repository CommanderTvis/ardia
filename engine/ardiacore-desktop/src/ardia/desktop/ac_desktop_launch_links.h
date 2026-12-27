#ifndef ARDIA_DESKTOP_AC_DESKTOP_LAUNCH_LINKS_H_
#define ARDIA_DESKTOP_AC_DESKTOP_LAUNCH_LINKS_H_

#include <algorithm>
#include <cstddef>
#include <iterator>
#include <string>
#include <string_view>
#include <vector>

namespace ardia::desktop_launch_links {

inline constexpr size_t kLinkBytes = 32 * 1024;

inline bool StartsWithIgnoringCase(std::string_view text, std::string_view lowercase) {
  return text.size() >= lowercase.size() &&
         std::ranges::equal(text.substr(0, lowercase.size()), lowercase, [](char given, char wanted) {
           return (given >= 'A' && given <= 'Z' ? static_cast<char>(given - 'A' + 'a') : given) == wanted;
         });
}

inline bool OpensInTheApp(std::string_view link) {
  const bool printable = std::ranges::none_of(link, [](char c) {
    const unsigned char byte = static_cast<unsigned char>(c);
    return byte <= 0x20 || byte == 0x7f;
  });
  if (!printable || link.size() > kLinkBytes) return false;
  constexpr std::string_view kBlank = "about:blank";
  if (link.size() == kBlank.size() && StartsWithIgnoringCase(link, kBlank)) return true;
  for (const std::string_view scheme : {"ardia://", "chrome://"}) {
    if (link.size() > scheme.size() && StartsWithIgnoringCase(link, scheme)) return true;
  }
  return false;
}

inline std::vector<std::string> InLaunchOrder(const std::vector<std::string>& arguments,
                                              const std::vector<std::string>& chromium_reads) {
  std::vector<std::string> links;
  auto read = chromium_reads.begin();
  for (const std::string& argument : arguments) {
    if (OpensInTheApp(argument)) {
      links.push_back(argument);
      continue;
    }
    while (read != chromium_reads.end() && OpensInTheApp(*read)) ++read;
    if (read != chromium_reads.end()) links.push_back(*read++);
  }
  std::copy_if(read, chromium_reads.end(), std::back_inserter(links),
               [](const std::string& link) { return !OpensInTheApp(link); });
  return links;
}

}

#endif
