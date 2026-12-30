#!/usr/bin/env python3
"""Check candidate add-ons (addons/candidates.txt) WITHOUT installing them.
Usage: check_addons.py <repo> <bds dir> <world dir>   -> report on stdout
For each candidate: packs, versions, min engine, script modules, size, Chinese text, and clashes with
what the world already uses (same pack UUID, same entity/item/block identifiers, same overriding files)."""
import json, os, re, shutil, subprocess, sys, tempfile, urllib.parse, zipfile

REPO, BDS, WORLD = sys.argv[1:4]
CACHE = "/opt/mcai/addons-cache"
sys.path.insert(0, os.path.join(REPO, "tools", "nini"))
try:
    from player_patch import loads_lenient
except Exception:
    def loads_lenient(s):
        return json.loads("\n".join(l for l in s.splitlines() if not l.strip().startswith("//")))

# files every pack may ship that Bedrock merges (not a clash)
MERGED = re.compile(r"(^|/)(manifest\.json|pack_icon\.png|contents\.json|textures_list\.json|texts/[^/]+\.(lang|json)|"
                    r"textures/(terrain_texture|item_texture|flipbook_textures)\.json|sounds\.json|sounds/sound_definitions\.json|"
                    r"sounds/music_definitions\.json|blocks\.json|biomes_client\.json|ui/_ui_defs\.json|ui/_global_variables\.json|"
                    r"splashes\.json|loading_messages\.json|signatures\.json)$", re.I)


def read_list(name):
    p = os.path.join(REPO, "addons", name)
    if not os.path.exists(p):
        return []
    return [l.split("#", 1)[0].strip() for l in open(p, encoding="utf-8") if l.split("#", 1)[0].strip()]


def download(url):
    os.makedirs(CACHE, exist_ok=True)
    dest = os.path.join(CACHE, urllib.parse.unquote(url.rstrip("/").split("/")[-1]))
    if not os.path.exists(dest) or os.path.getsize(dest) == 0:
        for u in [url, url.replace("mediafilez.forgecdn.net", "edge.forgecdn.net")]:
            if subprocess.run(["curl", "-fsSL", "-A", "Mozilla/5.0", "--retry", "3", "-o", dest + ".part", u]).returncode == 0:
                os.replace(dest + ".part", dest)
                break
        else:
            raise RuntimeError("download failed")
    return dest


def unpack(src):
    work = tempfile.mkdtemp()
    with zipfile.ZipFile(src) as z:
        z.extractall(work)
    changed, seen = True, set()
    while changed:
        changed = False
        for d, _, fs in os.walk(work):
            for f in fs:
                fp = os.path.join(d, f)
                if f.lower().endswith((".mcpack", ".zip", ".mcaddon")) and fp not in seen:
                    seen.add(fp)
                    try:
                        with zipfile.ZipFile(fp) as z:
                            z.extractall(fp + "_x")
                        changed = True
                    except zipfile.BadZipFile:
                        pass
    return work, [d for d, _, fs in os.walk(work) if "manifest.json" in fs]


def manifest(d):
    return loads_lenient(open(os.path.join(d, "manifest.json"), encoding="utf-8-sig").read())


def pack_info(d):
    m = manifest(d)
    h = m.get("header", {})
    types = {x.get("type") for x in m.get("modules", [])}
    files, ids = {}, {}
    size = 0
    for root, _, fs in os.walk(d):
        for f in fs:
            p = os.path.join(root, f)
            rel = os.path.relpath(p, d).replace("\\", "/")
            if rel.startswith("subpacks/"):
                rel = "/".join(rel.split("/")[2:])
            size += os.path.getsize(p)
            files[rel] = p
            if f.endswith(".json") and rel.split("/")[0] in ("entities", "entity", "items", "blocks", "attachables", "recipes", "loot_tables", "spawn_rules", "biomes", "features", "feature_rules"):
                try:
                    j = loads_lenient(open(p, encoding="utf-8-sig").read())
                except Exception:
                    continue
                for v in j.values() if isinstance(j, dict) else []:
                    if isinstance(v, dict):
                        desc = v.get("description", {})
                        ident = desc.get("identifier") if isinstance(desc, dict) else None
                        if ident:
                            ids.setdefault(rel.split("/")[0] + ":" + ident, rel)
    return {"dir": d, "name": h.get("name", "?"), "uuid": h.get("uuid"), "version": h.get("version"),
            "min_engine": h.get("min_engine_version"), "kind": "resource" if "resources" in types else ("behavior" if types & {"data", "script"} else ",".join(map(str, types))),
            "script": "script" in types,
            "deps": [f"{x.get('module_name')}@{x.get('version')}" for x in m.get("dependencies", []) if x.get("module_name")],
            "files": files, "ids": ids, "mb": round(size / 1048576, 1),
            "zh": any(re.search(r"texts/zh_(CN|TW)\.lang$", r) for r in files)}


def installed_packs():
    out = []
    for kind, jf in (("behavior", "world_behavior_packs.json"), ("resource", "world_resource_packs.json")):
        try:
            entries = json.load(open(os.path.join(WORLD, jf)))
        except Exception:
            continue
        want = {e["pack_id"] for e in entries}
        base = os.path.join(BDS, kind + "_packs")
        for n in os.listdir(base):
            d = os.path.join(base, n)
            try:
                if os.path.exists(os.path.join(d, "manifest.json")) and manifest(d).get("header", {}).get("uuid") in want:
                    out.append(pack_info(d))
            except Exception:
                pass
    return out


def clashes(a, b):
    notes = []
    if a["uuid"] == b["uuid"]:
        notes.append("SAME PACK UUID")
    if a["kind"] != b["kind"]:
        return notes
    same_ids = sorted(set(a["ids"]) & set(b["ids"]))
    if same_ids:
        notes.append(f"{len(same_ids)} same identifiers: " + ", ".join(i.split(":", 1)[1] for i in same_ids[:8]))
    same_files = sorted(f for f in set(a["files"]) & set(b["files"]) if not MERGED.search(f))
    if same_files:
        notes.append(f"{len(same_files)} same files (one replaces the other): " + ", ".join(same_files[:8]))
    return notes


def main():
    urls = read_list("candidates.txt")
    if not urls:
        print("no candidates")
        return
    print("=== add-on check (NOT installed)")
    base = installed_packs()
    print("world now uses: " + "; ".join(f"{p['name']!s:.40} ({p['kind']})" for p in base))
    cands = []
    for url in urls:
        name = urllib.parse.unquote(url.rstrip("/").split("/")[-1])
        print(f"\n## {name}")
        try:
            f = download(url)
        except Exception as e:
            print(f"  ! {e}")
            continue
        print(f"  file {round(os.path.getsize(f) / 1048576, 1)} MB")
        work, dirs = unpack(f)
        packs = []
        for d in dirs:
            try:
                packs.append(pack_info(d))
            except Exception as e:
                print(f"  ! bad manifest {os.path.basename(d)}: {e}")
        for p in packs:
            print(f"  {p['kind']:8} {p['name']!s:.50} v{p['version']} min_engine={p['min_engine']} unpacked={p['mb']}MB"
                  f" ids={len(p['ids'])} chinese={'yes' if p['zh'] else 'NO'} {' '.join(p['deps'])}")
            hits = []
            for q in base:
                for n in clashes(p, q):
                    hits.append(f"vs {q['name']!s:.30}: {n}")
            for c in cands:
                for q in c:
                    for n in clashes(p, q):
                        hits.append(f"vs candidate {q['name']!s:.30}: {n}")
            print("    clashes: " + ("none" if not hits else ""))
            for h in hits:
                print("     - " + h[:400])
            vanilla = sorted(i.split(":", 1)[1] for i in p["ids"] if ":minecraft:" in i)
            if vanilla:
                print(f"    changes vanilla things: {', '.join(vanilla[:12])}")
        cands.append(packs)
        shutil.rmtree(work, ignore_errors=True)
    print("\n=== check finished")


main()
