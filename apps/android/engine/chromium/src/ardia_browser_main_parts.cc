#include "ardia/android/ardia_browser_main_parts.h"

#include "ardia/android/ardia_browser_context.h"
#include "base/time/time.h"
#include "content/public/browser/spare_render_process_host_manager.h"
#include "net/android/network_change_notifier_factory_android.h"

namespace ardia {

ArdiaBrowserMainParts::ArdiaBrowserMainParts() = default;
ArdiaBrowserMainParts::~ArdiaBrowserMainParts() = default;

int ArdiaBrowserMainParts::PreEarlyInitialization() {
  net::NetworkChangeNotifier::SetFactory(
      new net::NetworkChangeNotifierFactoryAndroid());
  return 0;
}

int ArdiaBrowserMainParts::PreMainMessageLoopRun() {
  browser_context_ = std::make_unique<ArdiaBrowserContext>(false);
  off_the_record_browser_context_ = std::make_unique<ArdiaBrowserContext>(true);
  content::SpareRenderProcessHostManager::Get().WarmupSpare(
      browser_context_.get());
  return 0;
}

void ArdiaBrowserMainParts::PostMainMessageLoopRun() {
  off_the_record_browser_context_.reset();
  browser_context_.reset();
}

}
