// AI Companions — runs inside Bedrock Dedicated Server.
// Every second it sends the world state to the bridge and receives commands back.
import { world, system, ItemStack } from "@minecraft/server";
import { http, HttpRequest, HttpRequestMethod, HttpHeader } from "@minecraft/server-net";
import { variables, secrets } from "@minecraft/server-admin";

const BRIDGE_URL = (safe(() => variables.get("bridge_url")) ?? "http://127.0.0.1:8787") + "/game/sync";
const GAME_SECRET = safe(() => secrets.get("game_secret")) ?? "change-me";
const POLL_TICKS = 20; // 1 second
const ARRIVE_DIST = 2.2;
const REACH = 5; // how far a companion can mine/place

const bots = new Map(); // name -> { id, mode, target, waypointId, task }
let pendingResults = [];
let pendingEvents = [];
function event(type, bot, text, data) { pendingEvents.push({ type, bot, text, data, time: Date.now() }); if (pendingEvents.length > 50) pendingEvents.shift(); }
let busy = false;
let lastError = "";

function safe(fn) { try { return fn(); } catch { return undefined; } }
const dim = () => world.getDimension("overworld");
const round = (v) => ({ x: Math.round(v.x * 10) / 10, y: Math.round(v.y * 10) / 10, z: Math.round(v.z * 10) / 10 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const cmd = (d, c) => (d.runCommand ? d.runCommand(c) : d.runCommandAsync(c));

const alive = (e) => !!e && (typeof e.isValid === "function" ? e.isValid() : e.isValid !== false);
function entityById(id) { const e = id ? safe(() => world.getEntity(id)) : undefined; return alive(e) ? e : undefined; }
function botEntity(name) {
  const b = bots.get(name);
  const e = b && entityById(b.id);
  return e;
}
function playerByName(name) {
  const ps = world.getAllPlayers();
  return ps.find((p) => p.name === name) ?? (name ? undefined : ps[0]);
}
function result(id, ok, msg, data) { pendingResults.push({ id, ok, msg, data }); }

// Re-attach to companions that already exist after a server restart.
function rediscover() {
  for (const e of dim().getEntities({ type: "aic:companion" })) {
    if (e.nameTag && !bots.has(e.nameTag)) bots.set(e.nameTag, { id: e.id, mode: "idle" });
  }
  for (const w of dim().getEntities({ type: "aic:waypoint" })) {
    if (![...bots.values()].some((b) => b.waypointId === w.id)) safe(() => w.remove());
  }
}

// ---------- movement via an invisible waypoint the companion "chases" ----------
function setWaypoint(name, loc) {
  const b = bots.get(name);
  const e = botEntity(name);
  if (!b || !e) return false;
  let w = entityById(b.waypointId);
  if (!w) {
    // No invisibility effect: mobs ignore invisible targets. The resource pack gives it an empty model instead.
    w = e.dimension.spawnEntity("aic:waypoint", loc);
    b.waypointId = w.id;
  } else {
    w.teleport(loc);
  }
  e.triggerEvent("aic:start_moving");
  return true;
}
function clearWaypoint(name) {
  const b = bots.get(name);
  if (!b) return;
  const w = entityById(b.waypointId);
  if (w) safe(() => w.remove());
  b.waypointId = undefined;
  const e = botEntity(name);
  if (e) safe(() => e.triggerEvent("aic:stop_moving"));
}


// Find a spot in column (x,z) where the block below is solid and feet/head are free, nearest to y.
const PASSABLE = (t) => t === "minecraft:air" || t.endsWith("grass") || t.includes("flower") || t.endsWith("fern") || t === "minecraft:snow_layer" || t.includes("sapling") || t === "minecraft:deadbush";
function standableNear(d, { x, y, z }) {
  const fx = Math.floor(x), fz = Math.floor(z), fy = Math.floor(y ?? 64);
  const at = (yy) => safe(() => d.getBlock({ x: fx, y: yy, z: fz })?.typeId);
  for (let off = 0; off <= 24; off++) {
    for (const yy of off === 0 ? [fy] : [fy + off, fy - off]) {
      const below = at(yy - 1), feet = at(yy), head = at(yy + 1);
      if (!below || !feet || !head) continue;
      if (!PASSABLE(below) && below !== "minecraft:water" && below !== "minecraft:lava" && PASSABLE(feet) && PASSABLE(head)) return { x: fx + 0.5, y: yy, z: fz + 0.5 };
    }
  }
  return undefined;
}


// Long trips are split into legs of at most LEG blocks (mobs only path-find so far).
const LEG = 14;
function nextLeg(e, target) {
  const dx = target.x - e.location.x, dz = target.z - e.location.z, d = Math.hypot(dx, dz);
  if (d <= LEG) return target;
  const p = { x: e.location.x + (dx / d) * LEG, y: e.location.y, z: e.location.z + (dz / d) * LEG };
  return standableNear(e.dimension, p) ?? target;
}

// ---------- commands from the AI ----------
const handlers = {
  spawn(c) {
    if (botEntity(c.bot)) return [true, `${c.bot} is already in the world`];
    let loc, where;
    if (typeof c.args.x === "number" && typeof c.args.z === "number") {
      loc = { x: c.args.x + 0.5, y: c.args.y ?? 200, z: c.args.z + 0.5 };
      where = `at ${c.args.x} ${c.args.z}`;
    } else {
      const p = playerByName(c.args.near_player);
      if (!p) return [false, "No player online to spawn next to"];
      loc = { x: p.location.x + 1.5, y: p.location.y, z: p.location.z + 1.5 };
      where = `next to ${p.name}`;
    }
    const e = dim().spawnEntity("aic:companion", loc);
    e.nameTag = c.bot;
    bots.set(c.bot, { id: e.id, mode: where.startsWith("next to") ? "follow" : "idle", followName: where.startsWith("next to") ? where.slice(8) : undefined });
    world.sendMessage(`§d${c.bot}§r joined the world`);
    return [true, `Spawned ${c.bot} ${where}`, { location: round(loc) }];
  },
  say(c) {
    world.sendMessage(`<§d${c.bot}§r> ${String(c.args.text).slice(0, 300)}`);
    return [true, "Said it"];
  },
  go_to(c) {
    const b = bots.get(c.bot);
    const e = botEntity(c.bot);
    const spot = standableNear(e.dimension, c.args);
    if (!spot) return [false, `No dry place to stand near ${c.args.x} ${c.args.z} (water, lava, or not loaded)`];
    b.auto = false; b.mode = "goto"; b.target = spot; b.task = c.id; b.stuck = 0; b.lastPos = { ...e.location };
    setWaypoint(c.bot, nextLeg(e, spot));
    return null; // finishes later when it arrives
  },
  follow(c) {
    const p = playerByName(c.args.player);
    if (!p) return [false, "That player is not online"];
    const b = bots.get(c.bot);
    b.mode = "follow"; b.followName = p.name; b.task = undefined;
    return [true, `${c.bot} is now following ${p.name}`];
  },
  stop(c) {
    const b = bots.get(c.bot);
    if (b.task) result(b.task, false, "Cancelled by stop");
    b.mode = "idle"; b.task = undefined; b.targetId = undefined;
    clearWaypoint(c.bot);
    return [true, `${c.bot} stopped`];
  },
  mine_block(c) {
    const e = botEntity(c.bot);
    const { x, y, z } = c.args;
    if (dist(e.location, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) > REACH) return [false, "Too far away. Use go_to first."];
    const block = e.dimension.getBlock({ x, y, z });
    if (!block || block.typeId === "minecraft:air") return [false, "Nothing to mine there"];
    if (block.typeId === "minecraft:bedrock") return [false, "Bedrock can't be mined"];
    const type = block.typeId;
    cmd(e.dimension, `setblock ${x} ${y} ${z} air destroy`);
    system.runTimeout(() => collectItems(c.bot), 5);
    return [true, `Mined ${type}`];
  },
  place_block(c) {
    const e = botEntity(c.bot);
    const { x, y, z, item } = c.args;
    if (dist(e.location, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) > REACH) return [false, "Too far away. Use go_to first."];
    const block = e.dimension.getBlock({ x, y, z });
    if (block && block.typeId !== "minecraft:air" && !block.isLiquid) return [false, `Spot is taken by ${block.typeId}`];
    const id = item.includes(":") ? item : "minecraft:" + item;
    if (!takeItem(e, id, 1)) return [false, `${c.bot} has no ${id}`];
    try { block.setType(id); } catch (err) { giveItem(e, id, 1); return [false, `Can't place ${id}: ${err}`]; }
    return [true, `Placed ${id}`];
  },
  attack(c) {
    const e = botEntity(c.bot);
    const type = c.args.type ? (c.args.type.includes(":") ? c.args.type : "minecraft:" + c.args.type) : undefined;
    const near = e.dimension.getEntities({ location: e.location, maxDistance: 24, type, excludeFamilies: ["aic_companion", "aic_waypoint", "inanimate"], excludeTypes: ["minecraft:player", "minecraft:item"] });
    if (!near.length) return [false, "No target nearby"];
    near.sort((a, b) => dist(a.location, e.location) - dist(b.location, e.location));
    const b = bots.get(c.bot);
    b.auto = false; b.mode = "attack"; b.targetId = near[0].id; b.task = c.id;
    return null;
  },
  command(c) {
    // Run a game command (difficulty, time, weather, gamerule, tp, give...). "op <name>" uses the player API.
    const text = String(c.args.command ?? "").replace(/^\//, "").trim();
    if (!text) return [false, "Empty command"];
    const m = text.match(/^(de)?op\s+"?([^"]+?)"?$/i);
    if (m) {
      const p = playerByName(m[2]);
      if (!p) return [false, `${m[2]} is not online`];
      const want = !m[1];
      const tries = [
        () => p.setOp(want),
        () => { p.commandPermissionLevel = want ? 2 : 0; },
        () => cmd(dim(), text),
      ];
      for (const t of tries) { try { t(); return [true, `${want ? "Opped" : "De-opped"} ${p.name}. They may need to rejoin to see all settings.`]; } catch {} }
      return [false, "Could not change operator status from the script"];
    }
    const r = cmd(dim(), text);
    const n = r && typeof r.successCount === "number" ? r.successCount : undefined;
    return [n !== 0, n === 0 ? "Command ran but did nothing (check the syntax)" : "Done"];
  },
  give_item(c) {
    const e = botEntity(c.bot);
    const p = playerByName(c.args.player);
    if (!p) return [false, "That player is not online"];
    if (dist(e.location, p.location) > 6) return [false, "Too far from the player. Use follow or go_to first."];
    const id = c.args.item.includes(":") ? c.args.item : "minecraft:" + c.args.item;
    const n = Math.max(1, Math.min(64, c.args.count ?? 1));
    if (!takeItem(e, id, n)) return [false, `${c.bot} doesn't have ${n} ${id}`];
    p.dimension.spawnItem(new ItemStack(id, n), p.location);
    return [true, `Gave ${n} ${id} to ${p.name}`];
  },
  craft(c) {
    const e = botEntity(c.bot);
    const times = Math.max(1, Math.min(64, c.args.times ?? 1));
    let made = 0, item = "", why = "";
    for (let i = 0; i < times; i++) {
      const r = craftOnce(e, String(c.args.item));
      if (!r[0]) { why = r[1]; break; }
      item = r[1]; made += r[2];
    }
    if (!made) return [false, `Couldn't craft: ${why}`, { inventory: inventorySummary(e) }];
    return [true, `Made ${made} ${item}${why ? ` (stopped: ${why})` : ""}`, { inventory: inventorySummary(e) }];
  },
  cook(c) {
    const e = botEntity(c.bot);
    if (countMatching(e, eq("furnace")) < 1) return [false, "Need a furnace in my inventory to cook (craft one from 8 cobblestone)"];
    const only = c.args.item ? String(c.args.item).replace(/^minecraft:/, "") : null;
    let cooked = 0, fuelLeft = 0;
    for (const [raw, done] of Object.entries(COOK)) {
      if (only && only !== raw) continue;
      const have = countMatching(e, eq(raw));
      for (let i = 0; i < have; i++) {
        if (fuelLeft <= 0) {
          if (countMatching(e, isCoal)) { takeMatching(e, isCoal, 1); fuelLeft = 8; }
          else if (countMatching(e, isPlanks)) { takeMatching(e, isPlanks, 1); fuelLeft = 1.5; }
          else if (countMatching(e, (id) => !!woodOf(id))) { takeMatching(e, (id) => !!woodOf(id), 1); fuelLeft = 1.5; }
          else break;
        }
        takeMatching(e, eq(raw), 1); giveItem(e, "minecraft:" + done, 1); fuelLeft--; cooked++;
      }
    }
    if (!cooked) return [false, "Nothing cooked: no raw food/ore, or no fuel (coal, charcoal, planks or logs)", { inventory: inventorySummary(e) }];
    return [true, `Cooked ${cooked} item(s)`, { inventory: inventorySummary(e) }];
  },
  scan(c) {
    const e = botEntity(c.bot);
    const r = Math.max(1, Math.min(6, c.args.radius ?? 4));
    const o = { x: Math.floor(e.location.x), y: Math.floor(e.location.y), z: Math.floor(e.location.z) };
    const counts = {}, examples = {};
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
      const pos = { x: o.x + dx, y: o.y + dy, z: o.z + dz };
      const bl = safe(() => e.dimension.getBlock(pos));
      if (!bl || bl.typeId === "minecraft:air") continue;
      counts[bl.typeId] = (counts[bl.typeId] ?? 0) + 1;
      const d = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
      if (!examples[bl.typeId] || d < examples[bl.typeId].d) examples[bl.typeId] = { ...pos, d };
    }
    const blocks = Object.keys(counts).map((t) => ({ type: t, count: counts[t], nearest: { x: examples[t].x, y: examples[t].y, z: examples[t].z } }));
    return [true, `Scanned radius ${r}`, { center: o, blocks }];
  },
};

function runCommandFromAI(c) {
  try {
    if (c.action !== "spawn" && c.action !== "command" && !botEntity(c.bot)) return result(c.id, false, `${c.bot} is not in the world. Use spawn first.`);
    const r = handlers[c.action]?.(c);
    if (r === undefined) return result(c.id, false, `Unknown action ${c.action}`);
    if (r) result(c.id, r[0], r[1], r[2]);
  } catch (err) {
    result(c.id, false, `Error: ${err}`);
  }
}


// ---------- crafting & cooking (the companion has no crafting UI, so recipes live here) ----------
const WOODS = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "pale_oak", "crimson", "warped"];
const isPlanks = (id) => id.endsWith("_planks");
const isWool = (id) => /^minecraft:[a-z_]+_wool$/.test(id);
const isCoal = (id) => id === "minecraft:coal" || id === "minecraft:charcoal";
const isStoneMat = (id) => ["minecraft:cobblestone", "minecraft:cobbled_deepslate", "minecraft:blackstone"].includes(id);
const eq = (x) => (id) => id === "minecraft:" + x;
function woodOf(id) {
  const m = id.match(/^minecraft:(?:stripped_)?([a-z_]+?)_(log|wood|stem|hyphae)$/);
  return m && WOODS.includes(m[1]) ? m[1] : null;
}
function countMatching(e, pred) {
  const inv = container(e); let n = 0;
  if (inv) for (let i = 0; i < inv.size; i++) { const st = inv.getItem(i); if (st && pred(st.typeId)) n += st.amount; }
  return n;
}
function takeMatching(e, pred, n) {
  const inv = container(e); const used = {};
  for (let i = 0; i < inv.size && n > 0; i++) {
    const st = inv.getItem(i);
    if (!st || !pred(st.typeId)) continue;
    const use = Math.min(n, st.amount);
    used[st.typeId] = (used[st.typeId] ?? 0) + use;
    if (use === st.amount) inv.setItem(i, undefined); else { st.amount -= use; inv.setItem(i, st); }
    n -= use;
  }
  return used;
}
function toolSet(prefix, mat) {
  return {
    [prefix + "_pickaxe"]: { needs: [[mat, 3], [eq("stick"), 2]] },
    [prefix + "_axe"]: { needs: [[mat, 3], [eq("stick"), 2]] },
    [prefix + "_sword"]: { needs: [[mat, 2], [eq("stick"), 1]] },
    [prefix + "_shovel"]: { needs: [[mat, 1], [eq("stick"), 2]] },
    [prefix + "_hoe"]: { needs: [[mat, 2], [eq("stick"), 2]] },
  };
}
const RECIPES = {
  stick: { needs: [[isPlanks, 2]], makes: 4 },
  crafting_table: { needs: [[isPlanks, 4]] },
  chest: { needs: [[isPlanks, 8]] },
  furnace: { needs: [[isStoneMat, 8]] },
  torch: { needs: [[isCoal, 1], [eq("stick"), 1]], makes: 4 },
  bread: { needs: [[eq("wheat"), 3]] },
  bed: { needs: [[isWool, 3], [isPlanks, 3]] },
  shield: { needs: [[isPlanks, 6], [eq("iron_ingot"), 1]] },
  bowl: { needs: [[isPlanks, 3]], makes: 4 },
  ladder: { needs: [[eq("stick"), 7]], makes: 3 },
  ...toolSet("wooden", isPlanks), ...toolSet("stone", isStoneMat),
  ...toolSet("iron", eq("iron_ingot")), ...toolSet("diamond", eq("diamond")),
};
const COOK = {
  beef: "cooked_beef", porkchop: "cooked_porkchop", chicken: "cooked_chicken", mutton: "cooked_mutton",
  rabbit: "cooked_rabbit", cod: "cooked_cod", salmon: "cooked_salmon", potato: "baked_potato",
  raw_iron: "iron_ingot", raw_gold: "gold_ingot", raw_copper: "copper_ingot", sand: "glass", cobblestone: "stone",
};
function craftOnce(e, name) {
  const want = name.replace(/^minecraft:/, "");
  if (want === "planks" || want.endsWith("_planks")) {
    const wood = want === "planks" ? null : want.replace(/_planks$/, "");
    const pred = (id) => { const w = woodOf(id); return w && (!wood || w === wood); };
    if (countMatching(e, pred) < 1) return [false, `no ${wood ?? ""} logs`];
    const used = takeMatching(e, pred, 1);
    const w = woodOf(Object.keys(used)[0]);
    giveItem(e, `minecraft:${w}_planks`, 4);
    return [true, `minecraft:${w}_planks`, 4];
  }
  let r = RECIPES[want], out = "minecraft:" + want;
  if (!r) return [false, `I don't know how to make ${want}. I can make: planks, ${Object.keys(RECIPES).join(", ")}`];
  for (const [pred, n] of r.needs) if (countMatching(e, pred) < n) return [false, `not enough materials for ${want}`];
  const used = {};
  for (const [pred, n] of r.needs) Object.assign(used, takeMatching(e, pred, n));
  if (want === "bed") { const wool = Object.keys(used).find(isWool); out = wool.replace(/_wool$/, "_bed"); }
  giveItem(e, out, r.makes ?? 1);
  return [true, out, r.makes ?? 1];
}

// ---------- inventory helpers ----------
function container(e) { return e.getComponent("minecraft:inventory")?.container; }
function giveItem(e, id, n) { return container(e)?.addItem(new ItemStack(id, n)); }
function takeItem(e, id, n) {
  const inv = container(e);
  if (!inv) return false;
  let have = 0;
  for (let i = 0; i < inv.size; i++) { const s = inv.getItem(i); if (s?.typeId === id) have += s.amount; }
  if (have < n) return false;
  for (let i = 0; i < inv.size && n > 0; i++) {
    const s = inv.getItem(i);
    if (s?.typeId !== id) continue;
    const use = Math.min(n, s.amount);
    if (use === s.amount) inv.setItem(i, undefined); else { s.amount -= use; inv.setItem(i, s); }
    n -= use;
  }
  return true;
}
function collectItems(name) {
  const e = botEntity(name);
  if (!e) return;
  for (const it of e.dimension.getEntities({ location: e.location, maxDistance: 6, type: "minecraft:item" })) {
    const stack = it.getComponent("minecraft:item")?.itemStack;
    if (!stack) continue;
    const left = container(e)?.addItem(stack);
    if (!left) safe(() => it.remove());
  }
}
function inventorySummary(e) {
  const inv = container(e), out = {};
  if (!inv) return out;
  for (let i = 0; i < inv.size; i++) { const s = inv.getItem(i); if (s) out[s.typeId] = (out[s.typeId] ?? 0) + s.amount; }
  return out;
}

// ---------- per-tick behaviour ----------
function tickBots() {
  for (const [name, b] of bots) {
    const e = botEntity(name);
    if (!e) continue;
    if (b.mode === "goto") {
      if (Math.hypot(e.location.x - b.target.x, e.location.z - b.target.z) <= ARRIVE_DIST && Math.abs(e.location.y - b.target.y) <= 4) {
        clearWaypoint(name); b.mode = "idle";
        if (b.task) { result(b.task, true, `${name} arrived`, { location: round(e.location) }); b.task = undefined; }
      } else {
        b.stuck = dist(e.location, b.lastPos ?? e.location) < 0.3 ? (b.stuck ?? 0) + 1 : 0;
        b.lastPos = { ...e.location };
        const w = entityById(b.waypointId);
        if (w && Math.hypot(e.location.x - w.location.x, e.location.z - w.location.z) <= 4) setWaypoint(name, nextLeg(e, b.target));
        if (b.stuck >= 10) { // ~5 s without moving
          clearWaypoint(name); b.mode = "idle";
          const close = Math.hypot(e.location.x - b.target.x, e.location.z - b.target.z) <= 4;
          if (b.task) { result(b.task, close, close ? `${name} arrived (as close as it could get)` : `${name} got stuck and can't reach ${round(b.target).x} ${round(b.target).y} ${round(b.target).z}`, { location: round(e.location) }); b.task = undefined; }
          if (!close) event("stuck", name, `${name} got stuck while walking`);
        }
      }
    } else if (b.mode === "follow") {
      const p = playerByName(b.followName);
      if (!p) { clearWaypoint(name); continue; } // player offline: wait here and resume when they come back
      if (dist(e.location, p.location) > 4) setWaypoint(name, p.location); else clearWaypoint(name);
    } else if (b.mode === "attack") {
      const t = entityById(b.targetId);
      if (!t) {
        clearWaypoint(name);
        if (b.auto) { b.mode = b.prevMode === "goto" ? "idle" : (b.prevMode ?? "idle"); b.auto = false; event("fight_over", name, `${name} won the fight`); }
        else b.mode = "idle";
        if (b.task) { result(b.task, true, "Target defeated or gone"); b.task = undefined; }
        system.runTimeout(() => collectItems(name), 10);
        continue;
      }
      if (dist(e.location, t.location) > 2.5) setWaypoint(name, t.location);
      else { clearWaypoint(name); safe(() => t.applyDamage(5, { cause: "entityAttack", damagingEntity: e })); }
    }
  }
}


// ---------- instincts: run all the time, no AI needed ----------
const HOSTILE = ["monster"];
const LOW_HP = 12, SAFE_HP = 24;
function nearestHostile(d, loc, radius) {
  const list = safe(() => d.getEntities({ location: loc, maxDistance: radius, families: HOSTILE })) ?? [];
  list.sort((a, b) => dist(a.location, loc) - dist(b.location, loc));
  return list[0];
}
function startAutoAttack(name, b, target, why) {
  if (b.mode === "attack") return;
  b.prevMode = b.mode; b.prevTask = b.task; b.task = undefined;
  b.mode = "attack"; b.targetId = target.id; b.auto = true;
  event("fight", name, `${name} is fighting a ${target.typeId.replace("minecraft:", "")} (${why})`);
}
function instincts() {
  for (const [name, b] of bots) {
    const e = botEntity(name);
    if (!e) continue;
    const hp = safe(() => e.getComponent("minecraft:health").currentValue) ?? 40;
    // low health: stop fighting, run to the player, heal up
    if (hp < LOW_HP && !b.retreating) {
      b.retreating = true; b.auto = false; b.targetId = undefined;
      const p = playerByName(b.followName);
      if (p) { b.mode = "follow"; b.followName = p.name; } else { b.mode = "idle"; clearWaypoint(name); }
      world.sendMessage(`<§d${name}§r> 我快不行了，先撤！`);
      event("low_health", name, `${name} is badly hurt (${Math.round(hp)}/40) and retreating`);
    }
    if (b.retreating && hp >= SAFE_HP) b.retreating = false;
    // slow regeneration out of combat
    if (b.mode !== "attack" && hp < 40 && (system.currentTick % 100) < 10) safe(() => e.getComponent("minecraft:health").setCurrentValue(Math.min(40, hp + 2)));
    // guard: hit monsters close to me or to the player I follow
    if (!b.retreating && (b.mode === "idle" || b.mode === "follow")) {
      const p = b.mode === "follow" ? playerByName(b.followName) : undefined;
      const m = nearestHostile(e.dimension, e.location, 10) ?? (p ? nearestHostile(p.dimension, p.location, 12) : undefined);
      if (m) startAutoAttack(name, b, m, p ? `protecting ${p.name}` : "self-defense");
    }
  }
}
// fight back when hit (but never attack players)
safe(() => world.afterEvents.entityHurt.subscribe((ev) => {
  const e = ev.hurtEntity;
  if (e?.typeId !== "aic:companion") return;
  const name = e.nameTag, b = bots.get(name), src = ev.damageSource?.damagingEntity;
  if (!b || !src || src.typeId === "minecraft:player" || src.typeId === "aic:companion" || b.retreating) return;
  startAutoAttack(name, b, src, "it attacked me");
}));
// player joins / leaves: tell the AI
safe(() => world.afterEvents.playerSpawn.subscribe((ev) => {
  if (!ev.initialSpawn) return;
  const p = ev.player;
  event("player_joined", undefined, `${p.name} joined the game`);
  // the server is allow-listed, so whoever gets in is the owner: make them operator
  for (const t of [() => p.setOp(true), () => { p.commandPermissionLevel = 2; }]) { try { t(); break; } catch {} }
  // idle companions go back to following
  for (const [, b] of bots) if (b.mode === "idle") { b.mode = "follow"; b.followName = p.name; }
}));
safe(() => world.afterEvents.playerLeave.subscribe((ev) => event("player_left", undefined, `${ev.playerName} left the game`)));
// in-game chat (needs the beta chat event; silently skipped if not available)
safe(() => world.afterEvents.chatSend.subscribe((ev) => {
  event("chat", undefined, `${ev.sender.name}: ${ev.message}`, { from: ev.sender.name, message: ev.message });
  quickChatCommand(ev.sender, ev.message);
}));
// simple chat commands that work even without the AI: "Claude 过来" / "Claude 停" / "Claude 打"
function quickChatCommand(player, msg) {
  for (const [name, b] of bots) {
    if (!msg.toLowerCase().includes(name.toLowerCase())) continue;
    if (/过来|跟着|跟我|come|follow/i.test(msg)) { b.mode = "follow"; b.followName = player.name; b.auto = false; world.sendMessage(`<§d${name}§r> 来了！`); }
    else if (/停|别动|stop|stay/i.test(msg)) { b.mode = "idle"; b.auto = false; clearWaypoint(name); world.sendMessage(`<§d${name}§r> 好，我不动了。`); }
    else if (/打|攻击|attack|fight/i.test(msg)) {
      const e = botEntity(name); const m = e && nearestHostile(e.dimension, player.location, 16);
      if (m) startAutoAttack(name, b, m, `${player.name} told me to`); else world.sendMessage(`<§d${name}§r> 附近没看到怪物。`);
    }
  }
}

function snapshot() {
  const players = world.getAllPlayers().map((p) => ({
    name: p.name,
    location: round(p.location),
    health: safe(() => Math.round(p.getComponent("minecraft:health").currentValue)),
  }));
  const companions = [];
  for (const [name, b] of bots) {
    const e = botEntity(name);
    if (!e) { companions.push({ name, present: false }); continue; }
    const nearby = e.dimension
      .getEntities({ location: e.location, maxDistance: 16, excludeFamilies: ["aic_waypoint"] })
      .filter((x) => x.id !== e.id)
      .slice(0, 20)
      .map((x) => ({ type: x.typeId, name: x.nameTag || undefined, location: round(x.location) }));
    companions.push({
      name, present: true, mode: b.mode,
      location: round(e.location),
      health: safe(() => Math.round(e.getComponent("minecraft:health").currentValue)),
      inventory: inventorySummary(e),
      nearby,
    });
  }
  return { chat_supported: !!safe(() => world.afterEvents.chatSend), time_of_day: safe(() => world.getTimeOfDay()), day: safe(() => world.getDay()), players, companions };
}

async function sync() {
  if (busy) return;
  busy = true;
  let sent = [];
  try {
    const sentEvents = pendingEvents;
    const body = JSON.stringify({ state: snapshot(), results: pendingResults, events: pendingEvents, last_error: lastError });
    sent = pendingResults;
    pendingResults = [];
    pendingEvents = [];
    const req = new HttpRequest(BRIDGE_URL);
    req.method = HttpRequestMethod.Post;
    req.body = body;
    req.timeout = 5;
    req.headers = [new HttpHeader("Content-Type", "application/json"), new HttpHeader("X-Game-Secret", GAME_SECRET)];
    const res = await http.request(req);
    if (res.status !== 200) { pendingResults = sent.concat(pendingResults); lastError = `bridge status ${res.status}`; return; }
    lastError = "";
    const { commands = [] } = JSON.parse(res.body || "{}");
    for (const c of commands) runCommandFromAI(c);
  } catch (err) {
    pendingResults = sent.concat(pendingResults);
    lastError = String(err);
  } finally {
    busy = false;
  }
}

system.runInterval(() => safe(rediscover), 100);
system.runInterval(tickBots, 10);
system.runInterval(() => safe(instincts), 10);
system.runInterval(sync, POLL_TICKS);
