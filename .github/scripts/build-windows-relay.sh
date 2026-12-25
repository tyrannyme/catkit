#!/bin/sh
# Finishes the small MCP relay on Windows. Blood's Windows version is still experimental, so first, on Linux, it
# writes the program as LLVM code for Windows:
#   blood build --release --emit ir --target x86_64-pc-windows-msvc -o ir
# This then needs Clang and Microsoft's C++ build tools, in Git Bash.
# Usage: build-windows-relay.sh path/to/ir path/to/program.exe
set -eu

out="$(realpath "$(dirname "$2")")/$(basename "$2")"
cd "$1"
# The flags Blood asks for, but with Microsoft's C library built in, so nobody has to install it.
# shellcheck disable=SC2046
clang -c $(sed -n 's/^cflags: //p' MANIFEST.txt | sed 's/runtime-lib=dll/runtime-lib=static/') ./*.ll
clang --target=x86_64-pc-windows-msvc -fuse-ld=lld -fms-runtime-lib=static \
  -Wl,-Brepro,-STACK:8388608,-OPT:REF,-OPT:SAFEICF,-MANIFEST:NO -o "$out" ./*.o blood0.res \
  -lkernel32 -lsynchronization -lbcrypt -lws2_32 -llegacy_stdio_definitions
