#include <cassert>
#include <cstdio>
#include <initializer_list>

struct State {
  float window_scale = 1;
  float ui_scale = 1;
  struct Bounds {
    int width = 1280;
    int height = 800;
    bool operator==(const Bounds&) const = default;
  } bounds_dip;
  bool operator==(const State&) const = default;
};

struct WaylandHostedWindow {
  void InheritViewport(WaylandHostedWindow* shown);
  bool IsVisible() const { return visible; }
  const State& applied_state() const { return state; }
  State GetLatestRequestedState() const { return state; }
  void RequestStateFromClient(State request) {
    ++requests;
    state = request;
  }
  bool visible = false;
  int requests = 0;
  State state;
};

#include "inherit_viewport.inc"

int main() {
  for (float scale : {1.f, 1.25f, 1.5f, 2.f}) {
    for (float text : {1.f, 1.25f}) {
      for (bool present : {false, true}) {
        for (bool visible : {false, true}) {
          WaylandHostedWindow page;
          page.state.ui_scale = text;
          WaylandHostedWindow sibling;
          sibling.visible = visible;
          sibling.state = {scale, text, {1217, 817}};
          const State original = page.state;
          const State displayed = sibling.state;
          page.InheritViewport(present ? &sibling : nullptr);
          assert(page.requests == (present && visible ? 1 : 0));
          assert(page.state == (present && visible ? displayed : original));
          assert(!page.visible && sibling.visible == visible);
          assert(sibling.state == displayed && !sibling.requests);
        }
      }
    }
  }
  std::puts("ok");
}
