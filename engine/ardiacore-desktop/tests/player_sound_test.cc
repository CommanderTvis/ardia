#undef NDEBUG
#include <cassert>
#include <cstddef>
#include <limits>
#include <map>
#include <optional>
#include <utility>

#include "ardia/desktop/ac_desktop_media_policy.h"

namespace media = ardia::desktop_media;
using Sound = media::DesktopPlayerSound;

struct Player {
  std::optional<Sound> sound;
  bool playing = false;
  bool has_audio = false;
  size_t started = 0;
};

const Player* Latest(const std::map<int, Player>& players, auto accepts) {
  const Player* latest = nullptr;
  for (const auto& [id, player] : players) {
    if (player.started && player.has_audio && accepts(player) && (!latest || player.started > latest->started)) latest = &player;
  }
  return latest;
}

constexpr size_t kEvents = 7;
constexpr size_t kPlayers = 2;

void Walk(size_t order, size_t length) {
  media::DesktopPlayerSounds<int> sounds;
  std::map<int, Player> players;
  for (size_t at = 1; at <= length; ++at, order /= kPlayers * kEvents) {
    const int id = order % kPlayers;
    const Sound loud{0.25 + 0.5 * id, id == 1};
    const auto known = players.find(id);
    const bool exists = known != players.end();
    switch (order / kPlayers % kEvents) {
      case 0:
        sounds.Note(id, 0, false);
        players[id].sound = Sound{0, false};
        break;
      case 1:
        sounds.Note(id, loud.volume, loud.loop);
        players[id].sound = loud;
        break;
      case 2:
        sounds.Start(id, true);
        players[id] = {players[id].sound, true, true, at};
        break;
      case 3:
        sounds.Start(id, false);
        players[id] = {players[id].sound, true, false, at};
        break;
      case 4:
        sounds.Stop(id);
        if (exists) known->second.playing = false;
        break;
      case 5:
        sounds.SetHasAudio(id, true);
        if (exists) known->second.has_audio = true;
        break;
      case 6:
        sounds.Forget(id);
        players.erase(id);
        break;
    }
    const Player* expected = Latest(players, [](const Player& player) { return player.playing && player.sound && player.sound->volume > 0; });
    if (!expected) expected = Latest(players, [](const Player& player) { return player.playing; });
    if (!expected) expected = Latest(players, [](const Player&) { return true; });
    assert(sounds.Heard() == (expected ? expected->sound : std::nullopt));
  }
}

int main() {
  constexpr size_t kLength = 5;
  size_t orders = 1;
  for (size_t at = 0; at < kLength; ++at) orders *= kPlayers * kEvents;
  for (size_t order = 0; order < orders; ++order) Walk(order, kLength);

  media::DesktopPlayerSounds<int> sounds;
  sounds.Start(1, true);
  assert(!sounds.Heard());
  for (const auto& [said, kept] : {std::pair(0.42, 0.42), {0.4249, 0.42}, {1.7, 1.0}, {-1.0, 0.0}}) {
    sounds.Note(1, said, false);
    assert(sounds.Heard()->volume == kept);
  }
  sounds.Note(1, std::numeric_limits<double>::quiet_NaN(), true);
  sounds.Note(1, std::numeric_limits<double>::infinity(), true);
  assert(sounds.Heard() == (Sound{0.0, false}));

  media::DesktopMediaSessionSample sample;
  sample.active = sample.playing = true;
  const auto unknown = media::BuildDesktopNowPlaying(sample);
  assert(!unknown->sound && !unknown->endless);
  sample.sound = Sound{0.5, true};
  sample.endless = true;
  const auto known = media::BuildDesktopNowPlaying(sample);
  assert(known->sound == sample.sound && known->endless == true);
  assert(!media::SameDesktopNowPlaying(unknown, known));
  assert(media::SameDesktopNowPlaying(known, media::BuildDesktopNowPlaying(sample)));
  sample.sound->volume = 0.51;
  assert(!media::SameDesktopNowPlaying(known, media::BuildDesktopNowPlaying(sample)));
}
