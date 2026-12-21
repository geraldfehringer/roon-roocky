#!/bin/sh
# Creates one virtual sound card (ALSA loopback, snd-aloop) per simulated bridge, at fixed
# card numbers 10-13 so docker-compose.yml can hand each container exactly its own card.
# Run on the Linux Docker host as root:  sudo ./bridge-lab/setup-loopback.sh [--persist]
set -e
if [ "$(id -u)" != 0 ]; then echo "Run as root (sudo)."; exit 1; fi
if lsmod | grep -q '^snd_aloop'; then
  echo "snd-aloop is already loaded; reloading with roocky's card layout"
  modprobe -r snd-aloop || { echo "Could not unload snd-aloop (in use?). Stop the lab first: docker compose -f docker-compose.yml -f docker-compose.lab.yml down"; exit 1; }
fi
OPTS="index=10,11,12,13 enable=1,1,1,1 id=RkIdeon,RkEverso,RkNadac,RkAntip pcm_substreams=1,1,1,1"
modprobe snd-aloop $OPTS
echo "Loaded snd-aloop: $OPTS"
cat /proc/asound/cards | grep -A1 -E 'RkIdeon|RkEverso|RkNadac|RkAntip' || true
if [ "$1" = "--persist" ]; then
  echo "snd-aloop" > /etc/modules-load.d/roocky-aloop.conf
  echo "options snd-aloop $OPTS" > /etc/modprobe.d/roocky-aloop.conf
  echo "Will load again at boot."
fi
