from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[4]
PATCHES = REPO / 'engine/patches'
MONITOR = 'ui/views/input_protection/widget_stationarity_monitor.cc'

UPSTREAM = r"""
    return;
  }
  widget_observations_.AddObservation(&widget);
}

void WidgetStationarityMonitor::OnWidgetBoundsChanged(
    Widget* widget,
    const gfx::Rect& new_bounds) {
  NotifyStationaryStateChanged();
}

void WidgetStationarityMonitor::OnWidgetDestroying(Widget* widget) {
  widget_observations_.RemoveObservation(widget);
  NotifyStationaryStateChanged();
}

base::CallbackListSubscription
WidgetStationarityMonitor::RegisterStationarityChangedCallback(
    base::PassKey<InputEventActivationProtector>,
"""

FIXTURE = r"""
#include <cassert>
#include <set>

namespace gfx { struct Rect {}; }
struct Widget {
  bool visible = false;
  bool IsVisible() const { return visible; }
};
struct Observations {
  std::set<Widget*> sources;
  bool IsObservingSource(Widget* widget) const { return sources.contains(widget); }
  void AddObservation(Widget* widget) { sources.insert(widget); }
  void RemoveObservation(Widget* widget) { sources.erase(widget); }
};
struct WidgetObserver {
  virtual void OnWidgetVisibilityChanged(Widget*, bool) {}
};
struct WidgetStationarityMonitor : WidgetObserver {
  void TrackWidget(Widget& widget);
  void OnWidgetBoundsChanged(Widget* widget, const gfx::Rect& new_bounds);
  void OnWidgetDestroying(Widget* widget);
@VISIBILITY@
  void NotifyStationaryStateChanged() { ++waits; }
  int waits = 0;
  std::set<Widget*> never_shown_widgets_;
  Observations widget_observations_;
};

void WidgetStationarityMonitor::TrackWidget(Widget& widget) {
  if (widget_observations_.IsObservingSource(&widget)) {
@CODE@

int main() {
  WidgetStationarityMonitor monitor;
  Widget unshown;
  monitor.TrackWidget(unshown);
  monitor.OnWidgetBoundsChanged(&unshown, {});
  monitor.OnWidgetVisibilityChanged(&unshown, false);
  monitor.OnWidgetDestroying(&unshown);
  assert(monitor.waits == 0 && "a window that was never shown restarted a dialog's click wait");

  Widget page;
  monitor.TrackWidget(page);
  monitor.OnWidgetVisibilityChanged(&page, true);
  assert(monitor.waits == 1);
  monitor.OnWidgetBoundsChanged(&page, {});
  assert(monitor.waits == 2);
  monitor.OnWidgetVisibilityChanged(&page, false);
  monitor.OnWidgetDestroying(&page);
  assert(monitor.waits == 3);

  Widget shown{true};
  monitor.TrackWidget(shown);
  monitor.OnWidgetBoundsChanged(&shown, {});
  monitor.OnWidgetDestroying(&shown);
  assert(monitor.waits == 5);
}
"""


def linux_monitor():
    code = UPSTREAM.lstrip('\n')
    for step in (PATCHES / 'series').read_text().splitlines():
        fields = step.split()
        if len(fields) < 2 or fields[0] != 'chromium' or (fields[2:] and 'linux' not in fields[2].split(',')):
            continue
        patch = (PATCHES / fields[1]).read_text()
        if f'\n+++ b/{MONITOR}\n' not in patch:
            continue
        section = patch.split(f'\n+++ b/{MONITOR}\n')[1].split('\n--- a/')[0]
        for hunk in re.split(r'^@@[^\n]*\n', section, flags=re.M)[1:]:
            lines = [line for line in hunk.split('\n') if line]
            before = ''.join(line[1:] + '\n' for line in lines if line[0] in ' -')
            if code.count(before) != 1:
                raise AssertionError(f"{fields[1]} no longer applies to this test's copy of {MONITOR}")
            code = code.replace(before, ''.join(line[1:] + '\n' for line in lines if line[0] in ' +'))
    return code.split('base::CallbackListSubscription')[0]


def program_source():
    code = linux_monitor()
    declared = 'WidgetStationarityMonitor::OnWidgetVisibilityChanged(' in code
    visibility = '  void OnWidgetVisibilityChanged(Widget* widget, bool visible) override;' if declared else ''
    return FIXTURE.replace('@VISIBILITY@', visibility).replace('@CODE@', code)


class UnshownWindowsKeepDialogClicksTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which('clang++') or shutil.which('g++'), 'no C++ compiler')
    def test_only_a_window_that_was_shown_restarts_the_wait(self):
        with tempfile.TemporaryDirectory() as folder:
            source, program = Path(folder) / 'monitor.cc', Path(folder) / 'monitor'
            source.write_text(program_source())
            compiler = shutil.which('clang++') or shutil.which('g++')
            built = subprocess.run([compiler, '-std=c++20', '-Wall', '-Wextra', '-Werror', '-Wno-unused-parameter',
                                    str(source), '-o', str(program)], capture_output=True, text=True, timeout=120)
            self.assertEqual(built.returncode, 0, built.stderr)
            ran = subprocess.run([str(program)], capture_output=True, text=True, timeout=60)
            self.assertEqual(ran.returncode, 0, ran.stderr)


if __name__ == '__main__':
    unittest.main()
