"""Give a resource pack a Chinese language file (texts/zh_CN.lang) if it only has English.
Each English line is looked up in: 1) addons/lang/zh_CN-extra.lang (by key), 2) Java mod translations
(addons/lang/*_java_en_us.json + *_java_zh_cn.json, matched by key or by identical English text).
Lines still untranslated stay English and are listed in /opt/mcai/lang-missing.txt."""
import glob, json, os, re

MISSING = "/opt/mcai/lang-missing.txt"


def _lang(path):
    out = {}
    for line in open(path, encoding="utf-8-sig", errors="replace"):
        line = line.rstrip("\r\n")
        if "=" not in line or line.lstrip().startswith("#"):
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.split("\t#", 1)[0].rstrip()
    return out


def _java_tables(repo):
    by_key, by_text = {}, {}
    for en in glob.glob(os.path.join(repo, "addons", "lang", "*_java_en_us.json")):
        zh = en.replace("_en_us.json", "_zh_cn.json")
        if not os.path.exists(zh):
            continue
        e, z = json.load(open(en, encoding="utf-8")), json.load(open(zh, encoding="utf-8"))
        for k, v in e.items():
            if k in z and isinstance(v, str):
                by_text.setdefault(v.strip().lower(), z[k])
                # java key block.farmersdelight.cabbage -> remember "farmersdelight:cabbage"
                m = re.match(r"(?:block|item|entity|effect|enchantment)\.([a-z0-9_]+)\.([a-z0-9_]+)$", k)
                if m:
                    by_key[f"{m.group(1)}:{m.group(2)}"] = z[k]
    return by_key, by_text


def add_chinese(folder, repo, report):
    texts = os.path.join(folder, "texts")
    en = os.path.join(texts, "en_US.lang")
    if not os.path.exists(en) or os.path.exists(os.path.join(texts, "zh_CN.lang")):
        return False
    extra = _lang(os.path.join(repo, "addons", "lang", "zh_CN-extra.lang")) if os.path.exists(os.path.join(repo, "addons", "lang", "zh_CN-extra.lang")) else {}
    by_key, by_text = _java_tables(repo)
    lines, missing, n = [], [], 0
    for k, v in _lang(en).items():
        zh = extra.get(k)
        if zh is None:
            m = re.match(r"(?:tile|item|entity|block)\.([a-z0-9_]+:[a-z0-9_]+)\.name$", k)
            zh = (by_key.get(m.group(1)) if m else None) or by_text.get(v.strip().lower())
        if zh:
            n += 1
        else:
            zh = v
            missing.append(f"{k}={v}")
        lines.append(f"{k}={zh}")
    if n == 0:  # nothing we know how to translate (not one of our add-ons): leave the pack alone
        return False
    open(os.path.join(texts, "zh_CN.lang"), "w", encoding="utf-8").write("\n".join(lines) + "\n")
    lj = os.path.join(texts, "languages.json")
    try:
        langs = json.load(open(lj, encoding="utf-8-sig"))
    except Exception:
        langs = ["en_US"]
    if "zh_CN" not in langs:
        langs.append("zh_CN")
        json.dump(langs, open(lj, "w", encoding="utf-8"), ensure_ascii=False)
    with open(MISSING, "a", encoding="utf-8") as f:
        f.write(f"### {os.path.basename(folder)}  translated {n}/{n + len(missing)}\n" + "\n".join(missing) + "\n")
    report.append(f"  added Chinese to {os.path.basename(folder)}: {n} of {n + len(missing)} lines ({len(missing)} still English, see {MISSING})")
    return True
