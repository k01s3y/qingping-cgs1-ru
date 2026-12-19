#!/bin/sh
umask 077
b=/data/custom/cgs1-news
exec 9>/tmp/cgs1-news.lock
flock -n 9 || exit 0
echo $$ >/tmp/cgs1-news-supervisor.pid
child=
cleanup() {
  if [ -n "$child" ]; then
    kill "$child" 2>/dev/null || :
    wait "$child" 2>/dev/null || :
  fi
  rm -f /tmp/cgs1-news-supervisor.pid
}
trap 'exit 0' TERM INT
trap cleanup EXIT
while [ ! -f "$b/disabled" ]; do
  /usr/bin/node "$b/news-service.js" > /tmp/cgs1-news.log 2>&1 &
  child=$!
  wait "$child"
  result=$?
  child=
  [ "$result" != 0 ] && [ "$result" != 2 ] || exit 0
  sleep 30
done
