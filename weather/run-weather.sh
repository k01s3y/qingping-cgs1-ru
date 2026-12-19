#!/bin/sh
b=/data/custom/cgs1-weather
exec 9>/tmp/cgs1-weather.lock
flock -n 9 || exit 0
echo $$ >/tmp/cgs1-weather-supervisor.pid
child=
cleanup() {
  if [ -n "$child" ]; then
    kill "$child" 2>/dev/null || :
    wait "$child" 2>/dev/null || :
  fi
  rm -f /tmp/cgs1-weather-supervisor.pid
}
trap 'exit 0' TERM INT
trap cleanup EXIT
while [ ! -f "$b/disabled" ]; do
  /usr/bin/node "$b/weather-service.js" > /tmp/cgs1-weather.log 2>&1 &
  child=$!
  wait "$child"
  result=$?
  child=
  # Clean exit/port already owned or bad installation needs no restart loop.
  [ "$result" != 0 ] && [ "$result" != 2 ] || exit 0
  sleep 30
done
