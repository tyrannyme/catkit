#!/usr/bin/env bash
# Runs a command that downloads, up to four times: a network error shouldn't fail CI.
for wait in 10 30 60; do
  "$@" && exit
  echo "Failed; trying again in ${wait} seconds."
  sleep "$wait"
done
exec "$@"
