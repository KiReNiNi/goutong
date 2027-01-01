#!/usr/bin/env python3
"""Show what an installed add-on's mob can do (read-only): animations, when they play, model bones, behaviour.
Usage: mob_info.py <repo> <bds dir> <name, e.g. hermit_crab>
In the game tools: run_command "mob-info hermit_crab"."""
import json, os, re, sys

REPO, BDS, NAME = sys.argv[1:4]
sys.path.insert(0, os.path.join(REPO, "tools", "nini"))
try:
    from player_patch import loads_lenient
except Exception:
    def loads_lenient(s):
        return json.loads("\n".join(l for l in s.splitlines() if not l.strip().startswith("//")))

ROOTS = [os.path.join(BDS, d) for d in ("resource_packs", "behavior_packs")]


def short(v, n=260):
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    return s if len(s) <= n else s[:n] + "…"


def scan():
    """every json in the add-on packs, by folder kind"""
    for root in ROOTS:
        for pack in sorted(os.listdir(root)) if os.path.isdir(root) else []:
            if not pack.startswith("addon_"):
                continue
            base = os.path.join(root, pack)
            for d, _, fs in os.walk(base):
                for f in fs:
                    if f.lower().endswith(".json"):
                        p = os.path.join(d, f)
                        yield root.endswith("resource_packs"), pack, os.path.relpath(p, base).replace("\\", "/"), p


def load(p):
    try:
        return loads_lenient(open(p, encoding="utf-8-sig", errors="replace").read())
    except Exception as e:
        print(f"! cannot read {os.path.basename(p)}: {e}")
        return {}


files = list(scan())


def kind(rel, name):
    return re.search(rf"(^|/){name}/", rel, re.I)


clients, servers = [], []
for rp, pack, rel, p in files:
    if not (kind(rel, "entity") or kind(rel, "entities")):
        continue
    if NAME not in open(p, encoding="utf-8-sig", errors="replace").read():
        continue
    d = load(p)
    e = d.get("minecraft:client_entity" if rp else "minecraft:entity") or {}
    desc = e.get("description") or {}
    if str(desc.get("identifier", "")).split(":")[-1] == NAME:
        (clients if rp else servers).append((pack, rel, e, desc))

if not clients and not servers:
    print(f"no mob called {NAME} in the add-ons")
    sys.exit()

want_anim, want_ctrl, want_geo = {}, {}, set()
for pack, rel, e, desc in clients:
    print(f"== client file {pack}/{rel}")
    for k in ("geometry", "textures", "particle_effects", "sound_effects", "scripts", "render_controllers"):
        if desc.get(k):
            print(f"{k}: {short(desc[k], 900)}")
    want_geo.update(str(g).split(":")[0] for g in (desc.get("geometry") or {}).values())
    pairs = list((desc.get("animations") or {}).items())
    for c in desc.get("animation_controllers") or []:
        pairs += list(c.items()) if isinstance(c, dict) else [("", c)]
    for alias, full in pairs:
        (want_ctrl if str(full).startswith("controller.") else want_anim).setdefault(str(full), alias)
for pack, rel, e, desc in servers:
    for alias, full in (desc.get("animations") or {}).items():
        (want_ctrl if str(full).startswith("controller.") else want_anim).setdefault(str(full), alias)

seen = set()
out_a, out_c, out_g = [], [], []
for rp, pack, rel, p in files:
    if kind(rel, "animations"):
        for n, a in (load(p).get("animations") or {}).items() if any(w in open(p, encoding="utf-8-sig", errors="replace").read() for w in want_anim) else []:
            if n in want_anim and (n, json.dumps(a)) not in seen:
                seen.add((n, json.dumps(a)))
                out_a.append(f"- {want_anim[n]} = {n} | length {a.get('animation_length', '?')}s | loop {a.get('loop', False)}"
                             f" | bones {', '.join(a.get('bones') or {}) or '-'}"
                             + (f" | {short(a['anim_time_update'])}" if a.get("anim_time_update") else "")
                             + (f" | sounds/timeline {short({k: a[k] for k in ('sound_effects', 'particle_effects', 'timeline') if k in a})}"
                                if any(k in a for k in ("sound_effects", "particle_effects", "timeline")) else "") + f"  [{rel}]")
    elif kind(rel, "animation_controllers"):
        for n, c in (load(p).get("animation_controllers") or {}).items() if any(w in open(p, encoding="utf-8-sig", errors="replace").read() for w in want_ctrl) else []:
            if n in want_ctrl and (n, json.dumps(c)) not in seen:
                seen.add((n, json.dumps(c)))
                out_c.append(f"- {want_ctrl[n]} = {n} (starts in {c.get('initial_state', 'default')})  [{rel}]")
                for s, st in (c.get("states") or {}).items():
                    out_c.append(f"    {s}: plays {short(st.get('animations', []))} -> {short(st.get('transitions', []), 400)}")
    elif kind(rel, "models") and want_geo:
        txt = open(p, encoding="utf-8-sig", errors="replace").read()
        if not any(g in txt for g in want_geo):
            continue
        for g in load(p).get("minecraft:geometry") or []:
            if (g.get("description") or {}).get("identifier") in want_geo:
                out_g.append(f"- {g['description']['identifier']} [{rel}]: " + ", ".join(
                    f"{b.get('name')}({len(b.get('cubes') or [])})" for b in g.get("bones") or []))

print(f"\n== animations ({len(out_a)} found, {len(want_anim)} listed)")
print("\n".join(out_a))
for w, alias in want_anim.items():
    if not any(f"= {w} |" in l for l in out_a):
        print(f"- {alias} = {w} | not in the add-ons (vanilla or missing)")
print("\n== when they play")
print("\n".join(out_c) or "-")
print("\n== model bones (cubes)")
print("\n".join(out_g) or "-")
for pack, rel, e, desc in servers:
    print(f"\n== behaviour file {pack}/{rel}")
    for k in ("properties", "scripts"):
        if desc.get(k):
            print(f"{k}: {short(desc[k], 600)}")
    groups = {"(always)": e.get("components") or {}, **(e.get("component_groups") or {})}
    for g, comps in groups.items():
        print(f"[{g}]")
        for n, v in comps.items():
            print(f"  {n.replace('minecraft:', '')}: {short(v, 220)}")
    for n, v in (e.get("events") or {}).items():
        print(f"event {n}: {short(v, 220)}")
