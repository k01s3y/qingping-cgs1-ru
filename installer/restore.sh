#!/bin/sh
set -eu
umask 077
d=/data/custom/cgs1-setup
app=/data/bin/SnowApp
cfg=/data/etc/setting.ini
sha() { sha256sum "$1" | cut -d ' ' -f 1; }
[ "$(sha "$app")" = "@INSTALLED@" ]
[ "$(sha "$d/stock/SnowApp")" = "@STOCK@" ]
lang=$(cat "$d/stock/language")
case "$lang" in 4096|4097|4098|absent) ;; *) exit 31 ;; esac
cp -p "$d/stock/SnowApp" "$d/stock.new"
[ "$(sha "$d/stock.new")" = "@STOCK@" ]
cp -p "$cfg" "$d/setting.new"
awk -v v="$lang" '
    /^[[:space:]]*\[/ { app = ($0 ~ /^[[:space:]]*\[application\][[:space:]]*$/) }
    app && /^[[:space:]]*language[[:space:]]*=/ {
        n++
        if (v == "absent") next
        $0="language=" v
    }
    {print}
    END {if(n>1 || (v!="absent" && n!=1))exit 1}' "$cfg" > "$d/setting.new"
if [ -f "$d/stock/rus.qm" ]; then
    cp -p "$d/stock/rus.qm" "$d/catalog.new"
    mv -f "$d/catalog.new" /data/rus.qm
else
    rm -f /data/rus.qm
fi
mv -f "$d/setting.new" "$cfg"
mv -f "$d/stock.new" "$app"
sync
