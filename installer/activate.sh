#!/bin/sh
# Runs only after the PC verified the stock executable and the full staged archive.
# All paths below are fixed or generated from our release manifest, never from user input.
set -eu
umask 077
d=/data/custom/cgs1-setup
app=/data/bin/SnowApp
cfg=/data/etc/setting.ini
p="$d/pending"
sha() { sha256sum "$1" | cut -d ' ' -f 1; }
[ "$(sha "$app")" = "@INSTALLED@" ]
[ "$(sha "$p/loader.sh")" = "@LOADER@" ]
[ -x /usr/bin/node ]
[ -r "$cfg" ]
if [ ! -e "$d/stock" ]; then
    [ "$(sha "$app")" = "@STOCK@" ]
    lang=$(awk '
        /^[[:space:]]*\[/ { app = ($0 ~ /^[[:space:]]*\[application\][[:space:]]*$/) }
        app && /^[[:space:]]*language[[:space:]]*=/ {
            sub(/^[^=]*=[[:space:]]*/, "")
            sub(/[[:space:]]*$/, "")
            print
            found=1
        }
        END {if(!found) print "absent"}' "$cfg")
    case "$lang" in 4096|4097|4098|absent) ;; *) exit 20 ;; esac
    mkdir "$p/backup"
    cp -p "$app" "$p/backup/SnowApp"
    [ "$(sha "$p/backup/SnowApp")" = "@STOCK@" ]
    printf '%s\n' '@STOCK@' > "$p/backup/sha256"
    printf '%s\n' "$lang" > "$p/backup/language"
    if [ -f /data/rus.qm ]; then cp -p /data/rus.qm "$p/backup/rus.qm"; fi
    mv "$p/backup" "$d/stock"
fi
[ "$(sha "$d/stock/SnowApp")" = "@STOCK@" ]
# rc.1 accepted exactly one factory image and did not store its hash separately.
if [ ! -f "$d/stock/sha256" ]; then
    printf '%s\n' '@STOCK@' > "$d/stock/sha256.new"
    mv -f "$d/stock/sha256.new" "$d/stock/sha256"
fi
[ "$(cat "$d/stock/sha256")" = "@STOCK@" ]
case "$(readlink "$d/current" || :)" in
    a) next=b; prev=a ;;
    b) next=a; prev=b ;;
    '') [ ! -e "$d/current" ]; next=a; prev= ;;
    *) exit 21 ;;
esac
# Keep the owner's settings on the device. Nothing here is copied back to the PC.
for f in weather/key weather/location.json news/feeds.json; do
    if [ "@CLEAR@" = 1 ] && [ "$f" != news/feeds.json ]; then continue; fi
    if [ ! -f "$p/$f" ] && [ -f "$d/current/$f" ]; then cp "$d/current/$f" "$p/$f"; fi
    if [ -f "$p/$f" ]; then chmod 600 "$p/$f"; fi
done
if [ -f "$p/news/feeds.json" ]; then
    /usr/bin/node "$p/news/feed-config.js" "$p/news/feeds.json"
fi
# State is writable across releases. Only static code and the 3 user options use slots.
mkdir -p "$d/state/news/vendor" "$d/state/weather" "$d/state/ui"
for mod in ui news weather; do
    dest=/data/custom/cgs1-$mod
    if [ -L "$dest" ]; then
        [ "$(readlink "$dest")" = "$d/state/$mod" ]
    else
        [ ! -e "$dest" ]
        ln -s "$d/state/$mod" "$dest"
    fi
done
for f in @STATIC@ weather/key weather/location.json news/feeds.json; do
    if [ -L "$d/state/$f" ]; then
        [ "$(readlink "$d/state/$f")" = "$d/current/$f" ]
    else
        [ ! -e "$d/state/$f" ]
        ln -s "$d/current/$f" "$d/state/$f"
    fi
done
if [ ! -f "$d/state/ui/language" ]; then
    printf 'ru\n' > "$d/state/ui/language"
    touch "$d/state/ui/first-run"
fi
chmod 755 "$p/ui/SnowApp" "$p/loader.sh"
# The inactive slot belongs to this installer. Only an interrupted attempt can leave it here.
rm -rf "$d/$next"
mv "$p" "$d/$next"
rm -f "$d/current.new"
ln -s "$next" "$d/current.new"
sync
# POSIX rename, including when the existing symlink points at a directory (BusyBox mv lacks -T).
/usr/bin/node -e 'require("fs").renameSync(process.argv[1],process.argv[2])' "$d/current.new" "$d/current"
if [ "$(sha "$app")" != "@LOADER@" ]; then
    cp "$d/current/loader.sh" "$d/loader.new"
    chmod 755 "$d/loader.new"
    mv -f "$d/loader.new" "$app"
fi
[ "$(sha "$app")" = "@LOADER@" ]
if [ -n "$prev" ]; then rm -rf "$d/$prev"; fi
if [ "@CLEAR@" = 1 ]; then rm -f "$d/state/weather/last-weather.json"; fi
sync
