#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
helper_root="$script_dir/../helper"
helper_dir="$helper_root/posix-file-helper"
source_file="$helper_dir/egdesk-file-create.c"
build_dir="$helper_dir/build"
binary="$build_dir/egdesk-file-create"
compiler=${CC:-cc}

for check_dir in "$helper_root" "$helper_dir"; do
    if [ -L "$check_dir" ] || [ ! -d "$check_dir" ]; then
        printf '[ERROR] Unsafe helper directory: %s\n' "$check_dir" >&2
        exit 1
    fi
done
if [ -L "$source_file" ] || [ ! -f "$source_file" ]; then
    printf '[ERROR] Unsafe helper source file: %s\n' "$source_file" >&2
    exit 1
fi
if [ -L "$build_dir" ] || { [ -e "$build_dir" ] && [ ! -d "$build_dir" ]; }; then
    printf '[ERROR] Unsafe build directory: %s\n' "$build_dir" >&2
    exit 1
fi
mkdir -p -- "$build_dir"
if [ -L "$binary" ] || [ -d "$binary" ]; then
    printf '[ERROR] Unsafe build output path: %s\n' "$binary" >&2
    exit 1
fi
temporary=$(mktemp "$build_dir/.egdesk-file-create.XXXXXX")
trap 'rm -f -- "$temporary"' EXIT
trap 'rm -f -- "$temporary"; trap - HUP; kill -HUP $$' HUP
trap 'rm -f -- "$temporary"; trap - INT; kill -INT $$' INT
trap 'rm -f -- "$temporary"; trap - TERM; kill -TERM $$' TERM

if [ "$(uname -s)" = Darwin ]; then
    sdk=$(xcrun --show-sdk-path)
    "$compiler" -isysroot "$sdk" -std=c11 -D_POSIX_C_SOURCE=200809L \
        -Wall -Wextra -Werror -O2 "$source_file" -o "$temporary"
else
    "$compiler" -std=c11 -D_POSIX_C_SOURCE=200809L -Wall -Wextra -Werror -O2 \
        "$source_file" -o "$temporary"
fi
chmod 0700 "$temporary"
mv -f -- "$temporary" "$binary"
trap - EXIT HUP INT TERM
printf '%s\n' "$binary"
