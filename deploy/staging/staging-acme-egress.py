#!/usr/bin/env python3
"""Plan by default. Applying shared-proxy networking requires separate approval.

This owns one nftables NAT table; it never changes filter policy, Docker
networks, containers, certificates, ACME accounts or application jobs.
"""
import argparse
import ipaddress
import json
import os
import re
import subprocess

TABLE = "fas_staging_acme"
MARKER = "FindAndStudy-ACME-egress-v1"
CA_HOST = "acme-v02.api.letsencrypt.org"
IMAGE = "sha256:2d2e67e5b5723c3b8daa0afa09efc55a840eeeba98fef4a0d73d9a37c93d08f1"
NETWORK = "migration_preview_ingress"
SOURCE = "192.168.80.2"
TTL = 900


def run(args, **kwargs):
    return subprocess.run(args, check=True, capture_output=True, text=True,
                          timeout=8, **kwargs).stdout


def public_addresses(values):
    addresses = sorted(set(values))
    if not 1 <= len(addresses) <= 8:
        raise ValueError("CA address count out of bounds")
    for value in addresses:
        address = ipaddress.ip_address(value)
        if (address.version != 4 or not address.is_global or address.is_multicast
                or address.is_reserved or str(address) != value):
            raise ValueError("CA requires exact global IPv4 addresses")
    return addresses


def validate_identity(identity, expected_id, expected_network):
    if not re.fullmatch(r"[a-f0-9]{64}", expected_id or ""):
        raise ValueError("Expected proxy identity required")
    if not re.fullmatch(r"[a-f0-9]{64}", expected_network or ""):
        raise ValueError("Expected network identity required")
    if (identity["id"] != expected_id or identity["image"] != IMAGE
            or identity["networkId"] != expected_network
            or identity["source"] != SOURCE or not identity["running"]):
        raise ValueError("Shared proxy identity drift")
    return "br-" + expected_network[:12]


def snapshot():
    # Exact local Docker socket; environment DOCKER_HOST cannot redirect this.
    value = run(["docker", "--host", "unix:///var/run/docker.sock", "inspect",
                 "--format", '{{json .Id}} {{json .Image}} {{json .State}} {{json .NetworkSettings.Networks}}',
                 "root-traefik-1"])
    decoder = json.JSONDecoder()
    parts, rest = [], value.strip()
    for _ in range(4):
        item, end = decoder.raw_decode(rest)
        parts.append(item)
        rest = rest[end:].lstrip()
    if rest:
        raise ValueError("Unexpected Docker metadata")
    network_id = run(["docker", "--host", "unix:///var/run/docker.sock", "network",
                      "inspect", "--format", "{{.Id}}", NETWORK]).strip()
    return {"id": parts[0], "image": parts[1], "running": parts[2]["Running"],
            "startedAt": parts[2]["StartedAt"], "pid": parts[2]["Pid"],
            "source": parts[3][NETWORK]["IPAddress"], "networkId": network_id}


def table_exists():
    result = subprocess.run(["nft", "--json", "list", "tables"], check=True,
                            capture_output=True, text=True, timeout=5)
    tables = json.loads(result.stdout)["nftables"]
    return any(row.get("table", {}).get("family") == "ip"
               and row.get("table", {}).get("name") == TABLE for row in tables)


def assert_owned():
    value = json.loads(run(["nft", "--json", "list", "table", "ip", TABLE]))
    owners = [row["table"] for row in value["nftables"] if "table" in row]
    if len(owners) != 1 or owners[0].get("comment") != MARKER:
        raise ValueError("Refusing to modify an unowned nftables table")


def rules(addresses, bridge, existing=False):
    addresses = public_addresses(addresses)
    if not re.fullmatch(r"br-[a-f0-9]{12}", bridge):
        raise ValueError("Invalid pinned bridge")
    # An atomic batch replaces ONLY our table. The timed destination set expires
    # if refresh stops. No general MASQUERADE or FORWARD allow rule is added.
    prefix = f"delete table ip {TABLE}\n" if existing else ""
    elements = ", ".join(f"{ip} timeout {TTL}s" for ip in addresses)
    return prefix + f'''table ip {TABLE} {{
 comment "{MARKER}"
 set ca_ipv4 {{ type ipv4_addr; flags timeout; timeout {TTL}s; elements = {{ {elements} }}; }}
 chain postrouting {{ type nat hook postrouting priority 99; policy accept;
  iifname "{bridge}" oifname "eth0" ip saddr {SOURCE} ip daddr @ca_ipv4 tcp dport 443 masquerade
 }}
}}
'''


def clear_owned_destinations():
    if table_exists():
        assert_owned()
        run(["nft", "flush", "set", "ip", TABLE, "ca_ipv4"])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["plan", "check", "apply", "refresh", "rollback"], default="plan")
    parser.add_argument("--expected-proxy-id", required=True)
    parser.add_argument("--expected-network-id", required=True)
    parser.add_argument("--approve-shared-proxy-network-change", action="store_true")
    args = parser.parse_args()
    mutation = args.mode in ("apply", "refresh", "rollback")
    if mutation and (not args.approve_shared_proxy_network_change or os.geteuid() != 0):
        parser.error("Root and explicit shared-proxy change approval required")
    if args.mode == "rollback":
        if table_exists():
            assert_owned()
            run(["nft", "delete", "table", "ip", TABLE])
        print("ACME_EGRESS_REMOVED")
        return
    try:
        before = snapshot()
        bridge = validate_identity(before, args.expected_proxy_id, args.expected_network_id)
        run(["ip", "link", "show", "dev", bridge])
        addresses = public_addresses([line.split()[0] for line in
            run(["getent", "ahostsv4", CA_HOST]).splitlines() if line.strip()])
        routes = json.loads(run(["ip", "-json", "-4", "route", "get", addresses[0]]))
        if len(routes) != 1 or routes[0].get("dev") != "eth0":
            raise ValueError("Unexpected external interface")
        exists = table_exists()
        if exists:
            assert_owned()
        plan = rules(addresses, bridge, exists)
        if snapshot() != before:
            raise ValueError("Proxy changed during inspection")
        if args.mode in ("check", "apply", "refresh"):
            run(["nft", "--check", "--file", "-"], input=plan)
        if mutation:
            run(["nft", "--file", "-"], input=plan)
            if snapshot() != before:
                clear_owned_destinations()
                raise ValueError("Proxy changed during apply; destinations cleared")
        print(json.dumps({"mode": args.mode, "proxyId": before["id"], "caHost": CA_HOST,
                          "addresses": addresses, "expiresAfterSeconds": TTL, "nft": plan}))
    except Exception:
        if args.mode == "refresh":
            clear_owned_destinations()
        raise


if __name__ == "__main__":
    main()
