#!/bin/sh
set -e
mkdir -p /data
exec sh -c "/usr/local/bin/squawk-server & exec nginx -g 'daemon off;'"
