#!/usr/bin/env python3
"""Deploy dist/ to Cloudflare Pages project `inwave`.

Usage: python3 scripts/deploy.py preview|production

Mints a short-lived scoped Cloudflare token (Pages read/write on the
inwave account only), deploys with wrangler, and deletes the token
afterwards — including on failure. The account id is learned from the
inwave.cc zone via a second short-lived zone token. No secret is
printed or stored.

preview    -> branch `preview`  (https://preview.inwave-d3e.pages.dev)
production -> branch `main`     (inwave.cc root; milestone gates only)
"""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response  # noqa: E402

API = "https://api.cloudflare.com/client/v4"
PAGES_WRITE = "8d28297797f24fb8a0c332fe0866ec89"
PAGES_READ = "e247aedd66bd41cc9193af0213416666"
ZONE_READ = "82e64a83756745bbbb1c9c2701bf816b"
ZONE_DNS = "c8fed203ed3043cba015a93ad1616f1f"


def call(method, url, body=None, token=None):
    req = urllib.request.Request(
        url, method=method,
        data=json.dumps(body).encode() if body else None,
        headers={"Content-Type": "application/json"},
    )
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    else:
        add_surrogate_to_request(req, "custom.cloudflare-full", allowed_hosts=["api.cloudflare.com"])
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, read_json_response(r)
    except urllib.error.HTTPError as e:
        return e.code, {"error": e.read().decode()[:300]}


def mint(name, resources, groups):
    body = {"name": name, "policies": [{"effect": "allow", "resources": resources,
                                        "permission_groups": [{"id": g} for g in groups]}]}
    s, d = call("POST", f"{API}/user/tokens", body)
    print("mint", name, s, d.get("success"))
    if not d.get("success"):
        raise SystemExit(f"token mint failed: {d.get('errors')}")
    return d["result"]["id"], d["result"]["value"]


def delete(tid, label):
    s, d = call("DELETE", f"{API}/user/tokens/{tid}")
    print(f"deleted {label} token:", s, d.get("success"))


def main():
    target = sys.argv[1] if len(sys.argv) > 1 else "preview"
    branch = {"preview": "preview", "production": "main", "kimi": "kimi"}.get(target)
    if not branch:
        raise SystemExit("usage: deploy.py preview|production")

    tid, tok = mint("muse-inwave-zone-temp",
                    {"com.cloudflare.api.account.zone.*": "*"}, [ZONE_READ, ZONE_DNS])
    try:
        time.sleep(3)
        s, d = call("GET", f"{API}/zones?name=inwave.cc", token=tok)
        zones = d.get("result", [])
        if not zones:
            raise SystemExit("inwave.cc zone not found")
        acct = zones[0]["account"]["id"]
    finally:
        delete(tid, "zone")

    tid, tok = mint("muse-inwave-pages-temp",
                    {f"com.cloudflare.api.account.{acct}": "*"}, [PAGES_WRITE, PAGES_READ])
    try:
        time.sleep(3)
        env = dict(os.environ, CLOUDFLARE_API_TOKEN=tok, CLOUDFLARE_ACCOUNT_ID=acct)
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        r = subprocess.run(
            ["npx", "-y", "wrangler@4", "pages", "deploy", "dist",
             "--project-name", "inwave", "--branch", branch, "--commit-dirty=true"],
            cwd=root, env=env, capture_output=True, text=True, timeout=600)
        print(r.stdout[-2000:])
        if r.returncode != 0:
            print(r.stderr[-1000:])
            raise SystemExit(f"wrangler failed: {r.returncode}")
    finally:
        delete(tid, "pages")


if __name__ == "__main__":
    main()
