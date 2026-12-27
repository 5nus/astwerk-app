# Starts Astwerk for ChatGPT and Codex. ChatGPT denies its programs any
# further rights. An AppImage needs them to mount itself, so Astwerk runs from
# an unpacked copy here. Each version has one, and all chats share it.
#   sh start.sh IMAGE ARGUMENTS   without arguments, the copy is only prepared
set -eu
umask 077
unset APPIMAGE_EXTRACT_AND_RUN APPDIR APPIMAGE
image=$1 shelf=$HOME/.cache/astwerk-unpacked
shift
failed() {
  echo "Fehler beim Entpacken von Astwerk. Bitte Speicherplatz und Schreibrechte in $shelf prüfen." >&2
  exit 1
}
# What tidies up a cache may have taken a part of it.
whole() {
  for part in astwerk libffmpeg.so icudtl.dat v8_context_snapshot.bin resources/app.asar; do
    test -s "$1/$part" || return 1
  done
}
if ! test -f "$image"; then
  echo "Fehler: Astwerk liegt nicht mehr unter $image. Öffne Astwerk und verbinde die App erneut." >&2
  exit 1
fi
mkdir -p "$shelf" && shelf=$(cd "$shelf" && pwd -P) && size=$(stat -Lc %s "$image") && copy=$shelf/$size-$(stat -Lc %Y "$image") || failed
if ! whole "$copy"; then
  (
    # Several chats may start at once. One unpacks, the others wait for it.
    exec 9> "$shelf/lock"
    ! command -v flock > /dev/null || flock 9
    ! whole "$copy" || exit 0
    # The runtime can report success after a short write on a full volume.
    test $(($(stat -fc '%a * %S' "$shelf"))) -gt $((size * 4)) || exit 1
    fresh=$(mktemp -d "$shelf/new-XXXXXXXXXX") && cd "$fresh" || exit 1
    trap 'rm -rf -- "$fresh"' EXIT
    "$image" --appimage-extract > /dev/null && whole squashfs-root || exit 1
    rm -rf -- "$copy" && mv -T squashfs-root "$copy" || exit 1
    # Earlier versions go, unless a chat still runs from them, and so does what an interrupted start left.
    # Whatever else somebody keeps here stays.
    for old in "$shelf"/[0-9]*-[0-9]*; do
      test "$old" = "$copy" || ! test -e "$old/resources/app.asar" || ls -l /proc/[0-9]*/exe 2> /dev/null | grep -qF -- "-> $old/" || rm -rf -- "$old"
    done
    find "$shelf" -mindepth 1 -maxdepth 1 -name 'new-??????????' -mmin +60 -exec sh -c 'rm -rf -- "$1/squashfs-root" && rmdir -- "$1"' - {} \; 2> /dev/null || :
  ) || failed
fi
test $# -gt 0 || exit 0
exec "$copy/astwerk" "$copy/resources/app.asar/bin/astwerk.mjs" "$@"
