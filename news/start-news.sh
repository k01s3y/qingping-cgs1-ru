#!/bin/sh
umask 077
b=/data/custom/cgs1-news
[ ! -f "$b/disabled" ] || exit 0
[ -r "$b/news-service.js" ] && [ -r "$b/cacert.pem" ] || exit 0
/sbin/start-stop-daemon -S -b -m -p /tmp/cgs1-news-launch.pid \
  -x /bin/sh -- "$b/run-news.sh" >/dev/null 2>&1 || :
exit 0
