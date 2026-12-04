#!/bin/sh
set -eu
umask 077
available=$(df -B1 --output=avail /opt/findandstudy-staging | tail -1 | tr -d " ")
[ "$available" -ge 16106127360 ] || { echo "BACKUP_BLOCKED_LOW_DISK"; exit 1; }
exec /usr/bin/python3 /opt/findandstudy-staging/ops/backup-staging.py
