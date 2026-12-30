#!/usr/bin/env python3
"""Install the add-ons listed in addons/addons.txt into the Bedrock server and enable them in the world.

Usage: install_addons.py <repo dir> <bds dir> <world dir>
- Downloads each .mcaddon/.mcpack once into /opt/mcai/addons-cache
- Unpacks it, finds every pack (folder with manifest.json, also inside nested .mcpack/.zip files)
- Copies behavior packs to behavior_packs/, resource packs to resource_packs/
- Writes world_behavior_packs.json / world_resource_packs.json: add-ons in list order (first = top priority),
  then the AI companion packs
Prints a short report that update.sh saves for the bridge to show.
"""
import json, os, shutil, subprocess, sys, tempfile, urllib.parse, zipfile

REPO, BDS, WORLD = sys.argv[1:4]
CACHE = "/opt/mcai/addons-cache"
def _own(kind):
    h = json.load(open(os.path.join(REPO, kind, "manifest.json"), encoding="utf-8"))["header"]
    return {"pack_id": h["uuid"], "version": h["version"]}
AIC_BP = _own("bp")  # version comes from the manifest: bump it there when the packs change,
AIC_RP = _own("rp")  # otherwise phones keep using their cached old copy
report = []
SEEN = set()


def read_list():
    p = os.path.join(REPO, "addons", "addons.txt")
    if not os.path.exists(p):
        return []
    out = []
    for line in open(p, encoding="utf-8"):
        line = line.split("#", 1)[0].strip()
        if line:
            out.append(line)
    return out


def download(url):
    os.makedirs(CACHE, exist_ok=True)
    name = urllib.parse.unquote(url.rstrip("/").split("/")[-1]) or "addon.mcaddon"
    dest = os.path.join(CACHE, name)
    if not os.path.exists(dest) or os.path.getsize(dest) == 0:
        tmp = dest + ".part"
        tries = [url]
        if "mediafilez.forgecdn.net" in url:
            tries.append(url.replace("mediafilez.forgecdn.net", "edge.forgecdn.net"))
        for i, u in enumerate(tries):
            r = subprocess.run(["curl", "-fsSL", "-A", "Mozilla/5.0", "--retry", "3", "-o", tmp, u])
            if r.returncode == 0:
                break
            if i == len(tries) - 1:
                raise RuntimeError(f"download failed (curl exit {r.returncode})")
        os.replace(tmp, dest)
    return dest


def load_manifest(path):
    raw = open(path, "rb").read().decode("utf-8-sig", "replace")
    # some packs have comments in manifest.json
    lines = [l for l in raw.splitlines() if not l.strip().startswith("//")]
    return json.loads("\n".join(lines))


def find_packs(root):
    """Return pack folders under root, unzipping nested archives as found."""
    packs, seen = [], set()
    changed = True
    while changed:
        changed = False
        for d, _, files in os.walk(root):
            for f in files:
                fp = os.path.join(d, f)
                if f.lower().endswith((".mcpack", ".zip", ".mcaddon")) and fp not in seen:
                    seen.add(fp)
                    try:
                        with zipfile.ZipFile(fp) as z:
                            z.extractall(fp + "_x")
                        changed = True
                    except zipfile.BadZipFile:
                        pass
    for d, _, files in os.walk(root):
        if "manifest.json" in files:
            packs.append(d)
    return packs


def install(src_file, order):
    work = tempfile.mkdtemp()
    with zipfile.ZipFile(src_file) as z:
        z.extractall(work)
    bps, rps = [], []
    for d in find_packs(work):
        try:
            m = load_manifest(os.path.join(d, "manifest.json"))
        except Exception as e:
            report.append(f"  ! bad manifest in {os.path.basename(d)}: {e}")
            continue
        h = m.get("header", {})
        uuid, ver = h.get("uuid"), h.get("version", [1, 0, 0])
        types = {mod.get("type") for mod in m.get("modules", [])}
        if not uuid or types & {"skin_pack", "world_template"}:
            continue
        kind = "resource" if "resources" in types else "behavior"
        folder = os.path.join(BDS, "resource_packs" if kind == "resource" else "behavior_packs", f"addon_{uuid[:8]}")
        shutil.rmtree(folder, ignore_errors=True)
        shutil.copytree(d, folder)
        changed = False
        if kind == "resource":
            changed = patch_player_files(folder, h.get('name', '?'))
            sys.path.insert(0, os.path.join(REPO, "tools"))
            from add_chinese import add_chinese
            changed = add_chinese(folder, REPO, report) or changed
        if changed:
            # changed files: give it a new version so phones download it again instead of using their old copy
            if isinstance(ver, list):
                ver = list(ver[:2]) + [int(ver[2]) + 100]
            else:  # newer manifests write "1.1.0"
                parts = (str(ver).split("-")[0].split(".") + ["0", "0", "0"])[:3]
                ver = f"{parts[0]}.{parts[1]}.{int(parts[2]) + 100}"
            mp = os.path.join(folder, "manifest.json")
            mm = load_manifest(mp) if os.path.exists(mp) else m
            mm["header"]["version"] = ver
            for mod in mm.get("modules", []):
                mod["version"] = ver
            json.dump(mm, open(mp, "w", encoding="utf-8"), indent=1, ensure_ascii=False)
            BUMPED[uuid] = ver
        if uuid in SEEN:
            continue
        SEEN.add(uuid)
        entry = {"pack_id": uuid, "version": ver}
        (rps if kind == "resource" else bps).append(entry)
        deps = [x.get("module_name") + "@" + str(x.get("version")) for x in m.get("dependencies", []) if x.get("module_name")]
        report.append(f"  {order}. {kind:8} {h.get('name', '?')!s:.60} v{'.'.join(map(str, ver)) if isinstance(ver, list) else ver}"
                      f" min_engine={h.get('min_engine_version')} {' '.join(deps)}")
    shutil.rmtree(work, ignore_errors=True)
    return bps, rps


BUMPED = {}


def fix_dependencies():
    """Behavior packs that depend on a resource pack we re-versioned: point them at the new version."""
    for n in os.listdir(os.path.join(BDS, "behavior_packs")):
        mp = os.path.join(BDS, "behavior_packs", n, "manifest.json")
        if not n.startswith("addon_") or not os.path.exists(mp):
            continue
        try:
            mm = loads_manifest(mp)
        except Exception:
            continue
        changed = False
        for dep in mm.get("dependencies", []):
            if dep.get("uuid") in BUMPED:
                dep["version"] = BUMPED[dep["uuid"]]; changed = True
        if changed:
            json.dump(mm, open(mp, "w", encoding="utf-8"), indent=1, ensure_ascii=False)


def loads_manifest(p):
    import sys
    sys.path.insert(0, os.path.join(REPO, "tools", "nini"))
    from player_patch import loads_lenient
    return loads_lenient(open(p, encoding="utf-8-sig").read())


def patch_player_files(folder, name):
    """If an add-on ships its own player file, put 妮妮's model into it too (otherwise whichever player
    file wins decides whether she shows up)."""
    import sys
    sys.path.insert(0, os.path.join(REPO, "tools", "nini"))
    from player_patch import patch, loads_lenient
    found = False
    subs = sorted(os.listdir(os.path.join(folder, "subpacks"))) if os.path.isdir(os.path.join(folder, "subpacks")) else []
    if subs:
        report.append(f"  {name!s:.40} has subpacks: {', '.join(subs)[:200]}")
    for root, _, files in os.walk(folder):
        if "entity" not in root.replace("\\", "/").split("/"):
            continue
        for fn in files:
            if not fn.endswith(".json"):
                continue
            p = os.path.join(root, fn)
            try:
                pe = loads_lenient(open(p, encoding="utf-8-sig").read())
                note = patch(pe)
            except Exception as e:
                if "player" in fn: report.append(f"  ! could not read {os.path.relpath(p, folder)}: {e}")
                continue
            if note:
                json.dump(pe, open(p, "w", encoding="utf-8"), indent=1, ensure_ascii=False)
                report.append(f"  player file in {name!s:.40}: {os.path.relpath(p, folder)} -> 妮妮 model {note}")
                found = True
    return found


def main():
    # remove add-on packs from earlier runs so a removed add-on really goes away
    for sub in ("behavior_packs", "resource_packs"):
        base = os.path.join(BDS, sub)
        for n in os.listdir(base):
            if n.startswith("addon_"):
                shutil.rmtree(os.path.join(base, n), ignore_errors=True)
    all_bp, all_rp = [], []
    urls = read_list()
    report.append(f"add-ons listed: {len(urls)}")
    for i, url in enumerate(urls, 1):
        try:
            f = download(url)
            report.append(f" [{i}] {os.path.basename(f)} ({os.path.getsize(f) // 1024} KB)")
            bp, rp = install(f, i)
            all_bp += bp
            all_rp += rp
        except Exception as e:
            report.append(f" [{i}] FAILED {url}: {e}")
    fix_dependencies()
    os.makedirs(WORLD, exist_ok=True)
    json.dump(all_bp + [AIC_BP], open(os.path.join(WORLD, "world_behavior_packs.json"), "w"), indent=1)
    json.dump([AIC_RP] + all_rp, open(os.path.join(WORLD, "world_resource_packs.json"), "w"), indent=1)  # ours on top: our player model wins over add-ons
    print("\n".join(report))


main()
