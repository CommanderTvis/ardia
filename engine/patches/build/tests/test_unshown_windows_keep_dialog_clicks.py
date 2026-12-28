from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[4]
PATCHES = REPO / 'engine/patches'
MONITOR = 'ui/views/input_protection/widget_stationarity_monitor'

RAW_PTR = """
template <class T, int Traits = 0>
using raw_ptr = T*;
constexpr int SetExperimental = 0;
"""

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
@INCLUDES@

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
@MEMBERS@
  void NotifyStationaryStateChanged() { ++waits; }
  int waits = 0;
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


def linux_hunks(path):
    for step in (PATCHES / 'series').read_text().splitlines():
        fields = step.split()
        if len(fields) < 2 or fields[0] != 'chromium' or (fields[2:] and 'linux' not in fields[2].split(',')):
            continue
        patch = (PATCHES / fields[1]).read_text()
        if f'\n+++ b/{path}\n' not in patch:
            continue
        section = patch.split(f'\n+++ b/{path}\n')[1].split('\n--- a/')[0]
        for hunk in re.split(r'^@@[^\n]*\n', section, flags=re.M)[1:]:
            yield fields[1], [line for line in hunk.split('\n') if line]


def linux_monitor():
    code = UPSTREAM.lstrip('\n')
    for name, lines in linux_hunks(MONITOR + '.cc'):
        before = ''.join(line[1:] + '\n' for line in lines if line[0] in ' -')
        if code.count(before) != 1:
            raise AssertionError(f"{name} no longer applies to this test's copy of {MONITOR}.cc")
        code = code.replace(before, ''.join(line[1:] + '\n' for line in lines if line[0] in ' +'))
    return code.split('base::CallbackListSubscription')[0]


def program_source():
    added = [line[1:] for _, lines in linux_hunks(MONITOR + '.h') for line in lines if line[0] == '+']
    includes = '\n'.join(line for line in added if line.startswith('#include'))
    members = '\n'.join(line for line in added if not line.startswith('#include'))
    return FIXTURE.replace('@INCLUDES@', includes).replace('@MEMBERS@', members).replace('@CODE@', linux_monitor())


class UnshownWindowsKeepDialogClicksTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which('clang++') or shutil.which('g++'), 'no C++ compiler')
    def test_only_a_window_that_was_shown_restarts_the_wait(self):
        with tempfile.TemporaryDirectory() as folder:
            source, program = Path(folder) / 'monitor.cc', Path(folder) / 'monitor'
            source.write_text(program_source())
            stub = Path(folder) / 'base/memory/raw_ptr.h'
            stub.parent.mkdir(parents=True)
            stub.write_text(RAW_PTR)
            compiler = shutil.which('clang++') or shutil.which('g++')
            built = subprocess.run([compiler, '-std=c++20', '-Wall', '-Wextra', '-Werror', '-Wno-unused-parameter',
                                    '-I', folder, str(source), '-o', str(program)], capture_output=True, text=True, timeout=120)
            self.assertEqual(built.returncode, 0, built.stderr)
            ran = subprocess.run([str(program)], capture_output=True, text=True, timeout=60)
            self.assertEqual(ran.returncode, 0, ran.stderr)


if __name__ == '__main__':
    unittest.main()
