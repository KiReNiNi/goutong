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
    w = e.dimension.spawnEntity("aic:waypoint", loc);
    safe(() => w.addEffect("invisibility", 20 * 60 * 60 * 24, { showParticles: false }));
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

// ---------- commands from the AI ----------
const handlers = {
  spawn(c) {
    if (botEntity(c.bot)) return [true, `${c.bot} is already in the world`];
    const p = playerByName(c.args.near_player);
    if (!p) return [false, "No player online to spawn next to"];
    const loc = { x: p.location.x + 1.5, y: p.location.y, z: p.location.z + 1.5 };
    const e = p.dimension.spawnEntity("aic:companion", loc);
    e.nameTag = c.bot;
    bots.set(c.bot, { id: e.id, mode: "idle" });
    world.sendMessage(`§d${c.bot}§r joined the world`);
    return [true, `Spawned ${c.bot} next to ${p.name}`, { location: round(loc) }];
  },
  say(c) {
    world.sendMessage(`<§d${c.bot}§r> ${String(c.args.text).slice(0, 300)}`);
    return [true, "Said it"];
  },
  go_to(c) {
    const b = bots.get(c.bot);
    const { x, y, z } = c.args;
    b.mode = "goto"; b.target = { x, y, z }; b.task = c.id;
    setWaypoint(c.bot, b.target);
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
    b.mode = "attack"; b.targetId = near[0].id; b.task = c.id;
    return null;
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
    if (c.action !== "spawn" && !botEntity(c.bot)) return result(c.id, false, `${c.bot} is not in the world. Use spawn first.`);
    const r = handlers[c.action]?.(c);
    if (r === undefined) return result(c.id, false, `Unknown action ${c.action}`);
    if (r) result(c.id, r[0], r[1], r[2]);
  } catch (err) {
    result(c.id, false, `Error: ${err}`);
  }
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
      if (dist(e.location, b.target) <= ARRIVE_DIST) {
        clearWaypoint(name); b.mode = "idle";
        if (b.task) { result(b.task, true, `${name} arrived`, { location: round(e.location) }); b.task = undefined; }
      }
    } else if (b.mode === "follow") {
      const p = playerByName(b.followName);
      if (!p) { b.mode = "idle"; clearWaypoint(name); continue; }
      if (dist(e.location, p.location) > 4) setWaypoint(name, p.location); else clearWaypoint(name);
    } else if (b.mode === "attack") {
      const t = entityById(b.targetId);
      if (!t) {
        clearWaypoint(name); b.mode = "idle";
        if (b.task) { result(b.task, true, "Target defeated or gone"); b.task = undefined; }
        continue;
      }
      if (dist(e.location, t.location) > 2.5) setWaypoint(name, t.location);
      else { clearWaypoint(name); safe(() => t.applyDamage(5, { cause: "entityAttack", damagingEntity: e })); }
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
  return { time_of_day: safe(() => world.getTimeOfDay()), day: safe(() => world.getDay()), players, companions };
}

async function sync() {
  if (busy) return;
  busy = true;
  let sent = [];
  try {
    const body = JSON.stringify({ state: snapshot(), results: pendingResults, last_error: lastError });
    sent = pendingResults;
    pendingResults = [];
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

system.runTimeout(rediscover, 40);
system.runInterval(tickBots, 10);
system.runInterval(sync, POLL_TICKS);
