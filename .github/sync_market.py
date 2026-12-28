"""Migrate the DSH Market entry to the verified latest-release download. Preview by default."""
import argparse
import base64
import hashlib
import io
import json
import os
import re
import tarfile
import time
import urllib.error
import urllib.request
from urllib.parse import urlencode

OWNER = "Wong-SiuMing"
NAME = "dsh-context-router"
PROJECT = f"{OWNER}/{NAME}"
UPSTREAM = "awesome-dsh-plugin/awesome-dsh-plugin"
FORK = f"{OWNER}/awesome-dsh-plugin"
ENTRY = f"data/plugins/{OWNER}__{NAME}.yml"
HOME = f"https://github.com/{PROJECT}"
INITIAL = "add-dsh-context-router"
TRACKING = f"{HOME}/releases/latest/download/{NAME}.tgz"


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def read(req, timeout=30):
    # Retry transient reads only. A lost POST response may already have created a PR.
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as response:
                return response.read()
        except OSError as exc:
            if (attempt == 2 or req.get_method() != "GET"
                    or isinstance(exc, urllib.error.HTTPError) and exc.code < 500):
                raise
            time.sleep(2 ** attempt)


def api(path, method="GET", data=None, *, optional=False):
    token = os.environ.get("DSH_MARKET_TOKEN")
    if method != "GET":
        require(token, "DSH_MARKET_TOKEN is required for writes")
    else:
        token = token or os.environ.get("GH_TOKEN")
    headers = {"Accept": "application/vnd.github+json", "Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request("https://api.github.com/" + path,
                                 data=json.dumps(data).encode() if data else None,
                                 headers=headers, method=method)
    try:
        return json.loads(read(req))
    except urllib.error.HTTPError as exc:
        if exc.code == 404 and optional:
            return None
        raise RuntimeError(f"GitHub {method} {path} returned {exc.code}") from None


def version(tag):
    require(re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag), "Expected stable vX.Y.Z")
    return tuple(map(int, tag[1:].split(".")))


def archive(tag):
    version(tag)
    return f"{HOME}/releases/download/{tag}/{NAME}-{tag[1:]}.tgz"


def verify_release(release):
    tag = release["tag_name"]
    url = archive(tag)
    filename = url.rsplit("/", 1)[1]
    assets = {a["name"]: a for a in release["assets"] if a["state"] == "uploaded"}
    require(not release["draft"] and not release["prerelease"], "Not a stable release")
    require(filename in assets and "SHA256SUMS" in assets, "Missing release assets")
    require(assets[filename]["browser_download_url"] == url, "Unexpected archive URL")
    # Public downloads never receive the cross-repository credential.
    sums_url = f"{HOME}/releases/download/{tag}/SHA256SUMS"
    sums = [line.split() for line in read(urllib.request.Request(sums_url)).decode().splitlines()]
    data = read(urllib.request.Request(url), timeout=60)
    digest = hashlib.sha256(data).hexdigest()
    require([line for line in sums if line[1:] == [filename]] == [[digest, filename]],
            "Archive checksum mismatch")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as package:
        manifest = package.getmember("package/package.json")
        require(manifest.isfile(), "Expected a regular package manifest")
        pkg = json.load(package.extractfile(manifest))
    require(pkg["name"] == NAME and pkg["version"] == tag[1:] and pkg["dsh"]["bundle"]
            and pkg["repository"]["url"] == f"git+{HOME}.git", "Wrong DSH package")
    alias = NAME + ".tgz"
    require(alias in assets, "Missing fixed-name release asset")
    require(assets[alias]["browser_download_url"] == f"{HOME}/releases/download/{tag}/{alias}",
            "Unexpected fixed-name archive URL")
    require(hashlib.sha256(read(urllib.request.Request(TRACKING), timeout=60)).hexdigest() == digest,
            "Latest release download does not match the verified archive")
    print(f"Verified {filename} and {alias} ({digest})")


def entry(repo, ref):
    return api(f"repos/{repo}/contents/{ENTRY}?ref={ref}", optional=True)


def parse_entry(file):
    text = base64.b64decode(file["content"]).decode()
    lines = text.splitlines()
    require(f"url: {HOME}" in lines and f"name: {PROJECT}" in lines,
            "Market entry identity changed")
    urls = [line for line in lines if line.startswith("tarball:")]
    require(len(urls) == 1, "Expected one archive")
    if urls[0] == "tarball: " + TRACKING:
        return "latest", text
    tag = urls[0].split("/")[-2] if "/" in urls[0] else ""
    require(urls[0] == "tarball: " + archive(tag), "Unexpected market archive")
    return tag, text


def sync(write=False, event_tag=None):
    latest = f"repos/{PROJECT}/releases/latest"
    release = api(latest)
    tag = release["tag_name"]
    if event_tag and event_tag != tag:
        print("Ignoring release that is not latest.")
        return
    verify_release(release)
    root = f"repos/{UPSTREAM}"
    fork = f"repos/{FORK}"
    base = api(root + "/git/ref/heads/main")["object"]["sha"]
    listed = entry(UPSTREAM, base)
    if listed:
        current, _ = parse_entry(listed)
        if current == "latest":
            print(f"Market follows the latest release ({tag}). No PR needed.")
            return
        if version(current) > version(tag):
            print(f"Market already lists {current}.")
            return
        # Stable until merge, even if more than one release arrives.
        branch = f"sync-{NAME}-from-{current}"
    else:
        branch = INITIAL

    query = urlencode({"head": f"{OWNER}:{branch}", "base": "main", "state": "all"})
    pulls = api(root + "/pulls?" + query)
    active = [pr for pr in pulls if pr["state"] == "open"]
    require(len(active) <= 1, "Multiple open market submissions")
    pr = active[0] if active else None
    require(pr or not pulls, "Previous submission closed. Check it before resubmitting.")
    require(listed or pr, "Initial listing not found. Check the original submission.")
    ref = api(f"{fork}/git/ref/heads/{branch}", optional=True)
    require(ref or not pr, "Missing branch for open submission")
    source = listed
    if ref:
        head = ref["object"]["sha"]
        if pr:
            require(pr["head"]["repo"]["full_name"] == FORK and pr["head"]["sha"] == head,
                    "Submission branch changed")
        diff = api(f"{root}/compare/{base}...{OWNER}:{branch}")["files"]
        require(all(f["filename"] == ENTRY and f["status"] in ("added", "modified")
                    for f in diff), "Unexpected changes on submission branch")
        source = entry(FORK, head)
    require(source, "Missing entry on submission branch")
    old, text = parse_entry(source)
    require(old == "latest" or version(old) <= version(tag), "Refusing to downgrade the submission")
    if pr and old == "latest":
        print(f"Already submitted {tag}: {pr['html_url']}")
        return
    updating = old != "latest"
    if pr:
        require(not pr["draft"] and not any(x["name"].startswith("held:") for x in pr["labels"]),
                "Submission requires manual review")
    action = "update " + pr["html_url"] if pr else "open a market update PR"
    print(f"{'Apply' if write else 'Preview'}: {action} for {tag}")
    if not write:
        return

    require(api("user")["login"] == OWNER, "Unexpected GitHub account")
    require(api(latest)["tag_name"] == tag, "Latest release changed. Run again.")
    if not ref:
        api(fork + "/git/refs", "POST", {"ref": f"refs/heads/{branch}", "sha": base})
    if updating:
        changed = text.replace("tarball: " + archive(old), "tarball: " + TRACKING, 1)
        api(f"{fork}/contents/{ENTRY}", "PUT", {
            "branch": branch, "sha": source["sha"], "message": f"Track the latest {NAME} release",
            "content": base64.b64encode(changed.encode()).decode()})
    if not pr:
        pr = api(root + "/pulls", "POST", {
            "head": f"{OWNER}:{branch}", "base": "main",
            "title": f"Update {PROJECT} release archive",
            "body": f"Use the fixed-name [release archive]({TRACKING}) for [{PROJECT}]({HOME}/releases). " +
                    f"Verified identical to the versioned {tag} package. Only the tarball URL changes."})
    print(pr["html_url"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--event-tag")
    args = parser.parse_args()
    sync(args.apply, args.event_tag)
