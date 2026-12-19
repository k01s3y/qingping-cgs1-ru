#!/bin/sh
d=/data/custom/cgs1-setup
if [ -r "$d/current/launcher.sh" ]; then
    exec /bin/sh "$d/current/launcher.sh" "$@"
fi
stock="$d/stock/SnowApp"
[ "$(sha256sum "$stock" | cut -d ' ' -f 1)" = '@STOCK@' ] || exit 41
exec "$stock" "$@"
