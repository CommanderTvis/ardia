from pathlib import Path
import os
import re
import shutil
import subprocess
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[4]
SERIES = REPO / 'engine/patches/series'
ENV = REPO / 'engine/patches/build/env.sh'
SOURCE = 'third_party/blink/renderer/core/layout/layout_media.cc'
CHROMIUM = '159.0.8154.112'
COMPILER = shutil.which('clang++') or shutil.which('g++')

UPSTREAM = r'''#include "third_party/blink/renderer/core/layout/layout_media.h"
#include "third_party/blink/public/mojom/scroll/scrollbar_mode.mojom-blink.h"
#include "third_party/blink/renderer/core/frame/local_frame.h"
#include "third_party/blink/renderer/core/frame/local_frame_view.h"
#include "third_party/blink/renderer/core/frame/visual_viewport.h"
#include "third_party/blink/renderer/core/html/media/html_media_element.h"
#include "third_party/blink/renderer/core/html/media/media_controls.h"
#include "third_party/blink/renderer/core/layout/layout_view.h"
#include "third_party/blink/renderer/core/page/page.h"

namespace blink {

LayoutUnit LayoutMedia::ComputePanelWidth(
    const PhysicalRect& media_rect) const {
  NOT_DESTROYED();
  // TODO(mlamouri): we don't know if the main frame has an horizontal scrollbar
  // if it is out of process. See https://crbug.com/662480
  if (GetDocument().GetPage()->MainFrame()->IsRemoteFrame())
    return media_rect.Width();

  // TODO(foolip): when going fullscreen, the animation sometimes does not clear
  // up properly and the last `absoluteXOffset` received is incorrect. This is
  // a shortcut that we could ideally avoid. See https://crbug.com/663680
  if (MediaElement() && MediaElement()->IsFullscreen())
    return media_rect.Width();

  Page* page = GetDocument().GetPage();
  LocalFrame* main_frame = page->DeprecatedLocalMainFrame();
  LocalFrameView* page_view = main_frame ? main_frame->View() : nullptr;
  if (!main_frame || !page_view || !page_view->GetLayoutView())
    return media_rect.Width();

  // If the main frame can have a scrollbar, we'll never be cut off.
  // TODO(crbug.com/771379): Once we no longer assume that the video is in the
  // main frame for the visibility calculation below, we will only care about
  // the video's frame's scrollbar check below.
  mojom::blink::ScrollbarMode h_mode, v_mode;
  page_view->GetLayoutView()->CalculateScrollbarModes(h_mode, v_mode);
  if (h_mode != mojom::blink::ScrollbarMode::kAlwaysOff)
    return media_rect.Width();

  // If the video's frame (can be different from main frame if video is in an
  // iframe) can have a scrollbar, we'll never be cut off.
  LocalFrame* media_frame = GetFrame();
  LocalFrameView* media_page_view = media_frame ? media_frame->View() : nullptr;
  if (media_page_view && media_page_view->GetLayoutView()) {
    media_page_view->GetLayoutView()->CalculateScrollbarModes(h_mode, v_mode);
    if (h_mode != mojom::blink::ScrollbarMode::kAlwaysOff)
      return media_rect.Width();
  }

  // TODO(crbug.com/771379): This code assumes the video is in the main frame.
  // On desktop, this will include scrollbars when they stay visible.
  const LayoutUnit visible_width(page->GetVisualViewport().VisibleWidth());
  // The bottom left corner of the video.
  const gfx::PointF bottom_left_point(
      LocalToAbsolutePoint(gfx::PointF(media_rect.X(), media_rect.Bottom()),
                           {MapCoordinatesMode::kTraverseDocumentBoundaries}));
  // The bottom right corner of the video.
  const gfx::PointF bottom_right_point(
      LocalToAbsolutePoint(gfx::PointF(media_rect.Right(), media_rect.Bottom()),
                           {MapCoordinatesMode::kTraverseDocumentBoundaries}));

  const bool bottom_left_corner_visible = bottom_left_point.x() < visible_width;
  const bool bottom_right_corner_visible =
      bottom_right_point.x() < visible_width;

  // If both corners are visible, then we can see the whole panel.
  if (bottom_left_corner_visible && bottom_right_corner_visible)
    return media_rect.Width();

  // TODO(crbug.com/771379): Should we return zero here?
  // If neither corner is visible, use the whole length.
  if (!bottom_left_corner_visible && !bottom_right_corner_visible)
    return media_rect.Width();

  // TODO(crbug.com/771379): Right now, LayoutMedia will assume that the panel
  // will start at the bottom left corner, so if the bottom right corner is
  // showing, we'll need to set the panel width to the width of the video.
  // However, in an ideal world, if the bottom right corner is showing and the
  // bottom left corner is not, we'd shorten the panel *and* shift it towards
  // the bottom right corner (this can happen when the video has been rotated).
  if (bottom_right_corner_visible)
    return media_rect.Width();

  // One corner is within the visible viewport, while the other is outside of
  // it, so we know that the panel will cross the right edge of the page, so
  // we'll calculate the point where the panel intersects the right edge of the
  // page and then calculate the visible width of the panel from the distance
  // between the visible point and the edge intersection point.
  const float slope = (bottom_right_point.y() - bottom_left_point.y()) /
                      (bottom_right_point.x() - bottom_left_point.x());
  const float edge_intersection_y =
      bottom_left_point.y() + ((visible_width - bottom_left_point.x()) * slope);

  const gfx::PointF edge_intersection_point(visible_width, edge_intersection_y);

  // Calculate difference.
  return LayoutUnit((edge_intersection_point - bottom_left_point).Length());
}

}  // namespace blink
'''

BEFORE = r'''#include <cmath>
#include <cstdio>

#define NOT_DESTROYED()

namespace gfx {
struct PointF {
  PointF(float x, float y) : x_(x), y_(y) {}
  float x() const { return x_; }
  float y() const { return y_; }
  float Length() const { return std::hypot(x_, y_); }
  float x_, y_;
};
PointF operator-(const PointF& a, const PointF& b) { return {a.x_ - b.x_, a.y_ - b.y_}; }
}

namespace blink {
struct LayoutUnit {
  explicit LayoutUnit(float v) : value(v) {}
  operator float() const { return value; }
  float value;
};
struct PhysicalRect {
  float width;
  LayoutUnit X() const { return LayoutUnit(0); }
  LayoutUnit Right() const { return LayoutUnit(width); }
  LayoutUnit Bottom() const { return LayoutUnit(315); }
  LayoutUnit Width() const { return LayoutUnit(width); }
};
namespace mojom::blink {
enum class ScrollbarMode { kAuto, kAlwaysOff };
}
enum class MapCoordinatesMode { kTraverseDocumentBoundaries };
struct LayoutView {
  void CalculateScrollbarModes(mojom::blink::ScrollbarMode& h, mojom::blink::ScrollbarMode& v) const {
    h = v = mojom::blink::ScrollbarMode::kAlwaysOff;
  }
};
struct PaintLayerScrollableArea {
  int width;
  int VisibleWidth() const { return width; }
};
struct VisualViewport {
  int width;
  int VisibleWidth() const { return width; }
};
struct LocalFrameView {
  PaintLayerScrollableArea* layout;
  LayoutView view;
  LayoutView* GetLayoutView() { return &view; }
  PaintLayerScrollableArea* LayoutViewport() const { return layout; }
};
struct LocalFrame {
  LocalFrameView* view;
  LocalFrameView* View() const { return view; }
  bool IsRemoteFrame() const { return false; }
};
struct Page {
  VisualViewport visual;
  LocalFrame* frame;
  LocalFrame* MainFrame() { return frame; }
  LocalFrame* DeprecatedLocalMainFrame() { return frame; }
  VisualViewport& GetVisualViewport() { return visual; }
};
struct Document {
  Page* page;
  Page* GetPage() const { return page; }
};
struct HTMLMediaElement {
  bool IsFullscreen() const { return false; }
};
struct LayoutMedia {
  Document* document;
  LocalFrame* frame;
  HTMLMediaElement* element;
  float document_x;
  Document& GetDocument() const { return *document; }
  LocalFrame* GetFrame() const { return frame; }
  HTMLMediaElement* MediaElement() const { return element; }
  gfx::PointF LocalToAbsolutePoint(gfx::PointF point, MapCoordinatesMode) const {
    return {point.x() + document_x, point.y()};
  }
  LayoutUnit ComputePanelWidth(const PhysicalRect&) const;
};
}
'''

AFTER = r'''
float Panel(float document_x, float scale, bool has_layout_viewport = true) {
  using namespace blink;
  PaintLayerScrollableArea layout{991};
  LocalFrameView view{has_layout_viewport ? &layout : nullptr, {}};
  LocalFrame frame{&view};
  Page page{{static_cast<int>(std::lround(991 / scale))}, &frame};
  Document document{&page};
  HTMLMediaElement element;
  LayoutMedia media{&document, &frame, &element, document_x};
  return media.ComputePanelWidth({559});
}

int main() {
  std::printf("unzoomed=%g pinched=%g past_edge=%g past_edge_pinched=%g\n", Panel(399.5f, 1), Panel(399.5f, 1.7f),
              Panel(700, 1), Panel(700, 1.7f));
}
'''


def patches():
    for line in SERIES.read_text().splitlines():
        fields = line.split()
        if len(fields) >= 2 and fields[0] == 'chromium':
            patch = REPO / 'engine/patches' / fields[1]
            if f'+++ b/{SOURCE}\n' in patch.read_text():
                yield patch


def panel_widths(scratch):
    source = scratch / 'src' / SOURCE
    source.parent.mkdir(parents=True)
    source.write_text(UPSTREAM)
    env = dict(os.environ, GIT_CEILING_DIRECTORIES=str(scratch))
    for patch in patches():
        subprocess.run(['git', 'apply', f'--include={SOURCE}', str(patch)], cwd=scratch / 'src', check=True,
                       capture_output=True, env=env)
    program = scratch / 'panel'
    body = re.sub(r'^#include .*\n', '', source.read_text(), flags=re.M)
    (scratch / 'panel.cc').write_text(BEFORE + body + AFTER)
    built = subprocess.run([COMPILER, '-std=c++20', '-w', '-o', str(program), str(scratch / 'panel.cc')],
                           capture_output=True, text=True, timeout=120)
    if built.returncode:
        raise AssertionError(built.stderr)
    ran = subprocess.run([str(program)], capture_output=True, text=True, check=True, timeout=60)
    return {name: float(value) for name, value in (field.split('=') for field in ran.stdout.split())}


class MediaControlsPinchWidthTest(unittest.TestCase):
    def test_the_excerpt_is_the_pinned_chromium(self):
        pinned = re.search(r'CHROMIUM_VERSION=(\S+)', ENV.read_text()).group(1)
        self.assertEqual(CHROMIUM, pinned, 'refresh UPSTREAM from the pinned layout_media.cc')

    @unittest.skipUnless(COMPILER, 'requires a C++ compiler')
    def test_a_pinch_leaves_the_controls_as_wide_as_the_video(self):
        with tempfile.TemporaryDirectory() as folder:
            widths = panel_widths(Path(folder))
        self.assertEqual(widths['pinched'], 559, f"a 559 px video got {widths['pinched']} px controls at a pinch of 1.7")
        self.assertEqual(widths['unzoomed'], 559)
        self.assertEqual((widths['past_edge'], widths['past_edge_pinched']), (291, 291))


if __name__ == '__main__':
    unittest.main()
