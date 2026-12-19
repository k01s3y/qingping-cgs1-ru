#!/bin/sh
b=/data/custom/cgs1-weather
[ ! -f "$b/disabled" ] || exit 0
[ -r "$b/weather-service.js" ] || exit 0
# The lock is acquired by the supervisor, not by the UI launcher.
/sbin/start-stop-daemon -S -b -m -p /tmp/cgs1-weather-launch.pid \
  -x /bin/sh -- "$b/run-weather.sh" >/dev/null 2>&1 || :
exit 0
