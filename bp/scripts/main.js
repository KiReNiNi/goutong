// AI Companions — runs inside Bedrock Dedicated Server.
// Every second it sends the world state to the bridge and receives commands back.
import { world, system, ItemStack, EnchantmentType, BlockTypes } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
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

// Each AI's look (resource pack render controller picks model + texture by this property). 0 = Steve.
const SKINS = { Claude: 1, GPT: 2 };
function applySkin(e) {
  const want = SKINS[e.nameTag] ?? 0;
  if (safe(() => e.getProperty("aic:skin")) !== want) safe(() => e.setProperty("aic:skin", want));
}

// Re-attach to companions that already exist after a server restart.
function rediscover() {
  for (const e of dim().getEntities({ type: "aic:companion" })) {
    claimBody(e);
    if (alive(e)) applySkin(e);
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
  b.goal = { ...loc };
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
  b.goal = undefined;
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

// ---------- not being in the way: out of the player's hole, off the block they stand on ----------
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
function inTightSpot(p) { // a pit or shaft: at most one side open next to them
  const d = p.dimension, x = Math.floor(p.location.x), y = Math.floor(p.location.y + 0.2), z = Math.floor(p.location.z);
  const open = (a, b) => [0, 1].every((h) => PASSABLE(safe(() => d.getBlock({ x: a, y: y + h, z: b })?.typeId) ?? "x") || WATERY(safe(() => d.getBlock({ x: a, y: y + h, z: b })?.typeId) ?? "x"));
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([a, b]) => open(x + a, z + b)).length <= 1;
}
function inTheWay(e, p) {
  const h = flat(e.location, p.location), dy = Math.abs(e.location.y - p.location.y);
  return (h < 1 && dy < 2.2) || (h < 1.6 && dy < 6 && inTightSpot(p));
}
function giveWay(name, e, p) { // hop to the nearest free spot a few blocks from the player
  const b = bots.get(name), d = e.dimension, now = system.currentTick;
  if (!b || ridingBoat(e) || now - (b.wayAt ?? -99) < 10) return false;
  b.wayAt = now;
  const spots = [], floors = inTightSpot(p) ? 8 : 1; // indoors: stay on this floor
  for (let dx = -6; dx <= 6; dx++) for (let dz = -6; dz <= 6; dz++) {
    const h = Math.hypot(dx, dz); if (h < 2 || h > 6) continue;
    const s = standableNear(d, { x: p.location.x + dx, y: p.location.y, z: p.location.z + dz });
    if (!s || Math.abs(s.y - p.location.y) > floors || flat(s, p.location) < 2) continue;
    const lava = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, c]) => (safe(() => d.getBlock({ x: s.x + a, y: s.y, z: s.z + c })?.typeId) ?? "").includes("lava"));
    if (!lava) spots.push([h + Math.abs(s.y - p.location.y) * 1.5, s]);
  }
  if (!spots.length) return false;
  spots.sort((a, c) => a[0] - c[0]);
  clearWaypoint(name); safe(() => e.teleport(spots[0][1]));
  return true;
}
function keepClear() {
  for (const [name, b] of bots) {
    const e = botEntity(name); if (!e || b.mode === "attack") continue;
    for (const p of world.getAllPlayers()) if (p.dimension.id === e.dimension.id && inTheWay(e, p)) { giveWay(name, e, p); break; }
  }
}

// ---------- getting unstuck like a player: hop, jump down, pillar up, dig a step ----------
const BUILD_BLOCKS = ["dirt", "cobblestone", "cobbled_deepslate", "stone", "andesite", "diorite", "granite", "tuff", "netherrack", "sand", "gravel", "oak_planks", "spruce_planks", "birch_planks"].map((n) => "minecraft:" + n);
// only dig natural ground, never anything someone built (village houses, the player's base)
const DIGGABLE = new Set(["dirt", "grass_block", "coarse_dirt", "rooted_dirt", "podzol", "mud", "clay", "sand", "red_sand", "gravel", "stone", "deepslate", "granite", "diorite", "andesite", "tuff", "sandstone", "red_sandstone", "terracotta", "snow", "netherrack"].map((n) => "minecraft:" + n));
function unstick(name, e, target, stuck) {
  if (isWet(e) || stuck < 4 || stuck % 2) return; // ~2 s without moving, then every second
  const dx = target.x - e.location.x, dz = target.z - e.location.z, h = Math.hypot(dx, dz) || 1;
  const dy = target.y - e.location.y, ux = dx / h, uz = dz / h;
  const d = e.dimension, fx = Math.floor(e.location.x), fy = Math.floor(e.location.y), fz = Math.floor(e.location.z);
  const at = (x, y, z) => safe(() => d.getBlock({ x, y, z })?.typeId);
  if (dy < -1.5) { // target is below (on a roof / ledge): step off the edge, no fall damage
    safe(() => e.applyImpulse({ x: ux * 0.6, y: 0.25, z: uz * 0.6 }));
    return;
  }
  if (dy <= 1.5 || stuck < 8) { // same level or first tries: jump forward
    safe(() => e.applyImpulse({ x: ux * 0.35, y: 0.55, z: uz * 0.35 }));
    return;
  }
  // target is higher (in a pit): pillar up with a block from my bag, like a player
  const blk = BUILD_BLOCKS.find((id) => countMatching(e, (t) => t === id) > 0);
  if (blk && PASSABLE(at(fx, fy + 2, fz) ?? "minecraft:air")) {
    safe(() => e.applyImpulse({ x: 0, y: 0.62, z: 0 }));
    system.runTimeout(() => {
      if (!alive(e)) return;
      if (PASSABLE(at(fx, fy, fz) ?? "x") && takeItem(e, blk, 1)) safe(() => d.setBlockType({ x: fx, y: fy, z: fz }, blk));
    }, 7);
    return;
  }
  // no blocks: dig a step toward the target and hop up it
  const sx = fx + Math.round(ux), sz = fz + Math.round(uz);
  for (const yy of [fy + 1, fy + 2]) {
    const t = at(sx, yy, sz);
    if (t && DIGGABLE.has(t) && (requiredTier(t) <= 1 || canBreak(e, t))) safe(() => cmd(d, `setblock ${sx} ${yy} ${sz} air destroy`));
  }
  const above = at(fx, fy + 2, fz);
  if (above && DIGGABLE.has(above) && (requiredTier(above) <= 1 || canBreak(e, above))) safe(() => cmd(d, `setblock ${fx} ${fy + 2} ${fz} air destroy`));
  system.runTimeout(() => { if (alive(e)) safe(() => e.applyImpulse({ x: ux * 0.3, y: 0.55, z: uz * 0.3 })); }, 4);
}

// ---------- commands from the AI ----------
const handlers = {
  spawn(c) {
    if (!botEntity(c.bot)) safe(rediscover);
    if (botEntity(c.bot)) return [true, `${c.bot} is already in the world`, { location: round(botEntity(c.bot).location) }];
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
    applySkin(e);
    bots.set(c.bot, { id: e.id, mode: where.startsWith("next to") ? "follow" : "idle", followName: where.startsWith("next to") ? where.slice(8) : undefined });
    world.sendMessage(`§d${c.bot}§r joined the world`);
    const back = safe(() => restoreBag(c.bot, e)) ?? 0;
    saveBody(c.bot, e);
    return [true, `Spawned ${c.bot} ${where}${back ? ` (got back ${back} items I had before)` : ""}`, { location: round(loc), inventory: inventorySummary(e) }];
  },
  say(c) {
    world.sendMessage(`<§d${c.bot}§r> ${String(c.args.text).slice(0, 300)}`);
    return [true, "Said it"];
  },
  go_to(c) {
    const b = bots.get(c.bot);
    const e = botEntity(c.bot);
    const boat = ridingBoat(e);
    if (boat) { // row there
      if (!isDriver(e, boat)) return [false, "I'm a passenger in this boat; whoever got in first steers"];
      b.auto = false; b.mode = "goto"; b.target = { x: c.args.x + 0.5, y: e.location.y, z: c.args.z + 0.5 }; b.task = c.id; b.sailStuck = 0;
      return null;
    }
    const { x, z } = c.args, y = c.args.y ?? e.location.y;
    let spot = waterAt(e.dimension, { x, y, z }) ? { x: x + 0.5, y, z: z + 0.5 } : standableNear(e.dimension, { x, y, z });
    if (!spot) { const top = waterSurface(e.dimension, { x, y, z }); if (top !== undefined) spot = { x: x + 0.5, y: top, z: z + 0.5 }; }
    if (!spot) return [false, `Can't see a place to stand or swim near ${x} ${z} (lava, or not loaded because it is too far from the player). Go in shorter steps.`];
    b.auto = false; b.mode = "goto"; b.target = spot; b.task = c.id; b.stuck = 0; b.lastPos = { ...e.location };
    setWaypoint(c.bot, nextLeg(e, spot));
    return null; // finishes later when it arrives
  },
  follow(c) {
    const p = playerByName(c.args.player);
    if (!p) return [false, "That player is not online"];
    const b = bots.get(c.bot);
    b.mode = "follow"; b.followName = p.name; b.task = undefined; b.anchor = false; b.stay = false;
    return [true, `${c.bot} is now following ${p.name}`];
  },
  stop(c) {
    const b = bots.get(c.bot);
    b.sail = undefined; b.boardUntil = 0; b.anchor = !!ridingBoat(botEntity(c.bot));
    if (b.task) result(b.task, false, "Cancelled by stop");
    b.mode = "idle"; b.task = undefined; b.targetId = undefined; b.fish = undefined; b.job = null; b.giftUntil = 0; b.stay = true;
    clearWaypoint(c.bot);
    return [true, `${c.bot} stopped`];
  },
  boat(c) {
    const b = bots.get(c.bot), e = botEntity(c.bot);
    if (c.args.action === "leave") {
      if (!leaveBoat(c.bot, b, e)) return [false, "I'm not in a boat"];
      b.boardUntil = 0; b.noBoatUntil = system.currentTick + 20 * 60;
      return [true, "Got out of the boat"];
    }
    if (ridingBoat(e)) return [true, "Already in a boat"];
    b.noBoatUntil = 0; b.stay = false; b.boardUntil = system.currentTick + 20 * 30;
    const theirs = ridingBoat(playerByName(b.followName));
    if (!boardStep(c.bot, b, e, theirs) && !ridingBoat(e)) { b.boardUntil = 0; return [false, "No boat: none empty within 12 blocks, no free seat with the player, none in my bag (or no water close by), and not enough planks (5 of one wood) to make one"]; }
    return [true, ridingBoat(e) ? "In the boat" : "On my way to the boat"];
  },
  fish(c) {
    const b = bots.get(c.bot), e = botEntity(c.bot);
    if (c.args.action === "stop") {
      if (!b.fish) return [false, "I'm not fishing"];
      const f = b.fish; endFish(c.bot, b); return [true, "Stopped fishing", { caught: f.caught }];
    }
    return startFish(c.bot, b, e, c.args.until);
  },
  pick_up(c) {
    const b = bots.get(c.bot), e = botEntity(c.bot);
    const type = c.args.item ? (c.args.item.includes(":") ? c.args.item : "minecraft:" + c.args.item) : undefined;
    const all = droppedItems(e.dimension, e.location, FETCH_LOOK), seen = all.filter((i) => type ? itemStackOf(i).typeId === type : isGift(c.bot, i));
    if (!seen.length && type) return [false, `No dropped ${type} within ${FETCH_LOOK} blocks`];
    if (!seen.length) {
      b.giftUntil = system.currentTick + GIFT_WAIT;
      const ids = [...new Set(all.map((i) => itemStackOf(i).typeId))].slice(0, 8);
      return [true, `Nothing thrown at me yet, so I have NOT picked anything up. What the player throws at me in the next 30 s I take.${ids.length ? ` Lying around (left alone unless named in item): ${ids.join(", ")}` : ""}`];
    }
    if (ridingBoat(e)) { leaveBoat(c.bot, b, e); b.noBoatUntil = system.currentTick + 20 * 40; }
    if (b.task) result(b.task, false, "Cancelled: picking things up instead");
    b.badItems = new Set(); startFetch(b, type, type ?? "gift"); b.task = c.id;
    return null;
  },
  mine_block(c) {
    const e = botEntity(c.bot);
    const { x, y, z } = c.args;
    if (dist(e.location, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) > REACH) return [false, "Too far away. Use go_to first."];
    const block = e.dimension.getBlock({ x, y, z });
    if (!block || block.typeId === "minecraft:air") return [false, "Nothing to mine there"];
    if (block.typeId === "minecraft:bedrock") return [false, "Bedrock can't be mined"];
    const type = block.typeId, need = requiredTier(type);
    if (!canBreak(e, type)) return [false, `${type} needs a ${tierName(need)} pickaxe or better; my best is ${pickTier(e) ? tierName(pickTier(e)) : "none"}`];
    const b = bots.get(c.bot), now = system.currentTick;
    b.mineFree = Math.max(now, b.mineFree ?? 0) + breakTicks(e, type); // one block at a time, as long as it takes a player
    system.runTimeout(() => {
      const e2 = botEntity(c.bot);
      if (!e2) return result(c.id, false, "Gone before the block broke");
      if (dist(e2.location, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) > REACH + 1.5) return result(c.id, false, "Moved away before the block broke");
      if (blockAt(e2.dimension, { x, y, z }) !== type) return result(c.id, false, "The block is already gone");
      if (!canBreak(e2, type)) return result(c.id, false, "My tool broke");
      ownDrops(c.bot, e2.dimension, [{ x: x + 0.5, y: y + 0.5, z: z + 0.5 }], () => cmd(e2.dimension, `setblock ${x} ${y} ${z} air destroy`), 5);
      wearTool(c.bot, e2, type);
      result(c.id, true, `Mined ${type}`);
    }, b.mineFree - now);
    return null;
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
    const near = e.dimension.getEntities({ location: e.location, maxDistance: 24, type, ...(type ? {} : { families: HOSTILE }), excludeFamilies: ["aic_companion", "aic_waypoint", "inanimate"], excludeTypes: ["minecraft:player", "minecraft:item"] });
    if (!near.length) return [false, type ? `No ${type} nearby` : "No monster nearby (name a type to attack anything else)"];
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
    const one = n === 1 ? takeOne(e, id) : undefined;
    if (!one && !takeItem(e, id, n)) return [false, `${c.bot} doesn't have ${n} ${id}`];
    markGiven(p.dimension.spawnItem(one ?? new ItemStack(id, n), p.location));
    return [true, `Gave ${n} ${id} to ${p.name}`];
  },
  drop(c) { // throw things away onto the ground where it stands, never picked up again
    const e = botEntity(c.bot), inv = container(e), want = String(c.args.item).replace(/^(?!.*:)/, "minecraft:");
    let left = Math.max(1, c.args.count ?? 9999), n = 0;
    const yaw = (Math.random() * Math.PI * 2), at = { x: e.location.x + Math.cos(yaw), y: e.location.y + 0.5, z: e.location.z + Math.sin(yaw) };
    for (let i = 0; i < inv.size && left > 0; i++) {
      const st = inv.getItem(i); if (!st || !(c.args.item === "junk" ? isJunk(st.typeId) : st.typeId === want)) continue;
      const k = Math.min(left, st.amount), out = st.clone(); out.amount = k;
      if (k === st.amount) inv.setItem(i, undefined); else { st.amount -= k; inv.setItem(i, st); }
      markGiven(e.dimension.spawnItem(out, at)); left -= k; n += k;
    }
    return [n > 0, n ? `Threw away ${n} item(s)` : `I have no ${c.args.item}`, { inventory: inventorySummary(e) }];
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
  equip(c) {
    const e = botEntity(c.bot);
    if (c.args.item) {
      const id = c.args.item.includes(":") ? c.args.item : "minecraft:" + c.args.item;
      const r = equipItem(e, id);
      return [r[0], r[1], { equipment: getEquip(e) }];
    }
    const done = equipBest(e);
    return [true, done.length ? `Equipped ${done.join(", ")}` : "Already wearing my best gear", { equipment: getEquip(e), armor_points: armorPoints(getEquip(e)), attack_damage: attackDamage(e) }];
  },
  unequip(c) {
    const e = botEntity(c.bot);
    const q = getEquip(e), slots = c.args.slot && c.args.slot !== "all" ? [c.args.slot] : Object.keys(q).filter((k) => k !== "wear" && k !== "ench");
    const out = [];
    for (const sl of slots) if (q[sl]) { const left = container(e).addItem(takeOff(e, sl)); if (left) e.dimension.spawnItem(left, e.location); out.push(q[sl]); }
    return [true, out.length ? `Took off ${out.join(", ")} (now in my inventory)` : "Nothing to take off"];
  },
  eat(c) {
    const e = botEntity(c.bot);
    const item = c.args.item ? String(c.args.item) : undefined;
    if (item && /potion/.test(item)) return drinkPotion(e);
    const r = eatFood(e, item);
    return [r[0], r[1], { health: safe(() => Math.round(e.getComponent("minecraft:health").currentValue)), food: getFood(e).f }];
  },
  drink(c) {
    const e = botEntity(c.bot);
    const r = drinkPotion(e, c.args.kind ? String(c.args.kind).toLowerCase() : undefined);
    return [r[0], r[1], { health: safe(() => Math.round(e.getComponent("minecraft:health").currentValue)), food: getFood(e).f }];
  },
  chest(c) {
    const e = botEntity(c.bot);
    const { x, y, z } = c.args;
    if (dist(e.location, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) > REACH) return [false, "Too far away. Use go_to first."];
    const bl = e.dimension.getBlock({ x, y, z });
    const box = safe(() => bl.getComponent("minecraft:inventory")?.container);
    if (!box) return [false, `${bl?.typeId ?? "That block"} has no storage`];
    const want = c.args.item ? (c.args.item.includes(":") ? c.args.item : "minecraft:" + c.args.item) : null;
    let max = c.args.count ?? 9999, moved = 0;
    const [from, to] = c.args.action === "take" ? [box, container(e)] : [container(e), box];
    if (c.args.action === "look") {
      const out = {};
      for (let i = 0; i < box.size; i++) { const st = box.getItem(i); if (st) out[st.typeId] = (out[st.typeId] ?? 0) + st.amount; }
      return [true, `Looked in ${bl.typeId}`, { contents: out }];
    }
    for (let i = 0; i < from.size && max > 0; i++) {
      const st = from.getItem(i);
      if (!st || (want && st.typeId !== want)) continue;
      const n = Math.min(max, st.amount);
      const part = st.clone(); part.amount = n;
      const left = to.addItem(part);
      const put = n - (left?.amount ?? 0);
      if (put <= 0) break;
      if (put === st.amount) from.setItem(i, undefined); else { st.amount -= put; from.setItem(i, st); }
      moved += put; max -= put;
    }
    return [moved > 0, moved ? `${c.args.action === "take" ? "Took" : "Put"} ${moved} item(s)` : "Nothing moved (empty, full, or no such item)", { inventory: inventorySummary(e) }];
  },
  till(c) {
    const e = botEntity(c.bot);
    const { x, y, z } = c.args;
    if (dist(e.location, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) > REACH) return [false, "Too far away. Use go_to first."];
    if (!countMatching(e, (id) => id.endsWith("_hoe")) && !(getEquip(e).weapon ?? "").endsWith("_hoe")) return [false, "I need a hoe (craft wooden_hoe)"];
    const bl = e.dimension.getBlock({ x, y, z }), up = e.dimension.getBlock({ x, y: y + 1, z });
    if (!["minecraft:dirt", "minecraft:grass_block", "minecraft:dirt_path", "minecraft:coarse_dirt"].includes(bl?.typeId)) return [false, `Can't till ${bl?.typeId}`];
    if (up && up.typeId !== "minecraft:air") cmd(e.dimension, `setblock ${x} ${y + 1} ${z} air destroy`);
    bl.setType("minecraft:farmland");
    return [true, "Tilled the ground (needs water within 4 blocks to stay wet)"];
  },
  plant(c) {
    const e = botEntity(c.bot);
    const { x, y, z } = c.args;
    if (dist(e.location, { x: x + 0.5, y: y + 0.5, z: z + 0.5 }) > REACH) return [false, "Too far away. Use go_to first."];
    const seed = String(c.args.seed ?? "wheat_seeds").replace(/^minecraft:/, "");
    const crop = CROPS[seed];
    if (!crop) return [false, `Can't plant ${seed}. Seeds: ${Object.keys(CROPS).join(", ")}`];
    const soil = e.dimension.getBlock({ x, y, z }), spot = e.dimension.getBlock({ x, y: y + 1, z });
    if (soil?.typeId !== "minecraft:farmland") return [false, "That block isn't farmland. Use till first."];
    if (spot?.typeId !== "minecraft:air") return [false, "Something is already growing there"];
    if (!takeItem(e, "minecraft:" + seed, 1)) return [false, `I have no ${seed}`];
    spot.setType("minecraft:" + crop);
    return [true, `Planted ${seed}`];
  },
  harvest(c) {
    const e = botEntity(c.bot);
    const r = Math.max(1, Math.min(6, c.args.radius ?? 5));
    const o = { x: Math.floor(e.location.x), y: Math.floor(e.location.y), z: Math.floor(e.location.z) };
    const ripe = [];
    for (let dx = -r; dx <= r; dx++) for (let dy = -2; dy <= 2; dy++) for (let dz = -r; dz <= r; dz++) {
      const pos = { x: o.x + dx, y: o.y + dy, z: o.z + dz };
      const bl = safe(() => e.dimension.getBlock(pos));
      const crop = bl?.typeId.replace("minecraft:", "");
      if (!crop || !(crop in CROP_SEED)) continue;
      const g = blockState(bl, "growth");
      if (g !== undefined && g >= 7) ripe.push({ pos, crop });
    }
    if (!ripe.length) return [false, "No ripe crops nearby"];
    ownDrops(c.bot, e.dimension, ripe.map(({ pos }) => ({ x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 })), () => {
      for (const { pos } of ripe) cmd(e.dimension, `setblock ${pos.x} ${pos.y} ${pos.z} air destroy`);
    }, 8, () => {
      const me = botEntity(c.bot); if (!me) return;
      for (const { pos, crop } of ripe) {
        const spot = safe(() => me.dimension.getBlock(pos));
        if (spot?.typeId === "minecraft:air" && takeItem(me, "minecraft:" + CROP_SEED[crop], 1)) safe(() => spot.setType("minecraft:" + crop));
      }
    });
    return [true, `Harvested ${ripe.length} crop(s) and replanting`];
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
    // the AI is steering: pause the companion's own plans for a minute
    const bb = bots.get(c.bot); if (bb && c.action !== "command") { bb.job = null; bb.aiHoldUntil = system.currentTick + 20 * 60; }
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
const isSteel = (id) => id === "5fs_br:steel_ingot", isSteelRod = (id) => id === "5fs_br:steel_rod";
const HAND_MADE = new Set(["stick", "crafting_table", "torch"]);
function tableNear(e) { return countMatching(e, eq("crafting_table")) > 0 || !!scanFor(e, 4, -2, 2, (t) => t === "minecraft:crafting_table"); }
function toolSet(prefix, mat, rod = eq("stick")) {
  return {
    [prefix + "_pickaxe"]: { needs: [[mat, 3], [rod, 2]] },
    [prefix + "_axe"]: { needs: [[mat, 3], [rod, 2]] },
    [prefix + "_sword"]: { needs: [[mat, 2], [rod, 1]] },
    [prefix + "_shovel"]: { needs: [[mat, 1], [rod, 2]] },
    [prefix + "_hoe"]: { needs: [[mat, 2], [rod, 2]] },
  };
}
function armorSet(prefix, mat) { // same amounts as at a crafting table
  return {
    [prefix + "_helmet"]: { needs: [[mat, 5]] }, [prefix + "_chestplate"]: { needs: [[mat, 8]] },
    [prefix + "_leggings"]: { needs: [[mat, 7]] }, [prefix + "_boots"]: { needs: [[mat, 4]] },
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
  fishing_rod: { needs: [[eq("stick"), 3], [eq("string"), 2]] },
  ladder: { needs: [[eq("stick"), 7]], makes: 3 },
  iron_door: { needs: [[eq("iron_ingot"), 6]], makes: 3 }, wooden_door: { needs: [[(id) => id === "minecraft:oak_planks", 6]], makes: 3 }, stone_button: { needs: [[eq("stone"), 1]] },
  lever: { needs: [[eq("cobblestone"), 1], [eq("stick"), 1]] }, stone_pressure_plate: { needs: [[eq("stone"), 2]] },
  ...toolSet("wooden", isPlanks), ...toolSet("stone", isStoneMat),
  ...toolSet("iron", eq("iron_ingot")), ...toolSet("diamond", eq("diamond"), isSteelRod),
  // no diamond armor here: this add-on wants hides for it too, and the exact recipe isn't known yet
  ...armorSet("leather", eq("leather")), ...armorSet("copper", eq("copper_ingot")), ...armorSet("golden", eq("gold_ingot")), ...armorSet("iron", eq("iron_ingot")),
  steel_rod: { needs: [[isSteel, 3]], makes: 2, out: "5fs_br:steel_rod" }, steel_pickaxe: { needs: [[isSteel, 3], [isSteelRod, 2]], out: "5fs_br:steel_pickaxe" },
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
  if (!HAND_MADE.has(want) && (RECIPES[want] || want.endsWith("boat")) && !tableNear(e)) return [false, "need a crafting table in my bag or within 4 blocks"];
  if (want === "boat" || want.endsWith("_boat")) { // 5 planks of the same wood
    const w = WOODS.find((x) => x !== "crimson" && x !== "warped" && (want === "boat" || want === x + "_boat") && countMatching(e, eq(x + "_planks")) >= 5);
    if (!w) return [false, "a boat needs 5 planks of the same wood"];
    takeMatching(e, eq(w + "_planks"), 5); giveItem(e, `minecraft:${w}_boat`, 1);
    return [true, `minecraft:${w}_boat`, 1];
  }
  let r = RECIPES[want], out = r?.out ?? "minecraft:" + want;
  if (!r) return [false, `I don't know how to make ${want}. I can make: planks, boat, ${Object.keys(RECIPES).join(", ")}`];
  for (const [pred, n] of r.needs) if (countMatching(e, pred) < n) return [false, `not enough materials for ${want}`];
  const used = {};
  for (const [pred, n] of r.needs) Object.assign(used, takeMatching(e, pred, n));
  if (want === "bed") { const wool = Object.keys(used).find(isWool); out = wool.replace(/_wool$/, "_bed"); }
  giveItem(e, out, r.makes ?? 1);
  return [true, out, r.makes ?? 1];
}


// ---------- survival: equipment, eating, potions, chests, farming ----------
// ---------- mining by the player's rules: pickaxe tier (Bedrock Reimagined's own ladder), time, wear ----------
const PICK_TIER = { wooden: 1, stone: 2, golden: 3, copper: 4, iron: 5, steel: 6, emerald: 7, diamond: 8, crystalline: 9, obsidian: 9, netherite: 10, meteorite: 11, cobalt: 12, dragonite: 13 };
const PICK_SPEED = { wooden: 2, stone: 4, golden: 12, copper: 5, iron: 6, steel: 7, emerald: 7.5, diamond: 8 }; // the rest: 9
const matOf = (id) => id.replace(/^[a-z0-9_]+:/, "").match(/^([a-z]+)_(pickaxe|axe|shovel|sword|hoe)$/);
function requiredTier(id) { // 0 = no pickaxe needed
  const n = id.replace(/^[a-z0-9_]+:/, "");
  if (/^end_|purpur|chorus|dragonite|shulker_box|^ender_chest/.test(n)) return 12;
  if (/brimstone|^cobalt_ore/.test(n)) return 10;
  if (/^(netherrack|basalt|blackstone|quartz_ore|nether_gold_ore|soul_sand|ancient_debris)|meteor/.test(n)) return 9;
  if (/obsidian|glintrock|crystalline|sulfur_ore|petrified/.test(n) || (/geode/.test(n) && !/rose_quartz/.test(n))) return 8;
  if (/deepslate|diamond_(ore|block)|enchanting_table|rune_?stone/.test(n)) return 6;
  if (/rose_quartz/.test(n)) return /geode/.test(n) ? 8 : 6;
  if (/^(emerald|gold|redstone|lit_redstone)_ore|^steel_/.test(n)) return 5;
  if (/^iron_|^anvil|cauldron|hopper|rail$|piston/.test(n)) return 4;
  if (/^(copper|lapis)_ore/.test(n)) return 2;
  if (/stone|_ore$|granite|diorite|andesite|tuff|brick|terracotta|concrete$|calcite|furnace|sandstone/.test(n)) return 1;
  return 0;
}
const tierName = (t) => Object.keys(PICK_TIER).find((k) => PICK_TIER[k] === t) ?? "better";
const pickTierOf = (id) => { const m = matOf(id); return m && m[2] === "pickaxe" ? PICK_TIER[m[1]] ?? 0 : 0; };
function hardness(id) {
  const n = id.replace(/^[a-z0-9_]+:/, "");
  if (/obsidian/.test(n)) return 50;
  if (/leaves|grass$|flower|sapling|torch|snow_layer/.test(n)) return 0.1;
  if (/^(dirt|grass_block|sand|red_sand|gravel|clay|mud|podzol|coarse_dirt|rooted_dirt|farmland|soul_sand|snow)$/.test(n)) return 0.6;
  if (/deepslate.*_ore$/.test(n)) return 4.5;
  if (/_ore$|deepslate|debris|_block$/.test(n)) return 3;
  if (/_(log|wood|stem|planks)$|cobble|chest|crafting_table/.test(n)) return 2;
  return 1.5;
}
// the cheapest tool that does the job: { slot, id } from the bag, or null
function toolFor(e, block) {
  const need = requiredTier(block), wood = /_(log|wood|stem|planks)$/.test(block), inv = container(e);
  let best = null, bt = 99;
  for (let i = 0; inv && i < inv.size; i++) {
    const st = inv.getItem(i), m = st && matOf(st.typeId); if (!m) continue;
    const t = PICK_TIER[m[1]] ?? 0;
    if (need ? m[2] === "pickaxe" && t >= need && t < bt : wood && m[2] === "axe" && t < bt) { best = { slot: i, id: st.typeId }; bt = t; }
  }
  return best;
}
function canBreak(e, block) { return requiredTier(block) === 0 || !!toolFor(e, block); }
function breakTicks(e, block) {
  const tool = toolFor(e, block), sp = tool ? PICK_SPEED[matOf(tool.id)[1]] ?? 9 : 1;
  return Math.max(4, Math.ceil(((hardness(block) * 1.5) / sp) * 20));
}
const durabilityOf = (st) => safe(() => st.getComponent("minecraft:durability"));
function wearTool(name, e, block) { // one use off the tool that broke it; it can snap
  tire(e, 0.025);
  const tool = toolFor(e, block); if (!tool) return;
  const inv = container(e), st = inv.getItem(tool.slot), d = durabilityOf(st);
  if (!d) return;
  if (d.damage + 1 >= d.maxDurability) { inv.setItem(tool.slot, undefined); say(name, "我的工具用坏了！"); event("tool_broke", name, `${name}'s ${tool.id} broke`); return; }
  d.damage += 1; inv.setItem(tool.slot, st);
}
// worn gear: what it is wearing or holding is stored as an id plus how much of it is used up
function makeStack(id, damage, ench) {
  const st = new ItemStack(id, 1), d = durabilityOf(st);
  if (d && damage) safe(() => { d.damage = Math.min(damage, d.maxDurability - 1); });
  for (const [type, level] of ench ?? []) safe(() => st.getComponent("minecraft:enchantable").addEnchantment({ type: new EnchantmentType(type), level }));
  return st;
}
function enchOf(st) { const l = safe(() => st.getComponent("minecraft:enchantable")?.getEnchantments()) ?? []; return l.length ? l.map((x) => [x.type.id, x.level]) : undefined; }
function takeOne(e, id) { // the very item from the bag, wear and enchantments included
  const inv = container(e);
  for (let i = 0; inv && i < inv.size; i++) { const st = inv.getItem(i); if (st?.typeId === id && st.amount === 1) { inv.setItem(i, undefined); return st; } }
  return undefined;
}
function wearGear(name, e, slots, n = 1) {
  const q = getEquip(e); let changed = false;
  for (const sl of slots) {
    if (!q[sl]) continue;
    const max = durabilityOf(new ItemStack(q[sl], 1))?.maxDurability; if (!max) continue;
    q.wear ??= {}; q.wear[sl] = (q.wear[sl] ?? 0) + n; changed = true;
    if (q.wear[sl] >= max) { say(name, sl === "weapon" ? "我的剑砍断了！" : "我的护甲碎了一件！"); event("tool_broke", name, `${name}'s ${q[sl]} broke`); delete q[sl]; delete q.wear[sl]; if (q.ench) delete q.ench[sl]; }
  }
  if (changed) setEquip(e, q);
}

const WEAPON_DMG = { wooden: 6, golden: 6, stone: 7, copper: 7, iron: 8, steel: 8.5, diamond: 9, netherite: 10 };
const ARMOR_PTS = {
  leather: [1, 3, 2, 1], golden: [2, 5, 3, 1], chainmail: [2, 5, 4, 1], copper: [2, 4, 3, 1],
  iron: [2, 6, 5, 2], steel: [3, 7, 5, 2], diamond: [3, 8, 6, 3], netherite: [3, 8, 6, 3], turtle: [2, 0, 0, 0],
};
const ARMOR_SLOTS = { helmet: "head", chestplate: "chest", leggings: "legs", boots: "feet" };
const SLOT_INDEX = { head: 0, chest: 1, legs: 2, feet: 3 };
function getEquip(e) { try { return JSON.parse(e.getDynamicProperty("aic_equip") ?? "{}"); } catch { return {}; } }
function setEquip(e, q) { safe(() => e.setDynamicProperty("aic_equip", JSON.stringify(q))); }
function slotFor(id) {
  const n = id.replace(/^minecraft:/, "");
  if (/_(sword|axe)$/.test(n) || n === "trident" || n === "mace") return "weapon";
  for (const [suf, slot] of Object.entries(ARMOR_SLOTS)) if (n.endsWith("_" + suf) || n === "turtle_helmet" && slot === "head") return slot;
  return null;
}
function weaponDamage(id) {
  if (!id) return 5;
  const n = id.replace(/^[^:]+:/, "");
  if (n === "trident") return 9; if (n === "mace") return 8;
  const m = n.match(/^([a-z]+)_(sword|axe)$/);
  return m ? (WEAPON_DMG[m[1]] ?? 6) + (m[2] === "axe" ? 1 : 0) : 5;
}
function armorPoints(q) {
  let pts = 0;
  for (const slot of ["head", "chest", "legs", "feet"]) {
    const id = q[slot]; if (!id) continue;
    const n = id.replace(/^[^:]+:/, "");
    const mat = n === "turtle_helmet" ? "turtle" : n.split("_")[0];
    pts += (ARMOR_PTS[mat] ?? [1, 2, 2, 1])[SLOT_INDEX[slot]];
  }
  return pts;
}
function attackDamage(e) {
  let d = weaponDamage(getEquip(e).weapon);
  const str = safe(() => e.getEffect("strength"));
  if (str) d += 3 * ((str.amplifier ?? 0) + 1);
  return d;
}
function equipItem(e, id) {
  const slot = slotFor(id);
  if (!slot) return [false, `${id} isn't a weapon or armor`];
  const st = takeOne(e, id);
  if (!st) return [false, `I don't have ${id}`];
  const old = putOn(e, slot, st);
  if (old) container(e).addItem(old);
  return [true, `Equipped ${id} (${slot})`];
}
function takeOff(e, slot) { // the piece it was wearing there, as an item
  const q = getEquip(e); if (!q[slot]) return undefined;
  const st = makeStack(q[slot], q.wear?.[slot], q.ench?.[slot]);
  delete q[slot]; if (q.wear) delete q.wear[slot]; if (q.ench) delete q.ench[slot];
  setEquip(e, q); return st;
}
function putOn(e, slot, st) { // returns what was there before
  const old = takeOff(e, slot), q = getEquip(e), ench = enchOf(st);
  q[slot] = st.typeId; (q.wear ??= {})[slot] = durabilityOf(st)?.damage ?? 0;
  if (ench) (q.ench ??= {})[slot] = ench;
  setEquip(e, q); return old;
}
function betterThan(id, cur, slot) {
  if (!cur) return true;
  if (slot === "weapon") return weaponDamage(id) > weaponDamage(cur);
  return armorPoints({ [slot]: id }) > armorPoints({ [slot]: cur });
}
function equipBest(e) {
  const done = [];
  for (const [id] of Object.entries(inventorySummary(e))) {
    const slot = slotFor(id);
    if (slot && betterThan(id, getEquip(e)[slot], slot)) { const r = equipItem(e, id); if (r[0]) done.push(id); }
  }
  return done;
}

// ---------- the gear page: the player dresses the companion ----------
// Tap it with armor in hand = it goes straight on. Sneak + tap with an empty hand (or say "Claude 装备栏") = page with all slots.
// Tapped with a block or bucket in hand, or while sneaking with something in hand: the player is building and I'm in the way.
const SLOT_NAMES = { head: "头盔", chest: "胸甲", legs: "护腿", feet: "靴子", weapon: "武器" };
const itemName = (st) => (safe(() => st.localizationKey) ? { translate: st.localizationKey } : { text: st.typeId.replace(/^[^:]+:/, "") });
function leftOf(st) { const d = durabilityOf(st); return d ? ` ${Math.max(1, Math.round((1 - d.damage / d.maxDurability) * 100))}%` : ""; }
function handTo(player, st) {
  if (!st) return;
  const left = container(player).addItem(st);
  if (left) markGiven(player.dimension.spawnItem(left, player.location));
}
// put on what lies in the player's slot i; what it wore before goes back into that same slot
function dressFrom(player, name, i, id) {
  const e = botEntity(name), inv = container(player), st = inv?.getItem(i), slot = st && slotFor(st.typeId);
  if (!e || !slot || st.typeId !== id || dist(e.location, player.location) > 8) return false;
  inv.setItem(i, putOn(e, slot, st));
  return true;
}
async function showForm(player, form) { // right after chatting the screen is still busy for a moment
  for (let i = 0; i < 20; i++) {
    const r = await form.show(player);
    if (r.cancelationReason !== "UserBusy") return r.canceled ? undefined : r.selection;
    await new Promise((ok) => system.runTimeout(() => ok(), 10));
  }
}
async function gearPage(player, name) {
  for (;;) {
    const e = botEntity(name); if (!e) return;
    const q = getEquip(e), slots = Object.keys(SLOT_NAMES);
    const form = new ActionFormData().title(`${name} 的装备栏`).body(`护甲值 ${armorPoints(q)}　攻击 ${attackDamage(e)}\n点一格来穿上或脱下`);
    for (const sl of slots) {
      const st = q[sl] && makeStack(q[sl], q.wear?.[sl]);
      form.button(st ? { rawtext: [{ text: `${SLOT_NAMES[sl]}：` }, itemName(st), { text: leftOf(st) }] } : `${SLOT_NAMES[sl]}：空`);
    }
    const pick = await showForm(player, form);
    if (pick === undefined) return;
    await slotPage(player, name, slots[pick]);
  }
}
async function slotPage(player, name, sl) {
  const e = botEntity(name); if (!e) return;
  const worn = getEquip(e)[sl], inv = container(player), acts = [];
  const form = new ActionFormData().title(SLOT_NAMES[sl]);
  if (worn) { form.button("脱下来还给我"); acts.push(() => { const now = botEntity(name); if (now && getEquip(now)[sl] === worn) handTo(player, takeOff(now, sl)); }); }
  for (let i = 0; i < inv.size; i++) {
    const st = inv.getItem(i); if (!st || slotFor(st.typeId) !== sl) continue;
    form.button({ rawtext: [{ text: "穿上：" }, itemName(st), { text: leftOf(st) }] }); acts.push(() => dressFrom(player, name, i, st.typeId));
  }
  form.body(acts.length > (worn ? 1 : 0) ? "用你背包里的哪一件？" : "你背包里没有能放这一格的东西");
  form.button("返回");
  const pick = await showForm(player, form);
  if (pick !== undefined) acts[pick]?.();
}
const lastTap = new Map(); // holding the button sends several taps
safe(() => world.beforeEvents.playerInteractWithEntity.subscribe((ev) => {
  const { player, target, itemStack } = ev;
  if (target?.typeId !== "aic:companion") return;
  const slot = itemStack && slotFor(itemStack.typeId), dress = slot && slot !== "weapon", page = !itemStack && player.isSneaking;
  const building = !dress && itemStack && (player.isSneaking || /bucket$/.test(itemStack.typeId) || !!safe(() => BlockTypes.get(itemStack.typeId)));
  if (!dress && !page && !building) return; // a normal tap still opens the bag
  ev.cancel = true;
  const now = system.currentTick; if (now - (lastTap.get(player.id) ?? -99) < 10) return;
  lastTap.set(player.id, now);
  const name = target.nameTag, i = player.selectedSlotIndex, id = itemStack?.typeId;
  system.run(() => { if (building) { const e = botEntity(name); if (e) giveWay(name, e, player); } else if (!dress) gearPage(player, name).catch(() => {}); else if (dressFrom(player, name, i, id)) say(name, "穿上了，谢谢！"); });
}));

const FOOD = {
  cooked_beef: 8, cooked_porkchop: 8, pumpkin_pie: 8, rabbit_stew: 10, cooked_mutton: 6, cooked_chicken: 6, cooked_salmon: 6,
  golden_carrot: 6, mushroom_stew: 6, beetroot_soup: 6, bread: 5, baked_potato: 5, cooked_cod: 5, cooked_rabbit: 5,
  apple: 4, golden_apple: 4, enchanted_golden_apple: 4, rotten_flesh: 4, carrot: 3, beef: 3, porkchop: 3, rabbit: 3,
  chicken: 2, mutton: 2, cod: 2, salmon: 2, cookie: 2, melon_slice: 2, sweet_berries: 2, glow_berries: 2,
  potato: 1, beetroot: 1, dried_kelp: 1,
};
// ---------- hunger, like the player's bar: 20 points, used up by moving, mining, fighting and healing ----------
// Health only comes back while well fed; an empty bar hurts (down to 1 heart).
function getFood(e) { try { return { f: 20, s: 5, x: 0, ...JSON.parse(e.getDynamicProperty("aic_food") ?? "{}") }; } catch { return { f: 20, s: 5, x: 0 }; } }
function setFood(e, q) { safe(() => e.setDynamicProperty("aic_food", JSON.stringify({ f: q.f, s: Math.round(q.s * 100) / 100, x: Math.round(q.x * 1000) / 1000 }))); }
function burn(q, amount) { q.x += amount; while (q.x >= 4) { q.x -= 4; if (q.s > 0) q.s = Math.max(0, q.s - 1); else q.f = Math.max(0, q.f - 1); } return q; }
function tire(e, amount) { setFood(e, burn(getFood(e), amount)); }
function hungerTick() { // once a second
  for (const [name, b] of bots) {
    const e = botEntity(name); if (!e) continue;
    const q = getFood(e), hp = safe(() => e.getComponent("minecraft:health").currentValue) ?? 40, now = system.currentTick;
    if (hp <= 0) continue;
    const moved = b.foodPos ? Math.hypot(e.location.x - b.foodPos.x, e.location.z - b.foodPos.z) : 0;
    b.foodPos = { ...e.location };
    if (moved < 12 && !ridingBoat(e)) burn(q, moved * (isWet(e) ? 0.02 : 0.05)); // further than that in a second = teleported
    if (now - (b.foodAt ?? 0) >= 80) {
      b.foodAt = now;
      if (q.f >= 18 && hp < 40) { heal(e, 2); burn(q, 6); }
      else if (q.f <= 0 && hp > 2) safe(() => e.getComponent("minecraft:health").setCurrentValue(Math.max(2, hp - 1)));
    }
    setFood(e, q);
    const hurt = hp < 40 && q.f < 18, hungry = q.f <= 14;
    if ((hurt || hungry) && (b.mode !== "attack" || b.retreating) && now - (b.ateAt ?? -99) >= 32) {
      if (eatFood(e)[0]) b.ateAt = now;
      else if (q.f <= 6 && now - (b.hungrySaid ?? -9999) > 20 * 180) { b.hungrySaid = now; say(name, "我饿了，包里没吃的了……"); event("hungry", name, `${name} is hungry (${q.f}/20) and has no food`); }
    }
  }
}
const BOWL_FOOD = ["mushroom_stew", "rabbit_stew", "beetroot_soup"];
function heal(e, amount) {
  const h = e.getComponent("minecraft:health");
  safe(() => h.setCurrentValue(Math.min(h.effectiveMax ?? 40, h.currentValue + amount)));
}
function eatFood(e, only) {
  const inv = inventorySummary(e);
  let pick = only ? only.replace(/^minecraft:/, "") : null;
  if (pick && !(("minecraft:" + pick) in inv)) return [false, `I don't have ${pick}`];
  if (pick && !(pick in FOOD)) return [false, `${pick} isn't food I can eat`];
  const q = getFood(e);
  if (q.f >= 20 && !pick?.includes("golden_apple")) return [false, "I'm full"];
  if (!pick) { // what fits best without wasting any, keep rotten flesh for emergencies
    const foods = Object.keys(FOOD).filter((f) => ("minecraft:" + f) in inv && f !== "rotten_flesh" && !f.includes("golden_apple"));
    const missing = 20 - q.f;
    foods.sort((a, b) => (FOOD[a] <= missing ? 0 : 1) - (FOOD[b] <= missing ? 0 : 1) || (FOOD[a] <= missing ? FOOD[b] - FOOD[a] : FOOD[a] - FOOD[b]));
    pick = foods[0] ?? (("minecraft:rotten_flesh" in inv) ? "rotten_flesh" : null);
  }
  if (!pick) return [false, "I have nothing to eat"];
  takeItem(e, "minecraft:" + pick, 1);
  q.f = Math.min(20, q.f + FOOD[pick]);
  q.s = Math.min(q.f, q.s + FOOD[pick] * (pick.includes("golden") ? 2.4 : /^cooked_|stew|bread|soup|baked/.test(pick) ? 1.4 : 0.6));
  setFood(e, q);
  if (BOWL_FOOD.includes(pick)) giveItem(e, "minecraft:bowl", 1);
  if (pick === "golden_apple") { safe(() => e.addEffect("regeneration", 100, { amplifier: 1 })); safe(() => e.addEffect("absorption", 2400, { amplifier: 0 })); }
  if (pick === "enchanted_golden_apple") { safe(() => e.addEffect("regeneration", 400, { amplifier: 1 })); safe(() => e.addEffect("absorption", 2400, { amplifier: 3 })); safe(() => e.addEffect("resistance", 6000, { amplifier: 0 })); safe(() => e.addEffect("fire_resistance", 6000, { amplifier: 0 })); }
  return [true, `Ate ${pick} (food ${q.f}/20)`];
}
function potionKind(stack) {
  const comp = safe(() => stack.getComponent("minecraft:potion"));
  const bits = [safe(() => comp?.potionEffectType?.id), safe(() => comp?.potionDeliveryType?.id), safe(() => stack.localizationKey)].filter(Boolean).join(" ").toLowerCase();
  return bits;
}
function drinkPotion(e, wantKind) {
  const inv = container(e);
  for (let i = 0; i < inv.size; i++) {
    const st = inv.getItem(i);
    if (!st || !/potion$/.test(st.typeId)) continue;
    const kind = potionKind(st);
    if (wantKind && !kind.includes(wantKind)) continue;
    if (st.amount > 1) { st.amount -= 1; inv.setItem(i, st); } else inv.setItem(i, undefined);
    if (st.typeId === "minecraft:potion") giveItem(e, "minecraft:glass_bottle", 1);
    const strong = /strong|ii\b|_2/.test(kind), long = /long/.test(kind);
    const t = (sec) => sec * 20 * (long ? 8 / 3 : 1);
    let what = kind || "unknown potion";
    if (/heal/.test(kind)) heal(e, strong ? 16 : 8);
    else if (/regen/.test(kind)) safe(() => e.addEffect("regeneration", t(45), { amplifier: strong ? 1 : 0 }));
    else if (/strength/.test(kind)) safe(() => e.addEffect("strength", t(180), { amplifier: strong ? 1 : 0 }));
    else if (/fire/.test(kind)) safe(() => e.addEffect("fire_resistance", t(180)));
    else if (/swift|speed/.test(kind)) safe(() => e.addEffect("speed", t(180), { amplifier: strong ? 1 : 0 }));
    else if (/resist|turtle/.test(kind)) safe(() => e.addEffect("resistance", t(20), { amplifier: 2 }));
    else if (/water|awkward|mundane|thick/.test(kind)) what += " (does nothing)";
    else { heal(e, 8); what += " (unknown, treated as healing)"; }
    return [true, `Drank ${what}`];
  }
  return [false, wantKind ? `No ${wantKind} potion` : "I have no potions"];
}
function hasHealingPotion(e) {
  const inv = container(e);
  for (let i = 0; i < inv.size; i++) { const st = inv.getItem(i); if (st && /potion$/.test(st.typeId) && /heal|regen/.test(potionKind(st))) return true; }
  return false;
}
const CROPS = { wheat_seeds: "wheat", carrot: "carrots", potato: "potatoes", beetroot_seeds: "beetroot", pumpkin_seeds: "pumpkin_stem", melon_seeds: "melon_stem", torchflower_seeds: "torchflower_crop" };
const CROP_SEED = { wheat: "wheat_seeds", carrots: "carrot", potatoes: "potato", beetroot: "beetroot_seeds" };
function blockState(bl, key) { return safe(() => bl.permutation.getState(key)); }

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
const given = new Set(); // things handed to a player: not mine to pick up again
function markGiven(it) { if (it?.id) { given.add(it.id); if (given.size > 200) given.delete(given.values().next().value); } }
// It never helps itself to things on the ground. It takes: what its own work drops (ownDrops), an item it was told to
// fetch by name, and on "给你" / pick_up without a name: the last things the player threw at it.
const thrown = new Map(); // item entity id -> { at: tick, to: companion it landed next to, or null }
const GIFT_NEAR = 6, GIFT_BATCH = 20 * 20, GIFT_OLD = 20 * 180, GIFT_WAIT = 20 * 30;
const JUNK = /^((red_|small_|smooth_)?(stone|sand|rocks?)|cobblestone|cobbled_deepslate|deepslate|andesite|diorite|granite|tuff|calcite|(coarse_|rooted_)?dirt|gravel|netherrack|flint|rotten_flesh|poisonous_potato|spider_eye|leaf_litter|packed_mud|deadbush|[a-z_]+_(seeds|sapling))$/;
const isJunk = (id) => JUNK.test(id.replace(/^[^:]+:/, ""));
safe(() => world.afterEvents.entityItemDrop.subscribe((ev) => {
  if (ev.entity?.typeId !== "minecraft:player") return;
  for (const it of ev.items) {
    const id = it.id, rec = { at: system.currentTick, to: null }; thrown.set(id, rec);
    if (thrown.size > 300) thrown.delete(thrown.keys().next().value);
    system.runTimeout(() => { // once it has landed
      if (!alive(it)) return;
      let best = GIFT_NEAR;
      for (const name of bots.keys()) { const e = botEntity(name), d = e && e.dimension.id === it.dimension.id ? dist(e.location, it.location) : 99; if (d <= best) { best = d; rec.to = name; } }
      const b = bots.get(rec.to); // "给你" came first, the item after it
      if (b && b.mode !== "fetch" && (b.giftUntil ?? 0) >= rec.at) collectItems(rec.to, (x) => x.id === id && isGift(rec.to, x));
    }, 15);
  }
}));
function isGift(name, it) { // thrown at me, and part of the latest handful
  const rec = thrown.get(it.id), st = itemStackOf(it);
  if (given.has(it.id) || rec?.to !== name || !st || isJunk(st.typeId)) return false;
  let last = 0; for (const x of thrown.values()) if (x.to === name && x.at > last) last = x.at;
  return system.currentTick - rec.at <= GIFT_OLD && rec.at >= last - GIFT_BATCH;
}
function mayTake(name, it, st) { // only while told to fetch something: "all", "gift", or one item id
  const b = bots.get(name), asked = b?.mode === "fetch" ? b.fetchAsked : undefined;
  if (!asked || given.has(it.id)) return false;
  return asked === "all" || asked === st.typeId || (asked === "gift" && isGift(name, it));
}
function collectItems(name, ok = (it, st) => mayTake(name, it, st)) {
  const e = botEntity(name);
  if (!e) return;
  for (const it of e.dimension.getEntities({ location: e.location, maxDistance: 6, type: "minecraft:item" })) {
    const stack = it.getComponent("minecraft:item")?.itemStack;
    if (!stack || !ok(it, stack)) continue;
    const left = container(e)?.addItem(stack), loc = { ...it.location };
    if (!left) safe(() => it.remove());
    else if (left.amount < stack.amount) { safe(() => it.remove()); safe(() => e.dimension.spawnItem(left, loc)); }
  }
}
// Do some work and take only what that work drops: not what already lay there, not what a player threw.
function ownDrops(name, d, spots, work, delay, then) {
  const lying = new Set(spots.flatMap((p) => droppedItems(d, p, 5).map((i) => i.id)));
  work();
  system.runTimeout(() => {
    collectItems(name, (it) => !lying.has(it.id) && !thrown.has(it.id) && !given.has(it.id) && spots.some((p) => dist(p, it.location) <= 3.5));
    then?.();
  }, delay);
}
function inventorySummary(e) {
  const inv = container(e), out = {};
  if (!inv) return out;
  for (let i = 0; i < inv.size; i++) { const s = inv.getItem(i); if (s) out[s.typeId] = (out[s.typeId] ?? 0) + s.amount; }
  return out;
}

// ---------- life: what a companion does on its own, like a player (no AI, no tokens) ----------
// Stays within LEASH blocks of the player, and in the meantime: picks things up, crafts better tools,
// cooks, harvests ripe crops, chops trees, mines exposed stone and ores, hunts when it has no food.
// A command from the AI (go_to, attack...) takes over; "Claude 过来" follows for a while; "Claude 停" stops it.
const LEASH = 28, COME_BACK = 12;
const STONE_DROP = {
  "minecraft:stone": ["cobblestone", 1], "minecraft:cobblestone": ["cobblestone", 1], "minecraft:deepslate": ["cobbled_deepslate", 1],
  "minecraft:granite": ["granite", 1], "minecraft:diorite": ["diorite", 1], "minecraft:andesite": ["andesite", 1], "minecraft:tuff": ["tuff", 1],
  "minecraft:coal_ore": ["coal", 1], "minecraft:deepslate_coal_ore": ["coal", 1],
  "minecraft:iron_ore": ["raw_iron", 1, 2], "minecraft:deepslate_iron_ore": ["raw_iron", 1, 2],
  "minecraft:copper_ore": ["raw_copper", 3, 2], "minecraft:deepslate_copper_ore": ["raw_copper", 3, 2],
  "minecraft:gold_ore": ["raw_gold", 1, 3], "minecraft:deepslate_gold_ore": ["raw_gold", 1, 3],
  "minecraft:diamond_ore": ["diamond", 1, 4], "minecraft:deepslate_diamond_ore": ["diamond", 1, 4],
};
const NATURAL_STONE = new Set(["minecraft:stone", "minecraft:deepslate", "minecraft:granite", "minecraft:diorite", "minecraft:andesite", "minecraft:tuff"]);
const isOre = (t) => t.endsWith("_ore") && t in STONE_DROP;
const FOOD_ANIMALS = ["minecraft:cow", "minecraft:pig", "minecraft:sheep", "minecraft:chicken", "minecraft:rabbit"];
const isLogBlock = (t) => !!t && /_(log|stem)$/.test(t) && !t.includes("stripped");
const isLeaves = (t) => !!t && (t.endsWith("_leaves") || t.includes("leaves"));
const say = (name, text) => world.sendMessage(`<§d${name}§r> ${text}`);

function pickTier(e) {
  let best = 0;
  const all = { ...inventorySummary(e) };
  for (const id of Object.keys(all)) best = Math.max(best, pickTierOf(id));
  return best;
}
const has = (e, id) => countMatching(e, eq(id)) > 0 || getEquip(e).weapon === "minecraft:" + id;
const foodCount = (e) => Object.entries(inventorySummary(e)).reduce((n, [id, k]) => n + ((id.replace("minecraft:", "") in FOOD && id !== "minecraft:rotten_flesh") ? k : 0), 0);

// instant chores: crafting and cooking from what's in the bag
function chores(name, e) {
  let did = "";
  const make = (item, n = 1) => { for (let i = 0; i < n; i++) if (!craftOnce(e, item)[0]) return false; return true; };
  const logs = countMatching(e, (id) => !!woodOf(id));
  if (countMatching(e, isPlanks) < 8 && logs > 0) make("planks", Math.min(logs, 2));
  if (countMatching(e, eq("stick")) < 4 && countMatching(e, isPlanks) >= 2) make("stick");
  if (countMatching(e, eq("crafting_table")) < 1 && countMatching(e, isPlanks) >= 4 && !tableNear(e)) make("crafting_table");
  const tier = pickTier(e);
  if (tier < 1 && make("wooden_pickaxe")) did = "做了一把木镐";
  if (tier < 2 && countMatching(e, isStoneMat) >= 3 && make("stone_pickaxe")) did = "做了一把石镐";
  if (tier < 5 && countMatching(e, eq("iron_ingot")) >= 3 && make("iron_pickaxe")) did = "做了一把铁镐";
  const wpn = (getEquip(e).weapon ?? "").replace("minecraft:", "");
  if (!/sword|axe/.test(wpn) && !has(e, "wooden_sword") && make("wooden_sword")) did ||= "做了一把木剑";
  if (!/stone_sword|iron_sword|diamond_sword/.test(wpn) && countMatching(e, isStoneMat) >= 2 && !has(e, "stone_sword") && make("stone_sword")) did ||= "做了一把石剑";
  if (!/iron_sword|diamond_sword/.test(wpn) && countMatching(e, eq("iron_ingot")) >= 2 && !has(e, "iron_sword") && make("iron_sword")) did ||= "做了一把铁剑";
  if (!has(e, "furnace") && countMatching(e, isStoneMat) >= 12) make("furnace");
  if (has(e, "furnace")) {
    const raw = Object.keys(COOK).some((r) => r !== "cobblestone" && r !== "sand" && countMatching(e, eq(r)) > 0);
    if (raw) { const r = handlers.cook({ bot: name, args: {} }); if (r[0]) did ||= "烤了点东西"; }
  }
  if (countMatching(e, isCoal) > 0 && countMatching(e, eq("torch")) < 8 && countMatching(e, eq("stick")) > 0) make("torch");
  if (countMatching(e, eq("wheat")) >= 3) make("bread");
  equipBest(e);
  return did;
}

// find things to do nearby (cheap scans, only when choosing a job)
function scanFor(e, r, ylo, yhi, test) {
  const o = { x: Math.floor(e.location.x), y: Math.floor(e.location.y), z: Math.floor(e.location.z) };
  let best, bd = 1e9;
  for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
    const hd = Math.hypot(dx, dz); if (hd > r || hd >= bd) continue;
    for (let dy = ylo; dy <= yhi; dy++) {
      const pos = { x: o.x + dx, y: o.y + dy, z: o.z + dz };
      const bl = safe(() => e.dimension.getBlock(pos));
      if (bl && test(bl.typeId, pos, bl)) { best = pos; bd = hd + Math.abs(dy) * 0.5; break; }
    }
  }
  return best;
}
const blockAt = (d, p) => safe(() => d.getBlock(p)?.typeId) ?? "";
function naturalTree(d, pos) { // a trunk with leaves on top, not a log in someone's house
  let top = pos.y;
  while (top - pos.y < 12 && isLogBlock(blockAt(d, { ...pos, y: top + 1 }))) top++;
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -1; dy <= 2; dy++)
    if (isLeaves(blockAt(d, { x: pos.x + dx, y: top + dy, z: pos.z + dz }))) return true;
  return false;
}
function exposed(d, p) {
  return [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].some(([a, b, c]) => blockAt(d, { x: p.x + a, y: p.y + b, z: p.z + c }) === "minecraft:air");
}

function chooseJob(name, b, e, p) {
  const d = e.dimension, bad = (b.bad ??= new Set());
  const key = (q) => `${q.x},${q.y},${q.z}`;
  const nearPlayer = (q) => Math.hypot(q.x - p.location.x, q.z - p.location.z) <= LEASH - 4;
  // ripe crops
  const crop = scanFor(e, 8, -2, 2, (t, q, bl) => { const c = t.replace("minecraft:", ""); return c in CROP_SEED && (blockState(bl, "growth") ?? 0) >= 7 && nearPlayer(q); });
  if (crop) return { kind: "harvest", pos: crop, say: "庄稼熟了，我去收" };
  // food
  if (foodCount(e) < 4) {
    const prey = safe(() => d.getEntities({ location: e.location, maxDistance: 16 }).filter((x) => FOOD_ANIMALS.includes(x.typeId) && !x.getComponent?.("minecraft:is_baby") && nearPlayer(x.location)));
    if (prey?.length >= 2) { prey.sort((a, c) => dist(a.location, e.location) - dist(c.location, e.location)); return { kind: "hunt", target: prey[0], say: "没吃的了，我去打点肉" }; }
  }
  // wood
  const wood = countMatching(e, (id) => !!woodOf(id)) + countMatching(e, isPlanks) / 4;
  if (wood < 24) {
    const log = scanFor(e, 12, -1, 3, (t, q) => isLogBlock(t) && !bad.has(key(q)) && nearPlayer(q) && naturalTree(d, q));
    if (log) return { kind: "chop", pos: log, say: "我去砍点树" };
  }
  // stone and ores (needs a pickaxe)
  const tier = pickTier(e);
  if (tier >= 1) {
    const ore = scanFor(e, 12, -1, 3, (t, q) => isOre(t) && requiredTier(t) <= tier && !bad.has(key(q)) && nearPlayer(q) && exposed(d, q));
    if (ore) return { kind: "mine", pos: ore, say: "那边有矿，我去挖" };
    if (countMatching(e, isStoneMat) < 32) {
      const st = scanFor(e, 12, 0, 3, (t, q) => NATURAL_STONE.has(t) && requiredTier(t) <= tier && !bad.has(key(q)) && nearPlayer(q) && exposed(d, q));
      if (st) return { kind: "mine", pos: st, say: "我去挖点石头" };
    }
  }
  return null;
}

function reachSpot(e, pos) { // somewhere to stand next to a block
  for (const [a, c] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
    const s = standableNear(e.dimension, { x: pos.x + a, y: pos.y, z: pos.z + c });
    if (s && Math.abs(s.y - pos.y) <= 3) return s;
  }
  return standableNear(e.dimension, pos);
}

function doJob(name, b, e) {
  const j = b.job, d = e.dimension;
  if (j.kind === "hunt") {
    if (!alive(j.target)) { b.job = null; return; }
    startAutoAttack(name, b, j.target, "hunting for food"); b.prey = j.target.id; b.job = null; return;
  }
  const center = { x: j.pos.x + 0.5, y: j.pos.y + 0.5, z: j.pos.z + 0.5 };
  if (dist(e.location, center) > REACH - 0.8) {
    // walk there; give up on spots it can't reach
    b.jobStuck = dist(e.location, b.jobLast ?? e.location) < 0.3 ? (b.jobStuck ?? 0) + 1 : 0;
    b.jobLast = { ...e.location };
    if (b.jobStuck > 12 || system.currentTick - j.since > 20 * 40) { b.bad.add(`${j.pos.x},${j.pos.y},${j.pos.z}`); b.job = null; clearWaypoint(name); return; }
    const s = j.stand ??= reachSpot(e, j.pos);
    if (!s) { b.bad.add(`${j.pos.x},${j.pos.y},${j.pos.z}`); b.job = null; return; }
    setWaypoint(name, nextLeg(e, s));
    return;
  }
  clearWaypoint(name);
  const t = blockAt(d, j.pos);
  if (j.kind === "chop") {
    if (!isLogBlock(t)) { b.job = null; return; }
    // take the whole trunk it can reach, after as long as that many logs take
    let logs = 0;
    while (isLogBlock(blockAt(d, { ...j.pos, y: j.pos.y + logs })) && j.pos.y + logs - Math.floor(e.location.y) <= REACH) logs++;
    j.digUntil ??= system.currentTick + breakTicks(e, t) * logs;
    if (system.currentTick < j.digUntil) return;
    for (let i = 0; i < logs; i++) wearTool(name, e, t);
    const trunk = []; for (let i = 0; i < logs; i++) trunk.push({ x: center.x, y: center.y + i, z: center.z });
    trunk.push({ ...center, y: Math.floor(e.location.y) + 0.5 }); // where they fall to
    ownDrops(name, d, trunk, () => { for (let i = 0; i < logs; i++) cmd(d, `setblock ${j.pos.x} ${j.pos.y + i} ${j.pos.z} air destroy`); }, 8);
    b.job = null; return;
  }
  if (j.kind === "mine") {
    const drop = STONE_DROP[t];
    if (!drop || !canBreak(e, t)) { b.job = null; return; }
    j.digUntil ??= system.currentTick + breakTicks(e, t);
    if (system.currentTick < j.digUntil) return;
    wearTool(name, e, t);
    cmd(d, `setblock ${j.pos.x} ${j.pos.y} ${j.pos.z} air`);
    giveItem(e, "minecraft:" + drop[0], drop[1]);
    b.job = null; return;
  }
  if (j.kind === "harvest") {
    handlers.harvest({ bot: name, args: { radius: 4 } });
    b.job = null; return;
  }
  b.job = null;
}

function lifeTick() {
  for (const [name, b] of bots) {
    const e = botEntity(name);
    if (!e || b.retreating || b.life === false || b.stay) continue;
    if (b.mode === "goto" || b.mode === "attack" || b.mode === "fish" || b.task) continue; // fishing: stays there, however far the player goes
    if (b.followUntil && system.currentTick < b.followUntil) continue; // told to come along for a while
    if (b.aiHoldUntil && system.currentTick < b.aiHoldUntil) continue; // the AI is giving orders right now
    if (b.boarding || ridingBoat(e)) { b.job = null; if (!b.anchor) b.mode = "follow"; continue; } // no chores on the water; told to stop = wait in the boat
    b.anchor = false;
    if (b.mode === "fetch") continue;
    const p = playerByName(b.followName) ?? world.getAllPlayers()[0];
    if (!p) continue;
    b.followName = p.name;
    const far = Math.hypot(e.location.x - p.location.x, e.location.z - p.location.z);
    // too far from the player: drop the job and walk back
    if (far > LEASH || (b.mode === "follow" && far > COME_BACK)) { b.job = null; b.mode = "follow"; b.stuck = 0; continue; }
    b.mode = "life";
    if (system.currentTick % 40 < 20) { const c = chores(name, e); if (c && system.currentTick - (b.lastSay ?? -9999) > 20 * 30) { say(name, c); b.lastSay = system.currentTick; } }
    if (!b.job && system.currentTick - (b.lastChoose ?? -9999) >= 60) {
      b.lastChoose = system.currentTick;
      const j = chooseJob(name, b, e, p);
      if (j) {
        j.since = system.currentTick; b.job = j; b.jobStuck = 0;
        if (j.say && j.kind !== b.lastJobKind && system.currentTick - (b.lastSay ?? -9999) > 20 * 45) { say(name, j.say); b.lastSay = system.currentTick; }
        b.lastJobKind = j.kind;
      } else if (far > 8) { setWaypoint(name, nextLeg(e, p.location)); } else clearWaypoint(name);
    }
    if (b.job) doJob(name, b, e);
    if (b.bad?.size > 200) b.bad.clear();
  }
}

// ---------- boats: get in when the player does, row after them, get out when they go ashore ----------
const BOAT_REACH = 3.5, BOAT_LOOK = 12, BOAT_SPEED = 0.42; // blocks per tick, a little faster than a player rows
const isBoat = (e) => !!e && /(^|:)([a-z_]*_)?(boat|raft)$/.test(e.typeId);
const isBoatItem = (id) => /^minecraft:[a-z_]+_boat$/.test(id) && !id.includes("chest");
const rideable = (boat) => safe(() => boat.getComponent("minecraft:rideable"));
const ridersOf = (boat) => safe(() => rideable(boat)?.getRiders()) ?? [];
function ridingBoat(e) { const v = safe(() => e?.getComponent("minecraft:riding")?.entityRidingOn); return isBoat(v) && alive(v) ? v : undefined; }
function isDriver(e, boat) { return ridersOf(boat)[0]?.id === e.id; }
function freeSeat(boat) { return ridersOf(boat).length < (rideable(boat)?.seatCount ?? 2); }
function emptyBoatNear(e) {
  const list = (safe(() => e.dimension.getEntities({ location: e.location, maxDistance: BOAT_LOOK })) ?? []).filter((x) => isBoat(x) && !ridersOf(x).length);
  list.sort((a, c) => dist(a.location, e.location) - dist(c.location, e.location));
  return list[0];
}
function mount(name, b, e, boat) {
  clearWaypoint(name);
  const ok = safe(() => rideable(boat)?.addRider(e));
  if (!ok && !ridingBoat(e)) return false;
  if (b.mode === "attack" && b.auto) { b.mode = "follow"; b.targetId = undefined; b.auto = false; }
  b.job = null; b.boarding = false; b.boardUntil = 0; b.sail = undefined; b.sailStuck = 0; b.nudge = false; b.trip = false;
  return true;
}
function leaveBoat(name, b, e) {
  const boat = ridingBoat(e);
  b.sail = undefined; b.trip = false;
  if (!boat) return false;
  safe(() => rideable(boat).ejectRider(e));
  // take my own boat along, like a player would; leave other people's boats alone
  if (b.myBoat?.id === boat.id && !ridersOf(boat).some((r) => r.id !== e.id)) { safe(() => boat.remove()); giveItem(e, b.myBoat.item, 1); }
  b.myBoat = undefined;
  return true;
}
// put a boat from the bag on open water close by
function launchBoat(b, e) {
  let item;
  for (const id of Object.keys(inventorySummary(e))) if (isBoatItem(id)) { item = id; break; }
  if (!item) return undefined;
  const d = e.dimension;
  const w = scanFor(e, 4, -2, 1, (t, q) => t === "minecraft:water" && blockAt(d, { ...q, y: q.y + 1 }) === "minecraft:air");
  if (!w) return undefined;
  const boat = safe(() => d.spawnEntity("minecraft:boat", { x: w.x + 0.5, y: w.y + 0.9, z: w.z + 0.5 }));
  if (!boat) return undefined;
  takeItem(e, item, 1);
  b.myBoat = { id: boat.id, item };
  return boat;
}
// one step towards sitting in a boat; false = there is no boat to be had
function boardStep(name, b, e, theirs) {
  let boat = emptyBoatNear(e) ?? launchBoat(b, e);
  if (!boat && theirs && freeSeat(theirs)) boat = theirs;
  if (!boat && craftOnce(e, "boat")[0]) boat = launchBoat(b, e);
  if (!boat) return false;
  if (dist(e.location, boat.location) <= BOAT_REACH) return mount(name, b, e, boat);
  setWaypoint(name, boat.location);
  b.stuck = dist(e.location, b.lastPos ?? e.location) < 0.3 ? (b.stuck ?? 0) + 1 : 0;
  b.lastPos = { ...e.location };
  if (b.stuck < 30) unstick(name, e, boat.location, b.stuck);
  return true;
}
// Runs before the normal walking code. true = boats are taking care of this companion right now.
function boatTick(name, b, e) {
  const now = system.currentTick;
  const p = playerByName(b.followName) ?? world.getAllPlayers()[0];
  const mine = ridingBoat(e), theirs = p && ridingBoat(p);
  if (!mine) {
    b.sail = undefined;
    const told = now < (b.boardUntil ?? 0);
    const along = theirs && b.life !== false && now >= (b.noBoatUntil ?? 0) && (b.mode === "follow" || b.mode === "life" || (b.mode === "attack" && b.auto));
    b.boarding = (told || along) && boardStep(name, b, e, theirs);
    return b.boarding || !!ridingBoat(e);
  }
  b.boarding = false;
  if (b.waypointId) clearWaypoint(name);
  const driver = isDriver(e, mine);
  if (theirs) { b.trip = true; b.playerBoatAt = now; }
  const strike = (t) => { if (now - (b.lastHit ?? -99) >= 10) { hit(e, t); b.lastHit = now; } };

  if (b.mode === "attack" && b.auto) { b.mode = "follow"; b.targetId = undefined; b.auto = false; }
  if (b.mode === "attack") { // the AI picked a target: row up to it and hit it from the boat
    const t = entityById(b.targetId);
    if (!t || now - (b.boatFightAt ??= now) > 20 * 60) {
      if (b.task) { result(b.task, !t, t ? "Couldn't catch it from the boat" : "Target defeated or gone"); b.task = undefined; }
      b.mode = "follow"; b.targetId = undefined; b.sail = undefined; b.boatFightAt = undefined;
      return true;
    }
    if (dist(e.location, t.location) <= 4.5) strike(t);
    b.sail = driver && Math.hypot(e.location.x - t.location.x, e.location.z - t.location.z) > 2 ? { ...t.location } : undefined;
    return true;
  }
  b.boatFightAt = undefined;
  const m = now - (b.threatAt ?? -9999) < 200 ? nearestHostile(e.dimension, e.location, 4) : undefined; // only after it hurt one of us
  if (m) strike(m);

  if (b.mode === "goto") {
    const h = Math.hypot(e.location.x - b.target.x, e.location.z - b.target.z), stuck = (b.sailStuck ?? 0) >= 15;
    if (h > 4 && !stuck) { b.sail = { ...b.target }; return true; }
    const ok = h <= 6;
    if (b.task) { result(b.task, ok, ok ? `${name} arrived by boat` : `${name}'s boat can't get closer to ${round(b.target).x} ${round(b.target).z} (land in the way?)`, { location: round(e.location) }); b.task = undefined; }
    b.mode = "idle"; b.sail = undefined; b.sailStuck = 0;
    return true;
  }
  if (!p || b.mode === "idle") { b.sail = undefined; return true; }
  if (theirs && theirs.id === mine.id) { b.sail = undefined; return true; }
  const far = Math.hypot(e.location.x - p.location.x, e.location.z - p.location.z);
  const ashore = !theirs && !safe(() => p.isInWater);
  if (ashore) {
    const done = b.trip && now - (b.playerBoatAt ?? 0) > 60; // the trip is over (not just switching boats)
    if ((done && (far <= 6 || (b.sailStuck ?? 0) >= 4)) || (!b.trip && far > 16)) { leaveBoat(name, b, e); b.mode = "follow"; b.stuck = 0; return true; }
    b.sail = driver && done ? { ...p.location } : undefined;
    return true;
  }
  b.sail = driver && far > 5 ? { ...p.location } : undefined;
  return true;
}
const WATERY = (t) => t === "minecraft:water" || t === "minecraft:flowing_water" || t === "minecraft:kelp" || t === "minecraft:seagrass" || t === "minecraft:bubble_column";
function sailable(d, x, y, z) {
  const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z);
  const here = blockAt(d, { x: fx, y: fy, z: fz }), over = blockAt(d, { x: fx, y: fy + 1, z: fz });
  if (!here || !(PASSABLE(over) || WATERY(over))) return false;
  return WATERY(here) || (PASSABLE(here) && WATERY(blockAt(d, { x: fx, y: fy - 1, z: fz })));
}
// rowing, a few times a second: steer around land, push the boat along
const TURNS = [0, 0.4, 0.8, 1.2, 1.6, 2, 2.4, -0.4, -0.8, -1.2, -1.6, -2, -2.4]; // keep to one side of an island, turn back only when that side is closed
function row() {
  for (const [name, b] of bots) {
    if (!b.sail) continue;
    const e = botEntity(name), boat = e && ridingBoat(e);
    if (!boat || !isDriver(e, boat)) { b.sail = undefined; continue; }
    const now = system.currentTick, at = boat.location, d = boat.dimension;
    const dx = b.sail.x - at.x, dz = b.sail.z - at.z, h = Math.hypot(dx, dz);
    if (h < 1) continue;
    const want = Math.atan2(dz, dx), side = b.steerSide ?? 1;
    let a;
    for (const t of TURNS) {
      const c = want + t * side;
      if ([1.2, 2.4].every((r) => sailable(d, at.x + Math.cos(c) * r, at.y, at.z + Math.sin(c) * r))) { a = c; if (t) b.steerSide = t > 0 ? side : -side; break; }
    }
    // moving at all? (checked once a second)
    if (now - (b.sailCheck ?? 0) >= 20) {
      const moved = b.sailPos ? Math.hypot(at.x - b.sailPos.x, at.z - b.sailPos.z) : 9;
      b.sailStuck = moved < 0.4 ? (b.sailStuck ?? 0) + 1 : 0;
      b.sailCheck = now; b.sailPos = { x: at.x, z: at.z };
      if (b.sailStuck >= 2 && a !== undefined) b.nudge = true; // pushing doesn't move this boat: carry it along in small steps instead
      if (b.sailStuck === 12) event("stuck", name, `${name}'s boat can't get any further`);
    }
    if (a === undefined) continue;
    const speed = Math.min(BOAT_SPEED, h * 0.08), ux = Math.cos(a), uz = Math.sin(a);
    safe(() => boat.setRotation({ x: 0, y: (Math.atan2(-ux, uz) * 180) / Math.PI + 90 })); // a boat's front is on its side
    if (b.nudge) {
      safe(() => boat.teleport({ x: at.x + ux * speed * 2, y: at.y, z: at.z + uz * speed * 2 }));
      if (!ridingBoat(e)) safe(() => rideable(boat).addRider(e));
      continue;
    }
    const v = safe(() => boat.getVelocity()) ?? { x: 0, z: 0 };
    let ix = ux * speed - v.x, iz = uz * speed - v.z;
    const k = Math.hypot(ix, iz); if (k > 0.2) { ix *= 0.2 / k; iz *= 0.2 / k; }
    safe(() => boat.applyImpulse({ x: ix, y: 0, z: iz }));
  }
}

// ---------- swimming: the walking AI is lost in water, so push the body along, dive and come up for air ----------
const SWIM_SPEED = 0.26, HOLD_BREATH = 20 * 9;
const isWet = (e) => !!safe(() => e.isInWater);
const waterAt = (d, p) => WATERY(blockAt(d, { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }));
const submerged = (d, p) => waterAt(d, p) && waterAt(d, { ...p, y: p.y + 1.6 }); // whole body under water
function waterSurface(d, { x, y, z }) { // top water block of this column, nearest to y
  for (let off = 0; off <= 24; off++) for (const yy of off ? [y + off, y - off] : [y])
    if (waterAt(d, { x, y: yy, z }) && !waterAt(d, { x, y: yy + 1, z })) return Math.floor(yy);
  return undefined;
}
function swimGoal(b) { // the real destination, not the next walking leg
  if (b.boarding) return b.goal;
  if (b.mode === "attack") return safe(() => entityById(b.targetId)?.location) ?? b.goal;
  if (!b.goal) return undefined;
  if (b.mode === "follow") return safe(() => playerByName(b.followName)?.location) ?? b.goal;
  if (b.mode === "goto") return b.target;
  if (b.mode === "fetch") return safe(() => entityById(b.fetchId)?.location) ?? b.goal;
  return b.goal;
}
function swim() {
  const now = system.currentTick;
  for (const [name, b] of bots) {
    const e = botEntity(name);
    if (!e || ridingBoat(e) || !isWet(e)) { b.airAt = now; b.surfacing = false; continue; }
    const at = e.location, d = e.dimension;
    if (!waterAt(d, { ...at, y: at.y + 1.6 })) { b.airAt = now; b.surfacing = false; }
    else if (now - (b.airAt ?? now) > HOLD_BREATH) b.surfacing = true;
    const g = swimGoal(b), v = safe(() => e.getVelocity()) ?? { x: 0, y: 0, z: 0 };
    if (!g) { if (b.surfacing) safe(() => e.applyImpulse({ x: 0, y: 0.2 - v.y, z: 0 })); continue; }
    const dx = g.x - at.x, dz = g.z - at.z, dy = g.y - at.y, h = Math.hypot(dx, dz);
    // not getting anywhere (coral, a ledge): rise and go round
    if (now - (b.swimCheck ?? 0) >= 20) {
      const moved = b.swimPos ? dist(at, b.swimPos) : 9;
      if (moved < 0.5 && Math.hypot(h, dy) > 2) { b.swimAround = now + 20; b.swimSide = -(b.swimSide ?? 1); }
      b.swimCheck = now; b.swimPos = { ...at };
    }
    const around = now < (b.swimAround ?? 0);
    const a = Math.atan2(dz, dx) + (around ? 0.9 * (b.swimSide ?? 1) : 0);
    const flat = h < 0.6 ? 0 : SWIM_SPEED * Math.min(1, h / 2);
    let up;
    if (b.surfacing || around) up = 0.22;
    else if (submerged(d, g)) up = Math.max(-0.22, Math.min(0.22, dy * 0.15)); // it is down there: dive
    else up = waterAt(d, { ...at, y: at.y + 1.2 }) ? 0.18 : 0; // swim on the surface
    // a bank right in front: jump out of the water
    const f = { x: at.x + Math.cos(a) * 0.9, y: at.y, z: at.z + Math.sin(a) * 0.9 };
    const front = blockAt(d, { x: Math.floor(f.x), y: Math.floor(f.y), z: Math.floor(f.z) });
    if (flat && !submerged(d, g) && front && !WATERY(front) && !PASSABLE(front) && !waterAt(d, { ...at, y: at.y + 1.2 })) up = 0.42;
    let ix = Math.cos(a) * flat - v.x, iz = Math.sin(a) * flat - v.z, iy = up - v.y;
    if (up === 0 && v.y >= -0.05) iy = 0; // floating is taken care of by the game
    safe(() => e.applyImpulse({ x: ix, y: iy, z: iz }));
  }
}

// ---------- picking things up: walk, swim or dive to dropped items ----------
const FETCH_LOOK = 24;
const itemStackOf = (it) => safe(() => it.getComponent("minecraft:item")?.itemStack);
function droppedItems(d, loc, r) {
  const list = safe(() => d.getEntities({ location: loc, maxDistance: r, type: "minecraft:item" })) ?? [];
  return list.filter((i) => itemStackOf(i)).sort((a, c) => dist(a.location, loc) - dist(c.location, loc));
}
function hasRoom(e, st) { const inv = container(e); for (let i = 0; i < inv.size; i++) { const s = inv.getItem(i); if (!s || (s.typeId === st.typeId && s.amount < 64)) return true; } return false; }
function nextItem(b, e, r) {
  return droppedItems(e.dimension, e.location, r).find((i) => { const st = itemStackOf(i); return mayTake(e.nameTag, i, st) && !b.badItems?.has(i.id) && (!b.fetchType || st.typeId === b.fetchType) && hasRoom(e, st); });
}
function endFetch(name, b, why) {
  if (b.task) { const got = b.fetched ?? {}, n = Object.keys(got).length; result(b.task, n > 0, n ? `Picked up ${Object.entries(got).map(([k, v]) => `${v} ${k}`).join(", ")}${why ? ` (${why})` : ""}` : `Got nothing: ${why || "nothing within reach"}`); b.task = undefined; }
  b.mode = b.stay ? "idle" : "follow"; b.fetchId = undefined; b.fetchType = undefined; b.stuck = 0; clearWaypoint(name);
}
function fetchTick(name, b, e) {
  const now = system.currentTick;
  if (now - (b.fetchSince ?? now) > 20 * 90) return endFetch(name, b, "out of time");
  const p = playerByName(b.followName);
  if (!b.task && p && dist(e.location, p.location) > LEASH + 12) return endFetch(name, b, "player left");
  let it = entityById(b.fetchId);
  if (!it) {
    it = nextItem(b, e, FETCH_LOOK);
    if (!it) return endFetch(name, b);
    b.fetchId = it.id; b.fetchAt = now;
  }
  if (dist(e.location, it.location) <= 4) {
    const before = inventorySummary(e); collectItems(name);
    for (const [k, v] of Object.entries(inventorySummary(e))) if (v > (before[k] ?? 0)) (b.fetched ??= {})[k] = (b.fetched[k] ?? 0) + v - (before[k] ?? 0);
    if (alive(it)) (b.badItems ??= new Set()).add(it.id); // no room for it
    b.fetchId = undefined; return;
  }
  if (now - b.fetchAt > 20 * 20) { (b.badItems ??= new Set()).add(it.id); b.fetchId = undefined; return; } // can't get there
  setWaypoint(name, isWet(e) ? it.location : nextLeg(e, it.location));
  b.stuck = dist(e.location, b.lastPos ?? e.location) < 0.3 ? (b.stuck ?? 0) + 1 : 0;
  b.lastPos = { ...e.location };
  unstick(name, e, it.location, b.stuck);
}
function startFetch(b, type, asked) { b.fetchAsked = asked; b.mode = "fetch"; b.auto = false; b.job = null; b.fetchId = undefined; b.fetchType = type; b.fetched = {}; b.fetchSince = system.currentTick; b.stuck = 0; }

// ---------- fishing by the player's rules: a real rod that wears out, 5-30 s a bite, vanilla odds ----------
const FISH_LOOK = 32;
const LOOT_FISH = [["cod", 60], ["salmon", 25], ["pufferfish", 13], ["tropical_fish", 2]];
const LOOT_TREASURE = [["name_tag", 1], ["saddle", 1], ["nautilus_shell", 1], ["bow", 1], ["fishing_rod", 1], ["enchanted_book", 1]];
const LOOT_JUNK = [["lily_pad", 17], ["leather", 10], ["leather_boots", 10], ["bone", 10], ["bowl", 10], ["rotten_flesh", 10], ["tripwire_hook", 10], ["string", 5], ["stick", 5], ["ink_sac", 1]];
const BOOK_ENCH = ["unbreaking", "efficiency", "sharpness", "protection", "power", "lure", "luck_of_the_sea", "respiration", "mending", "fortune", "looting", "feather_falling"];
const FISH_NAMES = { name_tag: "命名牌", saddle: "鞍", nautilus_shell: "鹦鹉螺壳", bow: "弓", fishing_rod: "鱼竿", enchanted_book: "附魔书", leather: "皮革" };
function pickWeighted(list) { let n = Math.random() * list.reduce((a, x) => a + x[1], 0); for (const [id, w] of list) if ((n -= w) < 0) return id; return list[0][0]; }
function rollCatch() {
  const k = Math.random();
  const id = pickWeighted(k < 0.85 ? LOOT_FISH : k < 0.95 ? LOOT_JUNK : LOOT_TREASURE);
  let st = new ItemStack("minecraft:" + id, 1);
  if (id === "enchanted_book") {
    const type = BOOK_ENCH[Math.floor(Math.random() * BOOK_ENCH.length)];
    st = makeStack(st.typeId, 0, [[type, 1]]);
    if (!enchOf(st)) st = new ItemStack("minecraft:name_tag", 1); // an empty enchanted book is useless
  } else if (id === "bow" || id === "fishing_rod" || id === "leather_boots") { // comes up worn
    const d = durabilityOf(st); if (d) d.damage = Math.floor(d.maxDurability * (0.1 + Math.random() * 0.8));
  }
  return st;
}
function rodSlot(e) { const inv = container(e); for (let i = 0; inv && i < inv.size; i++) if (inv.getItem(i)?.typeId === "minecraft:fishing_rod") return i; return -1; }
function rodLeft(e) { const i = rodSlot(e), d = i >= 0 ? durabilityOf(container(e).getItem(i)) : undefined; return d ? d.maxDurability - d.damage : undefined; }
function openWater(d, x, z, y0) { // the water surface under open sky in this column (no cave pools)
  const top = safe(() => d.getTopmostBlock({ x, z })); if (!top) return undefined;
  let y = top.location?.y ?? top.y;
  while (y < y0 + 8 && WATERY(blockAt(d, { x, y: y + 1, z }))) y++; // in case the topmost block is the river bed
  return WATERY(blockAt(d, { x, y, z })) && blockAt(d, { x, y: y + 1, z }) === "minecraft:air" ? y : undefined;
}
function fishingPlace(e) { // { stand, water }: dry ground beside real water, nearest first
  const d = e.dimension, ox = Math.floor(e.location.x), oz = Math.floor(e.location.z), cols = [];
  for (let dx = -FISH_LOOK; dx <= FISH_LOOK; dx++) for (let dz = -FISH_LOOK; dz <= FISH_LOOK; dz++) { const h = Math.hypot(dx, dz); if (h <= FISH_LOOK) cols.push([h, ox + dx, oz + dz]); }
  cols.sort((a, c) => a[0] - c[0]);
  for (const [, x, z] of cols) {
    const y = openWater(d, x, z, e.location.y); if (y === undefined) continue;
    for (const [a, c] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const stand = standableNear(d, { x: x + a, y: y + 1, z: z + c });
      if (!stand || stand.y < y || stand.y > y + 2) continue;
      const water = { x: x - a, y, z: z - c }; // cast one further out, so a one-block puddle doesn't count
      if (WATERY(blockAt(d, water)) && (WATERY(blockAt(d, { x, y: y - 1, z })) || WATERY(blockAt(d, { x: water.x - a, y, z: water.z - c })))) return { stand, water };
    }
  }
  return undefined;
}
function startFish(name, b, e, until) { // [ok, text for the AI, data, text for the player]
  if (rodSlot(e) < 0) {
    const r = craftOnce(e, "fishing_rod");
    if (!r[0]) return [false, `I have no fishing rod and can't make one (3 sticks + 2 string, and a crafting table): ${r[1]}`, undefined, "我没有鱼竿，要三根木棍加两根线才能做。"];
  }
  const place = fishingPlace(e);
  if (!place) return [false, `No open water with a bank within ${FISH_LOOK} blocks`, undefined, "附近没看到能钓鱼的水。"];
  if (ridingBoat(e)) leaveBoat(name, b, e);
  if (b.task) { result(b.task, false, "Cancelled: fishing instead"); b.task = undefined; }
  const want = until ? String(until).replace(/^(?!.*:)/, "minecraft:") : undefined;
  b.fish = { ...place, caught: {}, until: want, stuck: 0 };
  b.mode = "fish"; b.auto = false; b.job = null; b.targetId = undefined; b.boardUntil = 0; b.anchor = false;
  clearWaypoint(name);
  return [true, `Going fishing at ${round(place.stand).x} ${place.stand.y} ${round(place.stand).z}. Keeps going by itself until told to stop${want ? `, ${want} is caught` : ""}, the rod breaks or the bag is full; get_world_state shows the catch under "fishing".`, { rod_uses_left: rodLeft(e) }];
}
function endFish(name, b, text) {
  const f = b.fish; if (!f) return;
  b.fish = undefined; b.mode = "idle"; clearWaypoint(name);
  if (text) say(name, text);
  event("fishing_over", name, `${name} stopped fishing${text ? `: ${text}` : ""}`, { caught: f.caught });
}
function fishTick(name, b, e) {
  const f = b.fish, d = e.dimension, now = system.currentTick;
  if (!f) { b.mode = "idle"; return; }
  if (flat(e.location, f.stand) > 1.5 || Math.abs(e.location.y - f.stand.y) > 2) { // (back) to the bank
    f.biteAt = undefined;
    f.stuck = dist(e.location, b.lastPos ?? e.location) < 0.3 ? f.stuck + 1 : 0; b.lastPos = { ...e.location };
    if (f.stuck >= 40) return endFish(name, b, "我走不到水边，不钓了。");
    setWaypoint(name, nextLeg(e, f.stand)); unstick(name, e, f.stand, f.stuck);
    return;
  }
  f.stuck = 0; if (b.waypointId) clearWaypoint(name);
  const w = { x: f.water.x + 0.5, y: f.water.y + 1, z: f.water.z + 0.5 };
  safe(() => e.setRotation({ x: 20, y: (Math.atan2(-(w.x - e.location.x), w.z - e.location.z) * 180) / Math.PI }));
  if (!WATERY(blockAt(d, f.water))) return endFish(name, b, "这儿没水了，不钓了。");
  const slot = rodSlot(e); if (slot < 0) return endFish(name, b, "我没有鱼竿了，不钓了。");
  if (f.biteAt === undefined) { f.biteAt = now + 100 + Math.floor(Math.random() * 500); safe(() => d.playSound("random.bow", e.location, { volume: 0.4 })); return; }
  if (now < f.biteAt) return;
  f.biteAt = undefined;
  safe(() => d.spawnParticle("minecraft:water_splash_particle", w)); safe(() => d.playSound("random.splash", w, { volume: 0.5 }));
  const st = rollCatch(), id = st.typeId, short = id.replace("minecraft:", "");
  if (container(e).addItem(st)) return endFish(name, b, "我包满了，先不钓了。");
  f.caught[id] = (f.caught[id] ?? 0) + 1;
  tire(e, 0.05);
  if (FISH_NAMES[short]) { say(name, `钓到${FISH_NAMES[short]}了！`); event("fish_catch", name, `${name} fished up ${id}`); }
  // one use off the rod
  const inv = container(e), rod = inv.getItem(slot), dur = rod && durabilityOf(rod);
  if (dur) { if (dur.damage + 1 >= dur.maxDurability) inv.setItem(slot, undefined); else { dur.damage += 1; inv.setItem(slot, rod); } }
  if (f.until === id) return endFish(name, b);
  if (rodSlot(e) < 0) endFish(name, b, "鱼竿用坏了，不钓了。");
}

// ---------- per-tick behaviour ----------
function tickBots() {
  for (const [name, b] of bots) {
    const e = botEntity(name);
    if (!e) continue;
    if (safe(() => boatTick(name, b, e))) continue;
    if (b.mode === "fetch") { fetchTick(name, b, e); continue; }
    if (b.mode === "fish") { fishTick(name, b, e); continue; }
    if (b.fish && b.mode !== "attack") b.fish = undefined; // told to do something else
    if (b.mode === "goto") {
      if (Math.hypot(e.location.x - b.target.x, e.location.z - b.target.z) <= ARRIVE_DIST && Math.abs(e.location.y - b.target.y) <= 4) {
        clearWaypoint(name); b.mode = "idle";
        if (b.task) { result(b.task, true, `${name} arrived`, { location: round(e.location) }); b.task = undefined; }
      } else {
        b.stuck = dist(e.location, b.lastPos ?? e.location) < 0.3 ? (b.stuck ?? 0) + 1 : 0;
        b.lastPos = { ...e.location };
        const w = entityById(b.waypointId);
        if (w && Math.hypot(e.location.x - w.location.x, e.location.z - w.location.z) <= 4) setWaypoint(name, nextLeg(e, b.target));
        if (b.stuck < 30) unstick(name, e, b.target, b.stuck);
        if (b.stuck >= 30) { // ~15 s without moving, even after jumping/climbing
          clearWaypoint(name); b.mode = "idle";
          const close = Math.hypot(e.location.x - b.target.x, e.location.z - b.target.z) <= 4;
          if (b.task) { result(b.task, close, close ? `${name} arrived (as close as it could get)` : `${name} got stuck and can't reach ${round(b.target).x} ${round(b.target).y} ${round(b.target).z}`, { location: round(e.location) }); b.task = undefined; }
          if (!close) event("stuck", name, `${name} got stuck while walking`);
        }
      }
    } else if (b.mode === "follow") {
      const p = playerByName(b.followName);
      if (!p) { clearWaypoint(name); continue; } // player offline: wait here and resume when they come back
      // far away: walk there in legs (mobs only path-find ~16 blocks at a time), like go_to
      const tight = inTightSpot(p), near = flat(e.location, p.location); // working in a hole: wait outside it
      if (tight ? near > 8 : dist(e.location, p.location) > 4) {
        setWaypoint(name, nextLeg(e, p.location));
        b.stuck = dist(e.location, b.lastPos ?? e.location) < 0.3 ? (b.stuck ?? 0) + 1 : 0;
        b.lastPos = { ...e.location };
        unstick(name, e, p.location, b.stuck);
        if (b.stuck === 40) event("stuck", name, `${name} can't get to ${p.name} (stuck ~20 s)`);
      } else { clearWaypoint(name); b.stuck = 0; }
    } else if (b.mode === "attack") {
      const t = entityById(b.targetId);
      if (!t) {
        clearWaypoint(name);
        if (b.auto) { b.mode = b.prevMode === "goto" ? "idle" : (b.prevMode ?? "idle"); if (b.mode === "life") clearWaypoint(name); b.auto = false; event("fight_over", name, `${name} won the fight`); }
        else b.mode = "idle";
        if (b.task) { result(b.task, true, "Target defeated or gone"); b.task = undefined; }
        const h = b.hunt; b.hunt = undefined;
        if (h && h.id === b.targetId) system.runTimeout(() => collectItems(name, (it) => !h.lying.has(it.id) && !thrown.has(it.id) && !given.has(it.id) && dist(it.location, h.at) <= 5), 10); // the meat it hunted for
        continue;
      }
      if (b.auto && (dist(t.location, b.fightFrom) > b.fightLeash || system.currentTick - b.fightSince > 20 * 40)) { // it is leaving: let it go
        clearWaypoint(name); b.mode = b.prevMode === "goto" ? "idle" : (b.prevMode ?? "idle"); b.auto = false; b.targetId = undefined;
        continue;
      }
      if (b.prey === t.id) b.hunt = { id: t.id, at: { ...t.location }, lying: new Set(droppedItems(e.dimension, t.location, 6).map((i) => i.id)) };
      fight(name, b, e, t);
    }
  }
}

// ---------- fighting like a player: hit and step back, kite creepers, zig-zag toward archers ----------
const RANGED = new Set(["skeleton", "stray", "bogged", "pillager", "witch", "blaze", "piglin"].map((n) => "minecraft:" + n));
function awayFrom(e, from, n) {
  const dx = e.location.x - from.x, dz = e.location.z - from.z, h = Math.hypot(dx, dz) || 1;
  const p = { x: e.location.x + (dx / h) * n, y: e.location.y, z: e.location.z + (dz / h) * n };
  return standableNear(e.dimension, p) ?? p;
}
function hit(e, t) {
  safe(() => t.applyDamage(attackDamage(e), { cause: "entityAttack", damagingEntity: e }));
  safe(() => wearGear(e.nameTag, e, ["weapon"])); safe(() => tire(e, 0.1));
  const dx = t.location.x - e.location.x, dz = t.location.z - e.location.z, h = Math.hypot(dx, dz) || 1;
  safe(() => t.applyImpulse({ x: (dx / h) * 0.45, y: 0.2, z: (dz / h) * 0.45 })); // knockback
}
function stepBack(e, t, power) {
  const dx = e.location.x - t.location.x, dz = e.location.z - t.location.z, h = Math.hypot(dx, dz) || 1;
  safe(() => e.applyImpulse({ x: (dx / h) * power, y: 0.15, z: (dz / h) * power }));
}
function fight(name, b, e, t) {
  const now = system.currentTick, d = dist(e.location, t.location);
  const hp = safe(() => e.getComponent("minecraft:health").currentValue) ?? 40;
  if (isWet(e)) { // no footwork in water: swim at it and keep hitting
    if (d > 2.8) { setWaypoint(name, t.location); return; }
    if (now - (b.lastHit ?? -99) >= 10) { hit(e, t); b.lastHit = now; }
    return;
  }
  if (b.backoffUntil && now < b.backoffUntil) { setWaypoint(name, awayFrom(e, t.location, 6)); return; }
  if (t.typeId === "minecraft:creeper") {
    // poke it once, jump away before it blows, come back when it calms down
    if (d <= 3.2) {
      if (now - (b.lastHit ?? -99) >= 20) { hit(e, t); b.lastHit = now; }
      stepBack(e, t, 0.8);
      b.backoffUntil = now + 30;
      setWaypoint(name, awayFrom(e, t.location, 6));
    } else setWaypoint(name, t.location);
    return;
  }
  if (RANGED.has(t.typeId) && d > 3) {
    // don't walk in a straight line into arrows: zig-zag in
    const dx = t.location.x - e.location.x, dz = t.location.z - e.location.z, h = Math.hypot(dx, dz) || 1;
    const side = Math.floor(now / 20) % 2 ? 1 : -1, off = Math.min(3, d / 3);
    setWaypoint(name, { x: t.location.x - (dz / h) * off * side, y: t.location.y, z: t.location.z + (dx / h) * off * side });
    return;
  }
  if (d > 2.5) { setWaypoint(name, t.location); return; }
  clearWaypoint(name);
  if (now - (b.lastHit ?? -99) >= 10) {
    hit(e, t); b.lastHit = now;
    // melee mobs: hit, then step back so they can't hit back right away
    if (!RANGED.has(t.typeId)) { stepBack(e, t, hp < 24 ? 0.6 : 0.4); b.backoffUntil = now + 10; }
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
function startAutoAttack(name, b, target, why, leash = 24) { // leash: gives up when the target is further than this from where the fight began
  if (b.mode === "attack" || b.boarding || ridingBoat(botEntity(name))) return; // in a boat, boatTick hits what comes close
  b.prevMode = b.mode; b.prevTask = b.task; b.task = undefined;
  b.mode = "attack"; b.targetId = target.id; b.auto = true;
  b.fightFrom = { ...botEntity(name).location }; b.fightLeash = leash; b.fightSince = system.currentTick;
  event("fight", name, `${name} is fighting a ${target.typeId.replace("minecraft:", "")} (${why})`);
}
function instincts() {
  for (const [name, b] of bots) {
    const e = botEntity(name);
    if (!e) continue;
    const hp = safe(() => e.getComponent("minecraft:health").currentValue) ?? 40;
    if (hp > 0) rememberBag(name, e);
    // low health: stop fighting, run to the player, heal up
    if (hp < (isWet(e) ? LOW_HP + 6 : LOW_HP) && !b.retreating) {
      b.retreating = true; b.auto = false; b.targetId = undefined;
      const p = playerByName(b.followName), fishing = !!b.fish; b.fish = undefined;
      if (fishing && (!p || dist(p.location, e.location) > 40)) { // fishing alone at home: don't run across the map to the player
        const m = nearestHostile(e.dimension, e.location, 10);
        b.mode = "idle"; if (m) setWaypoint(name, awayFrom(e, m.location, 12));
      } else if (p && !b.stay) { b.mode = "follow"; b.followName = p.name; } else { b.mode = "idle"; clearWaypoint(name); }
      world.sendMessage(`<§d${name}§r> 我快不行了，先撤！`);
      event("low_health", name, `${name} is badly hurt (${Math.round(hp)}/40) and retreating`);
    }
    if (b.retreating && hp >= SAFE_HP) b.retreating = false;
    // emergency: drink a healing potion when badly hurt
    if (hp < LOW_HP + 4 && (system.currentTick % 40) < 10 && hasHealingPotion(e)) { const r = drinkPotion(e, "heal") ; if (!r[0]) drinkPotion(e, "regen"); }
    // (eating and healing: hungerTick)
    // put on better gear picked up along the way
    if ((system.currentTick % 200) < 10) equipBest(e);
    // (monsters are left alone until they hurt the player or me: see entityHurt)
  }
}
// Never picks a fight. It fights when a monster hurts the player, when something next to it hurts it, or when told to.
const FRIENDS = /^minecraft:(player|villager|villager_v2|wandering_trader|iron_golem|snow_golem|trader_llama)$|^aic:/;
safe(() => world.afterEvents.entityHurt.subscribe((ev) => {
  const e = ev.hurtEntity, src = safe(() => ev.damageSource?.damagingEntity), now = system.currentTick;
  if (e?.typeId === "minecraft:player") {
    if (!alive(src) || FRIENDS.test(src.typeId)) return;
    for (const [name, b] of bots) {
      const me = botEntity(name);
      if (!me || b.retreating || b.life === false || b.mode === "fish" || me.dimension.id !== e.dimension.id || dist(me.location, e.location) > 24) continue;
      b.threatAt = now; startAutoAttack(name, b, src, `protecting ${e.name}`, 20);
    }
    return;
  }
  if (e?.typeId !== "aic:companion") return;
  const name = e.nameTag, b = bots.get(name);
  // armor: give back part of the damage (4% per armor point, like vanilla, max 80%)
  const cut = Math.min(0.8, armorPoints(getEquip(e)) * 0.04);
  if (cut > 0 && ev.damage > 0) { heal(e, ev.damage * cut); safe(() => wearGear(name, e, ["head", "chest", "legs", "feet"], Math.max(1, Math.floor(ev.damage / 4)))); }
  if (!b || !alive(src) || FRIENDS.test(src.typeId) || b.retreating) return;
  b.threatAt = now;
  if (dist(e.location, src.location) <= 5) startAutoAttack(name, b, src, "it attacked me", 6);
  else if (b.mode === "life") { b.job = null; b.mode = "follow"; } // shot at from afar: don't run at it, go back to the player
}));
// player joins / leaves: tell the AI
safe(() => world.afterEvents.playerSpawn.subscribe((ev) => {
  if (!ev.initialSpawn) return;
  const p = ev.player;
  event("player_joined", undefined, `${p.name} joined the game`);
  // the server is allow-listed, so whoever gets in is the owner: make them operator
  for (const t of [() => p.setOp(true), () => { p.commandPermissionLevel = 2; }]) { try { t(); break; } catch {} }
  // idle companions go back to following
  for (const [, b] of bots) if (b.mode === "idle" && b.life !== false) { b.stay = false; b.mode = "follow"; b.followName = p.name; }
}));
safe(() => world.afterEvents.playerLeave.subscribe((ev) => event("player_left", undefined, `${ev.playerName} left the game`)));
// in-game chat (needs the beta chat event; silently skipped if not available)
safe(() => world.afterEvents.chatSend.subscribe((ev) => {
  event("chat", undefined, `${ev.sender.name}: ${ev.message}`, { from: ev.sender.name, message: ev.message });
  quickChatCommand(ev.sender, ev.message);
}));
// hand everything useful to the player (keeps what it's wearing/holding)
function giveAllTo(name, player) {
  const e = botEntity(name);
  if (!e) return;
  if (dist(e.location, player.location) > 8) { world.sendMessage(`<§d${name}§r> 我离你太远了，等我过去。`); const b = bots.get(name); b.mode = "follow"; b.followName = player.name; b.followUntil = system.currentTick + 20 * 30; return; }
  const inv = container(e); let n = 0;
  for (let i = 0; i < inv.size; i++) { const st = inv.getItem(i); if (!st) continue; markGiven(player.dimension.spawnItem(st, player.location)); inv.setItem(i, undefined); n += st.amount; }
  world.sendMessage(`<§d${name}§r> ${n ? `给你了，一共 ${n} 个东西。` : "我包里是空的。"}`);
}
// simple chat commands that work even without the AI: "Claude 过来" / "Claude 停" / "Claude 打"
function quickChatCommand(player, msg) {
  for (const [name, b] of bots) {
    if (!msg.toLowerCase().includes(name.toLowerCase())) continue;
    if (/干活|自己玩|去忙|随便玩|自由|过来|跟着|跟我|上船|坐船|钓鱼|\b(work|come|follow)\b/i.test(msg)) b.stay = false;
    if (/给我|交出来|东西给|give me/i.test(msg)) { giveAllTo(name, player); }
    else if (/自己玩|干活|去忙|随便玩|自由|work|go play/i.test(msg)) { b.life = true; b.followUntil = 0; b.job = null; b.mode = "follow"; b.followName = player.name; world.sendMessage(`<§d${name}§r> 好，我在附近找点事做。`); }
    else if (/(别|不要|不用|停)[^，。,]{0,4}钓|stop fishing/i.test(msg)) { if (b.fish) endFish(name, b, "好，不钓了。"); }
    else if (/钓鱼|去钓|\bfish/i.test(msg)) { const e = botEntity(name); if (!e) continue; b.life = true; b.followUntil = 0; const x = startFish(name, b, e); say(name, x[0] ? "好，我去水边钓鱼，你忙你的。" : x[3] ?? "现在钓不了鱼。"); }
    else if (/装备栏|护甲栏|盔甲栏|穿装备|gear/i.test(msg)) { system.run(() => { gearPage(player, name).catch(() => {}); }); }
    else if (/(别|不要|不许|不用)[^，。,]{0,6}捡|don't pick/i.test(msg)) {
      const e = botEntity(name); if (e) for (const it of droppedItems(e.dimension, e.location, FETCH_LOOK)) markGiven(it);
      if (b.mode === "fetch") endFetch(name, b, "told not to");
      world.sendMessage(`<§d${name}§r> 好，地上这些我不捡。`);
    }
    else if (/给你|送你|拿着/.test(msg)) {
      const e = botEntity(name); b.badItems = new Set(); b.giftUntil = system.currentTick + GIFT_WAIT;
      if (e && droppedItems(e.dimension, e.location, FETCH_LOOK).some((i) => isGift(name, i))) startFetch(b, undefined, "gift");
      world.sendMessage(`<§d${name}§r> 好，丢给我的我收下，别的我不碰。`);
    }
    else if (/捡|pick up/i.test(msg)) { const e = botEntity(name); const was = b.mode; b.badItems = new Set(); b.mode = "fetch"; b.fetchType = undefined; b.fetchAsked = "all"; if (e && nextItem(b, e, FETCH_LOOK)) { if (ridingBoat(e)) { leaveBoat(name, b, e); b.noBoatUntil = system.currentTick + 20 * 40; } b.life = true; b.followName = player.name; startFetch(b, undefined, "all"); world.sendMessage(`<§d${name}§r> 我去捡！`); } else { b.mode = was; world.sendMessage(`<§d${name}§r> 附近没看到掉的东西。`); } }
    else if (/下船|get off|get out/i.test(msg)) { const e = botEntity(name); if (e && leaveBoat(name, b, e)) { b.noBoatUntil = system.currentTick + 20 * 60; world.sendMessage(`<§d${name}§r> 下来了。`); } }
    else if (/上船|坐船|get in|board/i.test(msg)) {
      const e = botEntity(name); if (!e) continue;
      const r = handlers.boat({ bot: name, args: { action: "board" } });
      b.life = true; b.mode = "follow"; b.followName = player.name;
      world.sendMessage(`<§d${name}§r> ${r[0] ? "来，上船！" : "我旁边没有船，给我五块一样的木板我自己做。"}`);
    }
    else if (/过来|跟着|跟我|come|follow/i.test(msg)) { b.life = true; b.job = null; b.mode = "follow"; b.followName = player.name; b.auto = false; b.followUntil = system.currentTick + 20 * 90; world.sendMessage(`<§d${name}§r> 来了！`); }
    else if (/停|别动|stop|stay/i.test(msg)) { b.mode = "idle"; b.life = false; b.job = null; b.auto = false; clearWaypoint(name); world.sendMessage(`<§d${name}§r> 好，我不动了。叫我"干活"我再去忙。`); }
    else if (/打|攻击|attack|fight/i.test(msg)) {
      const e = botEntity(name); const m = e && nearestHostile(e.dimension, player.location, 16);
      if (m) startAutoAttack(name, b, m, `${player.name} told me to`); else world.sendMessage(`<§d${name}§r> 附近没看到怪物。`);
    }
  }
}

// ---------- keep inventory: a companion's things survive its death, like the player's ----------
function bagList(e) {
  const inv = container(e), out = [];
  if (!inv) return out;
  for (let i = 0; i < inv.size; i++) { const s = inv.getItem(i); if (s) out.push([s.typeId, s.amount, durabilityOf(s)?.damage ?? 0, enchOf(s)]); }
  return out;
}
function rememberBag(name, e) {
  const b = bots.get(name);
  if (b) b.keep = { items: bagList(e), equip: getEquip(e) };
}
// One companion = one body. The world remembers which body is the real one and what it carries, so a restart,
// or a new body made while the old one is somewhere unloaded, never loses or doubles anything.
function savedBody(name) { try { return JSON.parse(world.getDynamicProperty(`aic_body_${name}`) ?? "null"); } catch { return null; } }
function saveBody(name, e) {
  rememberBag(name, e);
  const b = bots.get(name), s = JSON.stringify({ id: e.id, ...b.keep });
  if (s !== b.savedBody) { safe(() => world.setDynamicProperty(`aic_body_${name}`, s)); b.savedBody = s; }
}
function oldBodies() { try { return JSON.parse(world.getDynamicProperty("aic_old_bodies") ?? "[]"); } catch { return []; } }
function claimBody(e) {
  const name = e.nameTag; if (!name) return;
  if (oldBodies().includes(e.id)) { // its things already moved to the new body
    const inv = container(e); for (let i = 0; inv && i < inv.size; i++) inv.setItem(i, undefined);
    e.remove(); return;
  }
  const b = bots.get(name), cur = botEntity(name);
  if (cur?.id === e.id) return;
  if (!cur) {
    const p = world.getAllPlayers()[0];
    if (b) b.id = e.id; else bots.set(name, { id: e.id, mode: p ? "follow" : "idle", followName: p?.name });
    rememberBag(name, e); return;
  }
  // two bodies: put everything together on the one in use
  const give = (st) => { const left = st && container(cur).addItem(st); if (left) cur.dimension.spawnItem(left, cur.location); };
  const inv = container(e); for (let i = 0; inv && i < inv.size; i++) { const st = inv.getItem(i); if (st) { inv.setItem(i, undefined); give(st); } }
  for (const sl of ["head", "chest", "legs", "feet", "weapon"]) { const st = takeOff(e, sl); if (st) { if (getEquip(cur)[sl]) give(st); else putOn(cur, sl, st); } }
  e.remove(); saveBody(name, cur);
}
safe(() => world.afterEvents.entityLoad.subscribe((ev) => { if (ev.entity?.typeId === "aic:companion") safe(() => claimBody(ev.entity)); }));
function saveBodies() { for (const name of bots.keys()) { const e = botEntity(name); if (e && (safe(() => e.getComponent("minecraft:health").currentValue) ?? 0) > 0) saveBody(name, e); } }
safe(() => world.afterEvents.entityDie.subscribe((ev) => {
  const e = ev.deadEntity;
  if (e?.typeId !== "aic:companion") return;
  const name = safe(() => e.nameTag), b = bots.get(name);
  if (b && b.id !== e.id && botEntity(name)) return; // not the body in use: its things just drop
  const saved = savedBody(name), keep = (b?.id === e.id ? b.keep : undefined) ?? (saved?.id === e.id ? { items: saved.items, equip: saved.equip } : undefined);
  if (!keep) return;
  safe(() => world.setDynamicProperty(`aic_body_${name}`, undefined)); if (b) b.savedBody = undefined;
  const loc = safe(() => ({ ...e.location })), d = safe(() => e.dimension);
  safe(() => world.setDynamicProperty(`aic_keep_${name}`, JSON.stringify(keep)));
  event("died", name, `${name} died (things kept, they come back on respawn)`);
  // pick up its own drops so nothing is left lying around twice
  if (loc && d) system.runTimeout(() => {
    const want = {};
    for (const [id, n] of keep.items) want[id] = (want[id] ?? 0) + n;
    for (const it of safe(() => d.getEntities({ location: loc, maxDistance: 4, type: "minecraft:item" })) ?? []) {
      const st = safe(() => it.getComponent("minecraft:item")?.itemStack);
      if (st && (want[st.typeId] ?? 0) >= st.amount) { want[st.typeId] -= st.amount; safe(() => it.remove()); }
    }
  }, 3);
}));
function restoreBag(name, e) {
  let raw = safe(() => world.getDynamicProperty(`aic_keep_${name}`));
  const old = savedBody(name);
  if (!raw && old && old.id !== e.id) { // not dead, just left behind somewhere: move in here, that body goes away when it shows up
    raw = JSON.stringify(old); safe(() => world.setDynamicProperty("aic_old_bodies", JSON.stringify([...oldBodies(), old.id].slice(-30))));
  }
  if (!raw) return 0;
  let k; try { k = JSON.parse(raw); } catch { return 0; }
  let n = 0;
  for (const [id, amt, dmg, ench] of k.items ?? []) { if (safe(() => (dmg || ench ? container(e).addItem(makeStack(id, dmg, ench)) : giveItem(e, id, amt))) !== null) n += amt; }
  if (k.equip) setEquip(e, k.equip);
  safe(() => world.setDynamicProperty(`aic_keep_${name}`, undefined));
  return n;
}

function snapshot() {
  const players = world.getAllPlayers().map((p) => ({
    name: p.name,
    location: round(p.location),
    health: safe(() => Math.round(p.getComponent("minecraft:health").currentValue)),
    in_boat: ridingBoat(p) ? true : undefined,
  }));
  const companions = [];
  for (const [name, b] of bots) {
    const e = botEntity(name);
    if (!e) { companions.push({ name, present: false }); continue; }
    const nearby = e.dimension
      .getEntities({ location: e.location, maxDistance: 16, excludeFamilies: ["aic_waypoint"] })
      .filter((x) => x.id !== e.id && x.typeId !== "minecraft:item")
      .slice(0, 10)
      .map((x) => ({ type: x.typeId, name: x.nameTag || undefined, location: round(x.location) }));
    companions.push({
      name, present: true, mode: b.mode,
      fishing: b.fish ? { caught: b.fish.caught, rod_uses_left: rodLeft(e) } : undefined,
      location: round(e.location),
      health: safe(() => Math.round(e.getComponent("minecraft:health").currentValue)),
      inventory: inventorySummary(e),
      food: getFood(e).f,
      in_boat: ridingBoat(e) ? (isDriver(e, ridingBoat(e)) ? "rowing" : "passenger") : undefined,
      equipment: getEquip(e), armor_points: armorPoints(getEquip(e)), attack_damage: attackDamage(e),
      nearby,
      dropped_items: droppedItems(e.dimension, e.location, FETCH_LOOK).slice(0, 12).map((i) => ({ item: itemStackOf(i).typeId, count: itemStackOf(i).amount, location: round(i.location) })),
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
system.runInterval(() => safe(saveBodies), 40);
system.runInterval(() => safe(keepClear), 5);
system.runInterval(() => safe(row), 2);
system.runInterval(() => safe(swim), 2);
system.runInterval(() => safe(lifeTick), 20);
system.runInterval(() => safe(instincts), 10);
system.runInterval(() => safe(hungerTick), 20);
system.runInterval(sync, POLL_TICKS);
