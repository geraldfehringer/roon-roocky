#!/bin/sh
# Start Roon Bridge and stop it cleanly with the container.
echo "roocky lab bridge $(hostname): sound cards visible to Roon Bridge:"
aplay -l 2>/dev/null | grep -E '^card' || echo "  none! Check the devices: section in docker-compose.yml and setup-loopback.sh"
/opt/RoonBridge/start.sh &
pid=$!
trap 'kill -INT $pid' INT TERM QUIT
wait $pid
