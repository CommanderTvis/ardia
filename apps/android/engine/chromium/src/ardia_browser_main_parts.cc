#include "ardia/android/ardia_browser_main_parts.h"

#include "ardia/android/ardia_browser_context.h"
#include "base/memory/ref_counted_memory.h"
#include "content/public/browser/spare_render_process_host_manager.h"
#include "net/android/network_change_notifier_factory_android.h"
#include "net/base/net_module.h"
#include "net/grit/net_resources.h"
#include "ui/base/resource/resource_bundle.h"

namespace ardia {

namespace {

scoped_refptr<base::RefCountedMemory> PlatformResourceProvider(int key) {
  if (key == IDR_DIR_HEADER_HTML) {
    return ui::ResourceBundle::GetSharedInstance().LoadDataResourceBytes(
        IDR_DIR_HEADER_HTML);
  }
  return nullptr;
}

}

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
  net::NetModule::SetResourceProvider(PlatformResourceProvider);
  content::SpareRenderProcessHostManager::Get().WarmupSpare(
      browser_context_.get());
  return 0;
}

void ArdiaBrowserMainParts::PostMainMessageLoopRun() {
  off_the_record_browser_context_.reset();
  browser_context_.reset();
}

}
